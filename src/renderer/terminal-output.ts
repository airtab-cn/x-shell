import type { Terminal } from '@xterm/xterm';

export function terminalOutput(term: Terminal, acknowledge: (size: number) => void) {
  let waiting: (Uint8Array | string)[] | undefined;
  let disposed = false;

  function write(output: Uint8Array | string) {
    if (disposed) return;
    if (waiting) {
      waiting.push(output);
      return;
    }
    if (typeof output !== 'string') {
      term.write(output, () => acknowledge(output.byteLength));
      return;
    }

    // A reconnect marker follows the old output on the same channel. Hold the
    // new shell bytes until xterm has parsed that output and appended the marker.
    waiting = [];
    term.write('\x18', () => {
      if (disposed) return;
      const leaveAlternate = term.buffer.active.type === 'alternate' ? '\x1b[?1049l' : '';
      term.write(`${leaveAlternate}\x1b[!p\x1b[?1000;1006l`, () => {
        if (disposed) return;
        const buffer = term.buffer.active;
        let last = term.rows - 1;
        while (last >= 0 && !buffer.getLine(buffer.baseY + last)?.translateToString(true)) last--;
        const next = Math.max(last + 1, buffer.cursorY + (buffer.cursorX > 0 ? 1 : 0));
        const position = `\x1b[${Math.min(next + 1, term.rows)};1H`;
        term.write(`${position}${next >= term.rows ? '\r\n' : ''}${output}\r\n`, () => {
          if (disposed) return;
          term.scrollToBottom();
          const pending = waiting!;
          waiting = undefined;
          for (const chunk of pending) write(chunk);
        });
      });
    });
  }

  return { write, dispose() { disposed = true; waiting = undefined; } };
}
