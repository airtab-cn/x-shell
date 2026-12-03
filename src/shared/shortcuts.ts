export const shortcutLabels = {
  newConnection: '新建连接（SSH / SFTP / VNC）',
  quickConnect: '快速连接',
  localTerminal: '打开本地终端',
  find: '查找终端内容',
  copy: '复制选中内容',
  paste: '粘贴到终端',
};

export type ShortcutAction = keyof typeof shortcutLabels;
export type Shortcuts = Partial<Record<ShortcutAction, string>>;
export const shortcutActions = Object.keys(shortcutLabels) as ShortcutAction[];

const defaults = {
  darwin: { newConnection: 'Meta+KeyT', quickConnect: 'Shift+Meta+KeyK', localTerminal: 'Shift+Meta+KeyT',
    find: 'Meta+KeyF', copy: 'Meta+KeyC', paste: 'Meta+KeyV' },
  win32: { newConnection: 'Ctrl+KeyT', quickConnect: 'Ctrl+Shift+KeyK', localTerminal: 'Ctrl+Shift+KeyT',
    find: 'Ctrl+KeyF', copy: 'Ctrl+Shift+KeyC', paste: 'Ctrl+Shift+KeyV' },
};

export function shortcutBinding(action: ShortcutAction, shortcuts: Shortcuts, platform: string): string {
  return shortcuts[action] ?? defaults[platform === 'darwin' ? 'darwin' : 'win32'][action];
}

const keyCodes = /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Arrow(?:Up|Down|Left|Right)|Backspace|Delete|Home|End|Page(?:Up|Down)|Insert|Minus|Equal|Bracket(?:Left|Right)|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote)$/;

export function pressedShortcut(event: KeyboardEvent): string | undefined {
  if (event.isComposing || event.getModifierState('AltGraph') || !keyCodes.test(event.code)
    || !(event.ctrlKey || event.metaKey || event.altKey)) return undefined;
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', event.code].filter(Boolean).join('+');
}

export function shortcutAction(event: KeyboardEvent, shortcuts: Shortcuts, platform: string): ShortcutAction | undefined {
  const binding = pressedShortcut(event);
  if (!binding) return undefined;
  return shortcutActions.find(action => shortcutBinding(action, shortcuts, platform) === binding);
}

export function formatShortcut(binding: string, platform: string): string {
  const mac = platform === 'darwin';
  const labels: Record<string, string> = {
    Ctrl: mac ? '⌃' : 'Ctrl', Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift', Meta: mac ? '⌘' : 'Win',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Minus: '−', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  };
  return binding.split('+').map(part => labels[part] ?? part.replace(/^(Key|Digit)/, '')).join(mac ? ' ' : ' + ');
}
