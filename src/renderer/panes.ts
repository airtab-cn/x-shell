import type { Connection, SessionState } from '../shared/model';
import type { Translate } from './i18n';

export interface Pane {
  id: string;
  run: string;
  connection: Connection;
  state: SessionState;
  message?: string;
  generation?: number;
}

export interface Surface {
  focus(): void;
  trackInput(text: string, paste: boolean): void;
  discardInputEcho(): void;
  paste(text: string): string;
  output(data: Uint8Array): void;
  resumeAfterReconnect(): void;
}

export function paneName(pane: Pane, t: Translate): string {
  const connection = pane.connection;
  if (connection.kind === 'local') return t('本地终端');
  if (connection.kind === 'vnc') return `VNC · ${connection.name ?? connection.host}`;
  return connection.kind === 'sftp' ? `SFTP · ${connection.profile.name}` : connection.profile.name;
}

export function paneScope(pane: Pane): string {
  const connection = pane.connection;
  return connection.kind === 'local' ? 'local' : connection.kind === 'vnc' ? connection.profileId ?? pane.run : connection.profile.id;
}

export function isTerminal(pane: Pane): boolean {
  return pane.connection.kind === 'local' || pane.connection.kind === 'ssh';
}
