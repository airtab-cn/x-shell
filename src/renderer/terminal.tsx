import { useTranslation } from './i18n';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { Terminal } from '@xterm/xterm';
import type { IDisposable, ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { FolderOpen, Search, X, RotateCw, ChevronDown, ChevronUp, Plus, Zap, Trash2, Copy, Save, Braces } from 'lucide-react';
import { api, errorText } from './api';
import { isRm, terminalForeground } from '../shared/model';
import type { QuickCommand, Settings } from '../shared/model';
import { shortcutAction } from '../shared/shortcuts';
import { paneName } from './panes';
import type { Pane, Surface } from './panes';
import { terminalDisplay } from './terminal-display';
import { terminalColors } from './terminal-colors';
import { fixMacTerminalInput } from './terminal-input';
import { setTerminalWordBoundaries } from './terminal-selection';
import { terminalFontFamily } from './terminal-font';
import { terminalOutput } from './terminal-output';

// xterm 6 also emits device and focus replies through onData. Its input signal
// distinguishes actual user actions so these replies stay on their source connection.
type UserInputSignal = {
  _core?: {
    coreService?: { onUserInput?: (listener: () => void) => IDisposable };
  };
};

const darkTheme: ITheme = {
  background: '#00000000', foreground: '#e8e6e7', cursorAccent: '#080809',
  black: '#343435', red: '#ff737b', green: '#83cca8',
  yellow: '#ddc18d', blue: '#87abd2', magenta: '#be9acc', cyan: '#83c8d6', white: '#dedcde',
  brightBlack: '#858388', brightWhite: '#faf9fa',
};

const lightTheme: ITheme = {
  background: '#f1f6f800', foreground: '#253b47', cursorAccent: '#f2f7f9',
  black: '#23343e', red: '#a2383f', green: '#276449',
  yellow: '#76570f', blue: '#305d9b', magenta: '#70427d', cyan: '#266473', white: '#405665',
  brightBlack: '#506872', brightWhite: '#162c35',
};

interface Props {
  pane: Pane;
  visible: boolean;
  focused: boolean;
  dark: boolean;
  settings: Settings;
  commands: QuickCommand[];
  surfaces: MutableRefObject<Map<string, Surface>>;
  onInput(data: string, user: boolean): void;
  onPaste(text: string): void;
  onClipboardError(error: unknown): void;
  inputNotice?: string;
  dismissInputNotice(): void;
  onOpenError(error: string): void;
  onReconnect(): void;
  onClose(): void;
  onFiles(): void;
  jsonOpen: boolean;
  onJson(): void;
  onNewCommand(): void;
  onCommand(command: QuickCommand): void;
  onCommandMenu(command: QuickCommand, x: number, y: number): void;
  onSaveTemporary(): void;
}

export function TerminalPane(props: Props) {
  const t = useTranslation();
  const { pane, visible, focused, settings, dark, commands, surfaces } = props;
  const fontFamily = terminalFontFamily(settings.font, api.platform);
  const inputColor = settings.inputColor ?? terminalForeground(dark);
  const outputColor = settings.outputColor ?? terminalForeground(dark);
  const theme = useMemo(() => ({ ...(dark ? darkTheme : lightTheme), foreground: outputColor,
    cursor: settings.accentColor, selectionBackground: `${settings.accentColor}55`,
  }), [dark, outputColor, settings.accentColor]);
  const ref = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal>(null);
  const displayRef = useRef<ReturnType<typeof terminalDisplay>>(null);
  const colorsRef = useRef<ReturnType<typeof terminalColors>>(null);
  const searchRef = useRef<SearchAddon>(null);
  const searchResults = useRef<IDisposable>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const reconnectLabel = useRef('');
  reconnectLabel.current = t('SSH 已重连');
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [match, setMatch] = useState('');
  const [dimensions, setDimensions] = useState('');
  const [commandFilter, setCommandFilter] = useState<string | null>(null);
  const commandMatches = commands.filter(command => !commandFilter ||
    [command.alias, command.group, command.command].some(value => value.toLowerCase().includes(commandFilter.toLowerCase())));

  useLayoutEffect(() => {
    const element = ref.current!;
    const term = new Terminal({
      allowTransparency: true, allowProposedApi: true, scrollback: settings.scrollback, cursorBlink: false,
      fontFamily, fontSize: settings.fontSize, cursorStyle: settings.cursor,
      theme,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    setTerminalWordBoundaries(term);
    const stopInputFix = api.platform === 'darwin' ? fixMacTerminalInput(term) : undefined;
    termRef.current = term;
    const colors = terminalColors(term);
    colors.update(settings.highlights, inputColor, outputColor);
    colorsRef.current = colors;
    displayRef.current = terminalDisplay(term, colors.attach);
    const output = terminalOutput(term, size => api.ack(pane.run, size));
    let userInput = false;
    const core = (term as unknown as UserInputSignal)._core?.coreService;
    const userMarker = core?.onUserInput?.(() => { userInput = true; });
    const dataListener = term.onData(data => {
      const fromUser = userInput;
      userInput = false;
      latest.current.onInput(data, fromUser);
    });

    const paste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain');
      if (text === undefined) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      latest.current.onPaste(text);
    };
    const pasteClipboard = () => {
      void api.paste().then(text => {
        if (termRef.current === term) latest.current.onPaste(text);
      }).catch(error => latest.current.onClipboardError(error));
    };
    const copySelection = () => {
      if (term.hasSelection()) void api.copy(term.getSelection()).catch(error => latest.current.onClipboardError(error));
    };
    const copyOnDoubleClick = (event: MouseEvent) => {
      if (event.button === 0 && latest.current.settings.doubleClickCopy &&
        term.modes.mouseTrackingMode === 'none') copySelection();
    };
    const pasteOnRightClick = (event: MouseEvent) => {
      if (event.button !== 2 || !latest.current.settings.rightClickPaste ||
        latest.current.pane.state !== 'ready' || term.modes.mouseTrackingMode !== 'none') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      term.focus();
      pasteClipboard();
    };
    element.addEventListener('paste', paste, true);
    element.addEventListener('dblclick', copyOnDoubleClick);
    element.addEventListener('contextmenu', pasteOnRightClick, true);
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown') return true;
      const action = shortcutAction(event, latest.current.settings.shortcuts, api.platform);
      if (action === 'copy') {
        event.preventDefault();
        copySelection();
        return false;
      }
      if (action === 'paste') {
        event.preventDefault();
        if (!event.repeat) pasteClipboard();
        return false;
      }
      if (action === 'find') {
        event.preventDefault();
        setSearch(true);
        searchInput.current?.focus();
        return false;
      }
      return true;
    });

    let queuedFit = 0;
    const resize = () => {
      cancelAnimationFrame(queuedFit);
      queuedFit = requestAnimationFrame(() => {
        if (latest.current.visible && element.clientWidth > 0) fit.fit();
      });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const screen = element.querySelector('.xterm-screen');
    if (screen) observer.observe(screen);
    const fitListener = term.onResize(({ cols, rows }) => {
      setDimensions(`${cols} × ${rows}`);
      api.resize(pane.run, cols, rows);
    });
    const surface: Surface = {
      focus: () => term.focus(),
      trackInput: (text, paste) => colors.trackInput(text, paste && term.modes.bracketedPasteMode),
      discardInputEcho: () => colors.discardEcho(),
      resumeAfterReconnect: () => output.write(reconnectLabel.current),
      paste: text => {
        const value = text.replace(/\r?\n/g, '\r');
        return term.modes.bracketedPasteMode ? '\x1b[200~' + value.replace(/\x1b/g, '') + '\x1b[201~' : value;
      },
      output: output.write,
    };
    surfaces.current.set(pane.run, surface);
    if (element.clientWidth > 0) fit.fit();
    setDimensions(`${term.cols} × ${term.rows}`);
    void api.open(pane.run, pane.connection, term.cols, term.rows).catch(error => latest.current.onOpenError(errorText(error)));
    return () => {
      surfaces.current.delete(pane.run);
      observer.disconnect();
      cancelAnimationFrame(queuedFit);
      element.removeEventListener('paste', paste, true);
      element.removeEventListener('dblclick', copyOnDoubleClick);
      element.removeEventListener('contextmenu', pasteOnRightClick, true);
      stopInputFix?.();
      userMarker?.dispose();
      dataListener.dispose();
      fitListener.dispose();
      searchResults.current?.dispose();
      searchResults.current = null;
      searchRef.current = null;
      displayRef.current = null;
      colorsRef.current = null;
      output.dispose();
      colors.dispose();
      termRef.current = null;
      term.dispose();
      void api.close(pane.run).catch(() => {});
    };
  }, [pane.run]);

  useLayoutEffect(() => {
    termRef.current?.textarea?.setAttribute('aria-label', t("终端输入"));
  }, [t, pane.run]);

  useLayoutEffect(() => {
    const display = displayRef.current;
    if (visible) {
      display?.resume();
      return;
    }
    const timer = setTimeout(() => display?.suspend(), 300);
    return () => clearTimeout(timer);
  }, [visible, pane.run]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = theme;
    term.options.fontFamily = fontFamily;
    term.options.fontSize = settings.fontSize;
    term.options.cursorStyle = settings.cursor;
    term.options.scrollback = settings.scrollback;
  }, [theme, fontFamily, settings.fontSize, settings.cursor, settings.scrollback, pane.run]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    colorsRef.current?.update(settings.highlights, inputColor, outputColor);
    if (visible) term.refresh(0, term.rows - 1);
  }, [settings.highlights, inputColor, outputColor, visible, pane.run]);

  useEffect(() => {
    if (visible && focused) termRef.current?.focus();
  }, [visible, focused, pane.run]);

  useEffect(() => {
    if (search) searchInput.current?.focus();
    else searchRef.current?.clearDecorations();
  }, [search]);

  const find = (text: string, reverse = false) => {
    const tinted = (weight: number) => {
      const base = dark ? 20 : 240;
      return '#' + [1, 3, 5].map(index => {
        const channel = Number.parseInt(settings.accentColor.slice(index, index + 2), 16);
        return Math.round(base + (channel - base) * weight).toString(16).padStart(2, '0');
      }).join('');
    };
    const options = { decorations: {
      matchBackground: tinted(.28), matchOverviewRuler: tinted(.68),
      activeMatchBackground: tinted(.48), activeMatchColorOverviewRuler: settings.accentColor,
    } };
    if (!text) {
      searchRef.current?.clearDecorations();
      setMatch('');
      return;
    }
    if (!searchRef.current) {
      const term = termRef.current;
      if (!term) return;
      const addon = new SearchAddon();
      term.loadAddon(addon);
      searchRef.current = addon;
      searchResults.current = addon.onDidChangeResults(({ resultIndex, resultCount }) =>
        setMatch(resultCount ? `${resultIndex + 1}/${resultCount}` : '0/0'));
    }
    if (reverse) searchRef.current.findPrevious(text, options);
    else searchRef.current.findNext(text, options);
  };

  return <article className={`pane ${focused ? 'focused' : ''}`}>
    <header className="pane-head">
      <div className="pane-identity"><strong>{paneName(pane, t)}</strong>
        {pane.connection.kind === 'ssh' && <small>{pane.connection.profile.user}@{pane.connection.profile.host}</small>}
      </div>
      <span className={`status ${pane.state}`}><i />{
        { connecting: t("连接中"), ready: t("已连接"), reconnecting: t("正在重连"), closed: t("已断开"), error: t("连接失败") }[pane.state]
      }</span>
      <div className="pane-tools">
        {pane.connection.kind === 'ssh' && pane.connection.temporary &&
          <button className="icon-button" title={t("保存此会话")} aria-label={t("保存此会话")} onClick={props.onSaveTemporary}><Save /></button>}
        {pane.connection.kind === 'ssh' && pane.state === 'ready' &&
          <button className="icon-button" title={t("远程文件")} aria-label={t("远程文件")} onClick={props.onFiles}><FolderOpen /></button>}
        <button className="icon-button" title={t("在终端中查找")} aria-label={t("在终端中查找")} onClick={() => setSearch(!search)}><Search /></button>
        <button className="icon-button" title={t("复制选中内容")} aria-label={t("复制选中内容")}
          onClick={() => {
            const term = termRef.current;
            if (term?.hasSelection()) void api.copy(term.getSelection()).catch(props.onClipboardError);
          }}><Copy /></button>
        <button className={`icon-button${props.jsonOpen ? ' on' : ''}`} title={t('格式化剪贴板中的 JSON')}
          id={`json-trigger-${pane.id}`} aria-label={t('格式化剪贴板中的 JSON')} aria-expanded={props.jsonOpen}
          aria-controls={props.jsonOpen ? 'json-inspector' : undefined} onClick={props.onJson}><Braces /></button>
        <button className="icon-button" title={t("关闭窗格")} aria-label={t("关闭窗格")} onClick={props.onClose}><X /></button>
      </div>
    </header>
    <div className="terminal-well">
      <div className="terminal-host" ref={ref} />
      {props.inputNotice && <div className="terminal-input-notice" role="status">
        <span>{props.inputNotice}</span>
        <button type="button" className="icon-button" aria-label={t('关闭输入提示')} onClick={props.dismissInputNotice}><X size={14} /></button>
      </div>}
      {search && <div className="terminal-search">
        <Search size={14} />
        <input ref={searchInput} placeholder={t("查找")} aria-label={t("查找终端内容")} value={query} onChange={e => { setQuery(e.target.value); find(e.target.value); }}
          onKeyDown={e => { if (e.key === 'Enter') find(query, e.shiftKey); if (e.key === 'Escape') { setSearch(false); termRef.current?.focus(); } }} />
        <span>{match}</span>
        <button className="icon-button" aria-label={t("上一个匹配")} onClick={() => find(query, true)}><ChevronUp /></button>
        <button className="icon-button" aria-label={t("下一个匹配")} onClick={() => find(query)}><ChevronDown /></button>
        <button className="icon-button" aria-label={t("关闭查找")} onClick={() => { setSearch(false); termRef.current?.focus(); }}><X /></button>
      </div>}
      {(pane.state === 'closed' || pane.state === 'error') && <aside className="reconnect">
        <div><strong>{t(pane.message ?? "连接已断开")}</strong><small>{t("重连会打开一个新的 Shell")}</small></div>
        <button className="button" onClick={props.onReconnect}><RotateCw size={14} />{t("重新连接")}</button>
      </aside>}
      {pane.state === 'reconnecting' && <aside className="reconnect" role="status">
        <div><strong>{t("正在重连")}</strong><small>{t("重连会打开一个新的 Shell")}</small></div>
      </aside>}
    </div>
    <footer className="quick-strip">
      <button className="icon-button quick-lead" aria-label={t("查找快捷命令")} title={t("查找快捷命令")}
        onClick={() => setCommandFilter(commandFilter === null ? '' : null)}><Zap /></button>
      {commandFilter !== null && <input className="quick-filter" autoFocus value={commandFilter} placeholder={t("查找")}
        aria-label={t("查找快捷命令")} onChange={e => setCommandFilter(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') setCommandFilter(null); }} />}
      <div className="quick-buttons">
        {commandMatches.map(command => <button key={command.id} className="quick-button" title={command.command}
          aria-disabled={pane.state !== 'ready'} onClick={() => { if (pane.state === 'ready') props.onCommand(command); }}
          onContextMenu={event => { event.preventDefault(); props.onCommandMenu(command, event.clientX, event.clientY); }}
          onKeyDown={event => {
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            props.onCommandMenu(command, box.left, box.top);
          }}>{isRm(command.command) && <Trash2 size={13} />}{command.alias}</button>)}
        <button className="icon-button quick-add" title={t("添加快捷命令")} aria-label={t("添加快捷命令")} onClick={props.onNewCommand}><Plus /></button>
      </div>
      <small className="dimensions" title={t("终端尺寸")}>{dimensions}</small>
    </footer>
  </article>;
}
