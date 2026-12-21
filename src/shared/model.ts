import type { Shortcuts } from './shortcuts';
import type languageNames from './languages.json';

export type Language = keyof typeof languageNames;
export type Protocol = 'ssh' | 'sftp' | 'vnc';

export interface Profile {
  id: string;
  protocol: Protocol;
  name: string;
  groups: string[];
  host: string;
  port: number;
  user: string;
  auth: 'password' | 'key';
  keyPath: string;
  keepAlive: boolean;
  logEnabled: boolean;
  hasSecret: boolean;
}

export interface ProfileDraft extends Omit<Profile, 'hasSecret'> {
  secret: string;
  remember: boolean;
}

export type VncConnection = { kind: 'vnc'; host: string; port: number; user?: string; password?: string; profileId?: string; name?: string };
export type Connection =
  | { kind: 'local' }
  | { kind: 'ssh' | 'sftp'; profile: Profile; temporary?: boolean; secret?: string }
  | VncConnection;

export interface QuickCommand {
  id: string;
  scope: string;
  alias: string;
  group: string;
  command: string;
}

export interface Settings {
  language: Language;
  groupSort: SidebarSort;
  sessionSort: SidebarSort;
  sidebarOrder: SidebarOrder;
  windowCloseAction: 'minimize' | 'quit';
  splitDirection: 'side' | 'stack';
  splitSideCount: number;
  splitStackCount: number;
  theme: 'dark' | 'light' | 'system';
  accentColor: string;
  font: string;
  fontSize: number;
  cursor: 'block' | 'underline' | 'bar';
  scrollback: number;
  confirmRm: boolean;
  doubleClickCopy: boolean;
  rightClickPaste: boolean;
  collapsed: boolean;
  backgroundShade: number;
  windowTransparency: number;
  shortcuts: Shortcuts;
  outputColor: string | null;
  inputColor: string | null;
  highlights: HighlightRule[];
}

export interface HighlightRule {
  keyword: string;
  color: string;
}

export type SidebarSort = 'createdAsc' | 'createdDesc' | 'nameAsc' | 'nameDesc';
export type SidebarOrder = { groups: string[]; sessions: Record<string, string[]> };
export type SidebarMove = { kind: 'groups'; order: string[] }
  | { kind: 'session'; id: string; from: string; to: string; order: string[] };

export const defaults: Settings = {
  language: 'zh-Hans',
  groupSort: 'createdAsc',
  sessionSort: 'nameAsc',
  sidebarOrder: { groups: [], sessions: {} },
  windowCloseAction: 'minimize',
  splitDirection: 'side',
  splitSideCount: 2,
  splitStackCount: 2,
  theme: 'dark',
  accentColor: '#ff2534',
  font: 'system-terminal',
  fontSize: 13,
  cursor: 'block',
  scrollback: 2000,
  confirmRm: true,
  doubleClickCopy: false,
  rightClickPaste: false,
  collapsed: false,
  backgroundShade: 0,
  windowTransparency: 0,
  shortcuts: {},
  outputColor: null,
  inputColor: null,
  highlights: [
    { keyword: 'success', color: '#42be78' },
    { keyword: 'error', color: '#ff5661' },
    { keyword: 'warning', color: '#eb9b48' },
  ],
};

export function terminalForeground(dark: boolean): string {
  return dark ? '#e8e6e7' : '#000000';
}

export function accentForeground(color: string): string {
  const channels = [1, 3, 5].map(index => {
    const value = Number.parseInt(color.slice(index, index + 2), 16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722 > .179 ? '#000' : '#fff';
}

export interface Background {
  name: string;
  src: string;
}

export interface TrustedHost {
  host: string;
  port: number;
  fingerprint: string;
  algorithm: string;
}

export type SessionState = 'connecting' | 'ready' | 'reconnecting' | 'closed' | 'error';
export type TrustDecision = 'once' | 'save' | 'reject';
export type ShellInput = { id: string; data: string; user: boolean; generation: number; coalesce?: boolean };
export type InputDelivery = 'written' | 'notSent' | 'unconfirmed' | 'full' | 'paused';
export interface RemoteItem { name: string; directory: boolean; size: number }
export interface RemoteDirectory { path: string; items: RemoteItem[] }

export type AppEvent =
  | { type: 'output'; id: string; data: Uint8Array }
  | { type: 'shellResumed'; id: string }
  | { type: 'state'; id: string; state: SessionState; message?: string; generation?: number }
  | { type: 'logError'; id: string; message: string }
  | { type: 'inputUnconfirmed'; id: string }
  | { type: 'trust'; id: string; challenge: string; candidate: TrustedHost; previous?: TrustedHost }
  | { type: 'transfer'; id: string; name: string; sent: number; total: number; status: 'running' | 'done' | 'error' | 'cancelled'; message?: string };

export type Snapshot = { profiles: Profile[]; groups: string[]; commands: QuickCommand[]; settings: Settings; background: Background | null; persistent: boolean; legacyLocked: boolean };
export type ImportedSessions = { profiles: Profile[]; skipped: number };
export type SelectedBackup = { id: string; name: string };
export type TitlebarMode = 'normal' | 'maximized' | 'fullscreen';
export interface API {
  platform: string;
  watchTitlebar(update: (mode: TitlebarMode) => void): () => void;
  openGitHub(page?: 'latestRelease'): Promise<void>;
  snapshot(): Promise<Snapshot>;
  createGroup(name: string): Promise<string>;
  deleteGroup(name: string): Promise<void>;
  moveSidebar(movement: SidebarMove): Promise<{ sidebarOrder: SidebarOrder; profile: Profile | null }>;
  saveProfile(profile: ProfileDraft, commands?: QuickCommand[]): Promise<Profile>;
  deleteProfile(id: string): Promise<void>;
  vncPassword(id: string): Promise<string | null>;
  exportSessions(password: string): Promise<number | null>;
  chooseSessionBackup(): Promise<SelectedBackup | null>;
  importSessions(id: string, password: string): Promise<ImportedSessions>;
  saveCommand(command: QuickCommand): Promise<QuickCommand>;
  deleteCommand(id: string): Promise<void>;
  settings(patch: Partial<Settings>): Promise<Settings>;
  terminalFonts(): Promise<string[]>;
  chooseKey(): Promise<string | null>;
  sessionLogDirectory(action?: 'choose' | 'reset'): Promise<{ path: string; custom: boolean }>;
  background(action: 'choose' | 'remove'): Promise<Background | null>;
  trustedHosts(): Promise<TrustedHost[]>;
  forgetHost(host: string, port: number): Promise<void>;
  open(id: string, connection: Connection, cols: number, rows: number, output?: (data: Uint8Array) => void): Promise<void>;
  close(id: string): Promise<void>;
  vncWrite(id: string, data: Uint8Array): Promise<void>;
  input(input: ShellInput): Promise<InputDelivery>;
  resize(id: string, cols: number, rows: number): void;
  ack(id: string, size: number): void;
  trust(id: string, challenge: string, decision: TrustDecision): void;
  copy(text: string): Promise<void>;
  paste(): Promise<string>;
  sftpList(id: string, path: string): Promise<RemoteDirectory>;
  sftpTransfer(id: string, direction: 'upload' | 'download', path: string): Promise<void>;
  sftpCancel(id: string): void;
  sftpClose(id: string): void;
  subscribe(fn: (event: AppEvent) => void): () => void;
}

export function isRm(command: string): boolean {
  return /^rm(?=$|[\s;&|<>])/.test(command.trimStart());
}
