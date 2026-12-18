import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { API, AppEvent, Background, InputDelivery, Snapshot, TitlebarMode } from '../shared/model';
import { terminalInputFlow } from './terminal-input-flow';

type NativeBackground = { name: string; revision: string };
type NativeSnapshot = Omit<Snapshot, 'background'> & { background: NativeBackground | null };
type StatusEvent = Exclude<AppEvent, { type: 'output' | 'shellResumed' }>;
type SessionEvent = StatusEvent extends infer T
  ? T extends { id: string } ? Omit<T, 'id'> : never
  : never;

const listeners = new Set<(event: AppEvent) => void>();
const opening = new Map<string, Promise<void>>();
let previousBackground: { revision: string; src: string } | undefined;
const terminalInput = terminalInputFlow(input => invoke<InputDelivery>('shell_input', { input }));
let clipboardWrite = Promise.resolve();

function emit(event: AppEvent) {
  for (const listener of listeners) listener(event);
}

function send(command: string, args: Record<string, unknown>) {
  void invoke(command, args).catch(error => console.error(command, error));
}

async function loadBackground(background: NativeBackground | null): Promise<Background | null> {
  if (!background) {
    if (previousBackground) URL.revokeObjectURL(previousBackground.src);
    previousBackground = undefined;
    return null;
  }
  const { name, revision } = background;
  if (previousBackground?.revision !== revision) {
    const data = await invoke<ArrayBuffer>('background_image', { revision });
    if (previousBackground) URL.revokeObjectURL(previousBackground.src);
    previousBackground = { revision, src: URL.createObjectURL(new Blob([data], { type: 'image/jpeg' })) };
  }
  return { name, src: previousBackground.src };
}

export const api: API = {
  platform: navigator.userAgent.includes('Macintosh') ? 'darwin' : 'win32',
  watchTitlebar(update) {
    if (api.platform !== 'darwin') return () => {};
    let disposed = false;
    let frame = 0;
    let revision = 0;
    let unsubscribe: (() => void) | undefined;
    const refresh = () => {
      cancelAnimationFrame(frame);
      const request = ++revision;
      frame = requestAnimationFrame(() => {
        void invoke<TitlebarMode>('titlebar_mode').then(mode => {
          if (!disposed && revision === request) update(mode);
        }).catch(error => console.error('titlebar_mode', error));
      });
    };
    void getCurrentWindow().onResized(refresh).then(unlisten => {
      if (disposed) unlisten();
      else { unsubscribe = unlisten; refresh(); }
    }).catch(error => console.error('titlebar resize', error));
    refresh();
    return () => { disposed = true; cancelAnimationFrame(frame); unsubscribe?.(); };
  },
  openGitHub: page => invoke('open_github', { latestRelease: page === 'latestRelease' }),
  async snapshot() {
    const snapshot = await invoke<NativeSnapshot>('snapshot');
    return { ...snapshot, background: await loadBackground(snapshot.background) };
  },
  createGroup: name => invoke('create_group', { name }),
  deleteGroup: name => invoke('delete_group', { name }),
  moveSidebar: movement => invoke('move_sidebar', { movement }),
  saveProfile: (profile, commands) => invoke('save_profile', { profile, commands }),
  deleteProfile: id => invoke('delete_profile', { id }),
  vncPassword: id => invoke('vnc_password', { id }),
  exportSessions: password => invoke('export_sessions', { password }),
  chooseSessionBackup: () => invoke('choose_session_backup'),
  importSessions: (id, password) => invoke('import_sessions', { id, password }),
  saveCommand: command => invoke('save_command', { command }),
  deleteCommand: id => invoke('delete_command', { id }),
  settings: patch => invoke('settings', { patch }),
  terminalFonts: () => invoke('list_terminal_fonts'),
  chooseKey: () => invoke('choose_key'),
  sessionLogDirectory: action => invoke('session_log_directory', { action }),
  background: async action => loadBackground(await invoke('background', { action })),
  trustedHosts: () => invoke('trusted_hosts'),
  forgetHost: (host, port) => invoke('forget_host', { host, port }),
  open(id, connection, cols, rows, onOutput) {
    const output = new Channel<ArrayBuffer | number[]>(data => {
      const bytes = new Uint8Array(data);
      if (connection.kind === 'ssh' && !bytes.byteLength) emit({ id, type: 'shellResumed' });
      else if (onOutput) onOutput(bytes);
      else emit({ id, type: 'output', data: bytes });
    });
    const events = new Channel<SessionEvent>(data => {
      if ((connection.kind === 'ssh' || connection.kind === 'local') && data.type === 'state') {
        terminalInput.setGeneration(id, data.state === 'ready' ? data.generation ?? 0 : undefined);
      }
      emit({ ...data, id } as StatusEvent);
    });
    const request = invoke<void>('shell_open', { id, connection, cols, rows, output, events })
      .finally(() => opening.delete(id));
    opening.set(id, request);
    return request;
  },
  async close(id) {
    await opening.get(id)?.catch(() => {});
    terminalInput.setGeneration(id);
    await invoke('shell_close', { id });
  },
  vncWrite: (id, data) => invoke('vnc_write', data, { headers: { 'x-session-id': id } }),
  input: input => terminalInput.send(input),
  resize(id, cols, rows) {
    const pending = opening.get(id);
    if (pending) void pending.then(() => send('shell_resize', { id, cols, rows })).catch(() => {});
    else send('shell_resize', { id, cols, rows });
  },
  ack: (id, size) => send('shell_ack', { id, size }),
  trust: (id, challenge, decision) => send('shell_trust', { id, challenge, decision }),
  copy(text) {
    const write = clipboardWrite.then(() => invoke<void>('clipboard_copy', { text }));
    clipboardWrite = write.catch(() => {});
    return write;
  },
  paste: () => clipboardWrite.then(() => invoke('clipboard_paste')),
  sftpList: (id, path) => invoke('sftp_list', { id, path }),
  sftpTransfer: (id, direction, path) => invoke('sftp_transfer', { id, direction, path }),
  sftpCancel: id => send('sftp_cancel', { id }),
  sftpClose: id => send('sftp_close', { id }),
  subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
