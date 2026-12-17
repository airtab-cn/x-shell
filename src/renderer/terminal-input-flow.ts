import type { InputDelivery, ShellInput } from '../shared/model';

const maxChunk = 16 * 1024;
const maxPending = 2 * 1024 * 1024;
const maxJobs = 512;
const writeDeadline = 8000;
const encoder = new TextEncoder();

type Write = (input: Omit<ShellInput, 'coalesce'>) => Promise<InputDelivery>;
type Job = {
  data: string;
  bytes: number;
  user: boolean;
  coalesce: boolean;
  promise: Promise<InputDelivery>;
  done(delivery: InputDelivery): void;
};

function chunkEnd(data: string, start: number) {
  // Short chunks in ASCII and UTF-8 use the same order and never cut a surrogate pair.
  let end = start;
  let size = 0;
  while (end < data.length) {
    const point = data.codePointAt(end)!;
    size += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (size > maxChunk) break;
    end += point < 0x10000 ? 1 : 2;
  }
  return end;
}

class InputQueue {
  private jobs: Job[] = [];
  private current?: Job;
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private closed = false;
  private paused = false;

  constructor(readonly id: string, readonly generation: number, private write: Write) {}

  enqueue({ data, user, coalesce = false }: ShellInput): Promise<InputDelivery> {
    if (this.closed) return Promise.resolve('notSent');
    if (this.paused) return Promise.resolve('paused');
    if (data.length > maxPending) return Promise.resolve('full');
    const bytes = encoder.encode(data).length;
    if (!bytes) return Promise.resolve('notSent');
    if (this.bytes + bytes > maxPending) return Promise.resolve('full');
    const last = this.jobs.at(-1);
    if (coalesce && last?.coalesce && last.user === user && last.bytes + bytes <= 2048) {
      this.bytes += bytes;
      last.data += data;
      last.bytes += bytes;
      return last.promise;
    }

    if (this.jobs.length >= maxJobs) return Promise.resolve('full');
    this.bytes += bytes;
    let done!: Job['done'];
    const promise = new Promise<InputDelivery>(resolve => { done = resolve; });
    this.jobs.push({ data, bytes, user, coalesce, done, promise });
    if (!this.current && this.timer === undefined) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.drain();
      }, 4);
    }
    return promise;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    if (this.current) {
      this.current.done('unconfirmed');
      this.current.data = '';
    }
    this.cancelWaiting();
  }

  private cancelWaiting() {
    for (const job of this.jobs) {
      this.bytes -= job.bytes;
      job.done('notSent');
    }
    this.jobs = [];
  }

  private async drain() {
    while (!this.closed) {
      const job = this.jobs.shift();
      if (!job) break;
      this.current = job;
      let offset = 0;
      let result: InputDelivery = 'written';
      while (offset < job.data.length) {
        const end = chunkEnd(job.data, offset);
        this.deadline = setTimeout(() => {
          // Keep this lane paused until this write settles or the session is replaced.
          this.paused = true;
          job.done('unconfirmed');
          job.data = '';
          this.cancelWaiting();
        }, writeDeadline);
        try {
          result = await this.write({ id: this.id, generation: this.generation, user: job.user,
            data: job.data.slice(offset, end) });
        } catch { result = 'unconfirmed'; }
        finally { clearTimeout(this.deadline); }
        if (this.closed || this.paused || result !== 'written') break;
        offset = end;
      }

      if (this.paused || (offset > 0 && result !== 'written')) result = 'unconfirmed';
      this.paused = false;
      this.current = undefined;
      this.bytes -= job.bytes;
      job.done(result);
      if (result !== 'written') this.cancelWaiting();
    }
  }
}

export function terminalInputFlow(write: Write) {
  const queues = new Map<string, InputQueue>();
  return {
    setGeneration(id: string, generation?: number) {
      const previous = queues.get(id);
      if (previous?.generation === generation) return;
      previous?.close();
      if (generation === undefined) queues.delete(id);
      else queues.set(id, new InputQueue(id, generation, write));
    },
    send(input: ShellInput): Promise<InputDelivery> {
      const queue = queues.get(input.id);
      return queue?.generation === input.generation ? queue.enqueue(input) : Promise.resolve('notSent');
    },
  };
}
