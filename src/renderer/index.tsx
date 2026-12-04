import { TranslationContext, useLocale, useTranslation } from './i18n';
import { Fragment, lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertTriangle, ArrowDownToLine, ChevronDown, ChevronRight, Circle, Folder, FolderPlus, Github, PanelLeftClose, PanelLeftOpen, PanelsTopLeft,
  Plus, Search, Settings as Gear, SplitSquareHorizontal, Terminal as TerminalIcon, Trash2, X, Zap,
} from 'lucide-react';
import { api, errorText } from './api';
import { version } from '../../package.json';
import { accentForeground, defaults, isRm } from '../shared/model';
import type { AppEvent, Background, Connection, Profile, ProfileDraft, Protocol, QuickCommand, Settings, SessionState, TitlebarMode, TrustDecision } from '../shared/model';
import { shortcutAction } from '../shared/shortcuts';
import { CommandForm, ConnectionForm, ContextMenu, DeleteForm, GroupForm, Modal, protocolIcons, SecretForm, TrustForm } from './forms';
import { SettingsPanel } from './settings';
import { FilePanel } from './files';
import { isTerminal, paneName, paneScope } from './panes';
import { SftpPane } from './remote-pane';
import type { Pane, Surface } from './panes';
import { useUpdater } from './updater';
import '@xterm/xterm/css/xterm.css';
import './style.css';

const TerminalPane = lazy(() => import('./terminal').then(module => ({ default: module.TerminalPane })));
const VncPane = lazy(() => import('./vnc').then(module => ({ default: module.VncPane })));

type Direction = 'side' | 'stack';
type Tab = { id: string; panes: Pane[]; focused: string; direction: Direction; ratio: number; sync: boolean };
type Target = { tab: string; direction: Direction };
type Confirmation = { tab: string; from: string; ids: string[]; command: QuickCommand; names: string[] };
type CloseTarget = { tabs: string[] } | { tab: string; pane: string };
type Dialog =
  | { kind: 'connection'; profile?: Profile; temporary?: Pane; group?: string; useSelected?: boolean }
  | { kind: 'group' }
  | { kind: 'secret'; profile: Profile; connect(secret: string): void }
  | { kind: 'settings'; section: 'appearance' | 'terminal' | 'trusted' | 'updates' }
  | { kind: 'command'; draft: QuickCommand; owner: string }
  | { kind: 'removeProfile'; profile: Profile }
  | { kind: 'removeGroup'; group: string }
  | { kind: 'split'; tab: string }
  | { kind: 'closeSessions'; title: string; names: string[]; target: CloseTarget }
  | { kind: 'rm'; data: Confirmation };
type Menu = { x: number; y: number } & ({ kind: 'profile'; value: Profile } | { kind: 'command'; value: QuickCommand; owner: string } | { kind: 'tab'; id: string });

const activeIconSize = 17;

function makePane(connection: Connection): Pane {
  return { id: crypto.randomUUID(), run: crypto.randomUUID(), state: 'connecting', connection };
}
function inputTargets(tab: Tab, from: string, user: boolean): Pane[] {
  const connected = tab.panes.filter(pane => pane.state === 'ready');
  return user && tab.sync ? connected : connected.filter(pane => pane.id === from);
}

function App() {
  const [loaded, setLoaded] = useState(false);
  const updater = useUpdater(loaded);
  const [persistent, setPersistent] = useState(true);
  const [titlebarMode, setTitlebarMode] = useState<TitlebarMode>('normal');
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [commands, setCommands] = useState<QuickCommand[]>([]);
  const [settings, setSettings] = useState<Settings>(defaults);
  const t = useLocale(settings.language);
  const [background, setBackground] = useState<Background | null>(null);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState('');
  const [find, setFind] = useState('');
  const [selectedEntry, setSelectedEntry] = useState<{ profileId: string; group: string }>();
  const [folders, setFolders] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Dialog>();
  const [menu, setMenu] = useState<Menu>();
  const [trust, setTrust] = useState<Extract<AppEvent, {type: 'trust'}>[]>([]);
  const [file, setFile] = useState<string>();
  const [notice, setNotice] = useState('');
  const [logError, setLogError] = useState('');
  const surfaces = useRef(new Map<string, Surface>());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const settingsTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pendingSettings = useRef<Partial<Settings>>({});
  const workspace = tabs.find(tab => tab.id === active);
  const focused = workspace?.panes.find(pane => pane.id === workspace.focused);
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemDark);
  const shade = Math.round(settings.backgroundShade * 255 / 100);
  const terminalDark = background ? dark : shade < 117;
  const windowOpacity = background ? 100 - settings.windowTransparency : 100;

  function toast(message: string) {
    clearTimeout(toastTimer.current);
    setNotice(message);
    toastTimer.current = setTimeout(() => setNotice(''), 4600);
  }
  const report = (error: unknown) => toast(t(errorText(error)));

  useEffect(() => {
    if (logError) {
      toast(t(logError));
      setLogError('');
    }
  }, [logError, t]);

  useEffect(() => {
    void api.snapshot().then(value => {
      setProfiles(value.profiles);
      setGroups(value.groups);
      setCommands(value.commands);
      setSettings(value.settings);
      setBackground(value.background);
      setPersistent(value.persistent);
      setLoaded(true);
    }).catch(report);
    const system = matchMedia('(prefers-color-scheme: dark)');
    const themeChanged = () => setSystemDark(system.matches);
    system.addEventListener('change', themeChanged);
    const unsubscribe = api.subscribe(event => {
      if (event.type === 'output') {
        const surface = surfaces.current.get(event.id);
        if (surface) surface.output(event.data);
        else api.ack(event.id, event.data.byteLength);
      } else if (event.type === 'trust') {
        setTrust(list => [...list, event]);
      } else if (event.type === 'logError') {
        setLogError(event.message);
      } else if (event.type === 'state') {
        if (tabsRef.current.some(tab => tab.panes.some(pane => pane.run === event.id && pane.connection.kind === 'vnc'))) return;
        updateConnectionState(event.id, event.state, event.message);
        if (event.state === 'closed' || event.state === 'error') {
          setTrust(list => list.filter(value => value.id !== event.id || value.previous));
          setFile(value => value === event.id ? undefined : value);
        }
      }
    });
    return () => { unsubscribe(); system.removeEventListener('change', themeChanged); clearTimeout(toastTimer.current); clearTimeout(settingsTimer.current); };
  }, []);

  useEffect(() => api.watchTitlebar(setTitlebarMode), []);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!loaded || dialog || trust.length) return;
      const action = shortcutAction(event, settings.shortcuts, api.platform);
      if (action !== 'newConnection' && action !== 'quickConnect' && action !== 'localTerminal') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (action === 'localTerminal') addPane({ kind: 'local' });
      else setDialog({ kind: 'connection', useSelected: action === 'quickConnect' });
    };
    document.addEventListener('keydown', keyboard, true);
    return () => document.removeEventListener('keydown', keyboard, true);
  }, [loaded, dialog, trust.length, settings.shortcuts]);

  function setTab(id: string, update: (tab: Tab) => Tab) {
    setTabs(current => current.map(tab => tab.id === id ? update(tab) : tab));
  }

  function updateConnectionState(id: string, state: SessionState, message?: string) {
    setTabs(current => current.map(tab => {
      if (!tab.panes.some(pane => pane.run === id)) return tab;
      const panes = tab.panes.map(pane => pane.run === id ? { ...pane, state, message } : pane);
      return { ...tab, panes, sync: tab.sync && panes.filter(pane => pane.state === 'ready').length >= 2 };
    }));
  }

  function addPane(connection: Connection, target?: Target) {
    const pane = makePane(connection);
    if (target) {
      setFile(undefined);
      setTab(target.tab, tab => tab.panes.length >= 2 ? tab : {
        ...tab, direction: target.direction, panes: [...tab.panes, pane], focused: pane.id,
      });
      setActive(target.tab);
    } else {
      appendTab([pane]);
    }
  }

  function appendTab(panes: Pane[], layout?: Tab) {
    const id = crypto.randomUUID();
    const focusedIndex = layout?.panes.findIndex(pane => pane.id === layout.focused) ?? 0;
    const tab: Tab = { id, panes, focused: (panes[focusedIndex] ?? panes[0]).id,
      direction: layout?.direction ?? 'side', ratio: layout?.ratio ?? 50, sync: false };
    setTabs(current => [...current, tab]);
    setActive(id);
    setFile(undefined);
  }

  function connect(profile: Profile, options: { kind?: Protocol; target?: Target; temporary?: boolean; secret?: string; replacing?: Pane } = {}) {
    const kind = options.kind ?? profile.protocol;
    function open(connection: Connection) {
      if (options.replacing) replacePane(options.replacing, connection);
      else addPane(connection, options.target);
    }
    if (kind === 'vnc') {
      setDialog(undefined);
      const launch = (password?: string) => open({
        kind, host: profile.host, port: profile.port, user: profile.user || undefined, password,
        profileId: options.temporary ? undefined : profile.id, name: profile.name,
      });
      if (options.secret === undefined && profile.hasSecret) {
        void api.vncPassword(profile.id).then(password => launch(password ?? undefined)).catch(report);
      } else launch(options.secret);
      return;
    }
    const launch = (secret?: string) => {
      setDialog(undefined);
      open({ kind, profile, temporary: options.temporary, secret });
    };
    if (options.secret === undefined && profile.auth === 'password' && !profile.hasSecret) setDialog({ kind: 'secret', profile, connect: launch });
    else launch(options.secret);
  }

  function replacePane(pane: Pane, connection: Connection) {
    setTabs(current => current.map(tab => ({
      ...tab,
      panes: tab.panes.map(item => item.id === pane.id ? { ...makePane(connection), id: pane.id } : item),
    })));
    setFile(value => value === pane.run ? undefined : value);
  }

  function reconnect(pane: Pane) {
    const connection = pane.connection;
    if (connection.kind === 'local' || connection.kind === 'vnc') { replacePane(pane, connection); return; }
    const profile = connection.temporary ? connection.profile : profiles.find(item => item.id === connection.profile.id);
    if (!profile) { toast(t("请重新保存这个 SSH 会话")); return; }
    const authenticationFailed = /认证|口令|passphrase|password/i.test(pane.message ?? '');
    if (authenticationFailed) {
      setDialog({ kind: 'secret', profile, connect(secret) { setDialog(undefined); replacePane(pane, { ...connection, profile, secret }); } });
    } else {
      connect(profile, { kind: connection.kind, replacing: pane, temporary: connection.temporary, secret: connection.secret });
    }
  }

  function requestClose(title: string, target: CloseTarget) {
    const affected = 'tabs' in target ? tabs.filter(tab => target.tabs.includes(tab.id)).flatMap(tab => tab.panes)
      : tabs.find(tab => tab.id === target.tab)?.panes.filter(pane => pane.id === target.pane) ?? [];
    setMenu(undefined);
    if (affected.length) setDialog({ kind: 'closeSessions', title, names: affected.map(pane => paneName(pane, t)), target });
  }

  function closeSessions(target: CloseTarget) {
    setDialog(undefined);
    const current = tabsRef.current;
    if ('pane' in target) {
      const tab = current.find(tab => tab.id === target.tab);
      const pane = tab?.panes.find(pane => pane.id === target.pane);
      if (!tab || !pane) return;
      if (tab.panes.length > 1) {
        const remaining = tab.panes.filter(item => item.id !== pane.id);
        setTab(tab.id, value => ({ ...value, panes: remaining, focused: remaining[0].id, sync: false }));
        removeRuntime([pane]);
        return;
      }
    }
    const closing = new Set('tabs' in target ? target.tabs : [target.tab]);
    const activeIndex = current.findIndex(tab => tab.id === active);
    if (closing.has(active)) {
      const next = current.slice(activeIndex + 1).find(tab => !closing.has(tab.id))
        ?? current.slice(0, activeIndex).reverse().find(tab => !closing.has(tab.id));
      setActive(next?.id ?? '');
    }
    setTabs(tabs => tabs.filter(tab => !closing.has(tab.id)));
    removeRuntime(current.filter(tab => closing.has(tab.id)).flatMap(tab => tab.panes));
  }

  function tabActions(index: number) {
    const tab = tabs[index];
    const closeAction = (label: string, targets: Tab[]) => ({ label, run: () => requestClose(label, { tabs: targets.map(item => item.id) }) });
    return [
      { label: t("复制会话"), run: () => { setMenu(undefined); appendTab(tab.panes.map(pane => makePane(pane.connection)), tab); } },
      closeAction(t("关闭当前会话"), [tab]),
      ...(index > 0 ? [closeAction(t("关闭左边会话"), tabs.slice(0, index))] : []),
      ...(index < tabs.length - 1 ? [closeAction(t("关闭右边会话"), tabs.slice(index + 1))] : []),
      ...(tabs.length > 1 ? [closeAction(t("关闭所有会话"), tabs)] : []),
    ];
  }

  function removeRuntime(panes: Pane[]) {
    const ids = panes.map(pane => pane.run);
    setTrust(list => list.filter(value => !ids.includes(value.id)));
    setFile(value => value && ids.includes(value) ? undefined : value);
    const temporary = panes.filter(pane => pane.connection.kind === 'ssh' && pane.connection.temporary).map(paneScope);
    if (temporary.length) setCommands(current => current.filter(command => !temporary.includes(command.scope)
      || tabsRef.current.some(tab => tab.panes.some(pane => !ids.includes(pane.run) && paneScope(pane) === command.scope))));
  }

  function focusPane(tab: Tab, pane: Pane) {
    if (tabsRef.current.find(item => item.id === tab.id)?.focused !== pane.id) {
      setTab(tab.id, current => ({ ...current, focused: pane.id }));
    }
  }

  function sendInput(tabId: string, pane: Pane, text: string, user: boolean, paste = false, track = user) {
    const tab = tabsRef.current.find(item => item.id === tabId);
    if (!tab || !text) return;
    const inputs = inputTargets(tab, pane.id, user).map(target => {
      const surface = surfaces.current.get(target.run);
      if (track) surface?.trackInput(text);
      return { id: target.run, data: paste ? surface?.paste(text) ?? text : text, user };
    });
    if (inputs.length) void api.input(inputs).catch(report);
  }

  function runCommand(tab: Tab, pane: Pane, command: QuickCommand) {
    const targets = inputTargets(tab, pane.id, true);
    if (!targets.length) return;
    if (settings.confirmRm && isRm(command.command)) {
      setDialog({ kind: 'rm', data: { tab: tab.id, from: pane.id, ids: targets.map(item => item.run), names: targets.map(item => paneName(item, t)), command } });
    } else {
      sendInput(tab.id, pane, command.command, true, true, false);
      surfaces.current.get(pane.run)?.focus();
    }
  }

  function confirmRm(value: Confirmation) {
    const tab = tabsRef.current.find(item => item.id === value.tab);
    const from = tab?.panes.find(pane => pane.id === value.from);
    const current = tab ? inputTargets(tab, value.from, true) : [];
    setDialog(undefined);
    if (!tab || !from || current.length !== value.ids.length || current.some((pane, index) => pane.run !== value.ids[index])) {
      toast(t("目标会话已变化，请重新选择快捷命令"));
      return;
    }
    sendInput(tab.id, from, value.command.command, true, true, false);
    requestAnimationFrame(() => surfaces.current.get(from.run)?.focus());
  }

  function rememberGroups(names: string[]) {
    setGroups(current => [...new Set([...current, ...names.filter(Boolean)])]);
  }

  async function saveGroup(name: string) {
    const group = await api.createGroup(name);
    rememberGroups([group]);
    setFind('');
    setDialog(current => current === dialog ? undefined : current);
  }

  async function saveProfile(draft: ProfileDraft, action: 'save' | 'connect' | 'both') {
    const { secret, remember: _remember, ...value } = draft;
    const temporary = dialog?.kind === 'connection' ? dialog.temporary : undefined;
    const source = temporary?.connection.kind === 'ssh' ? temporary.connection : undefined;
    const canReuse = source && source.profile.host === draft.host && source.profile.user === draft.user
      && source.profile.port === draft.port && source.profile.auth === draft.auth && source.profile.keyPath === draft.keyPath;
    const credential = secret || (canReuse ? source.secret : undefined) || '';
    const profile = action === 'connect' ? { ...value, hasSecret: false }
      : await api.saveProfile({ ...draft, secret: credential }, temporary ? commands.filter(command => command.scope === draft.id) : undefined);
    if (action !== 'connect') {
      rememberGroups(profile.groups);
      setProfiles(list => list.some(item => item.id === profile.id)
        ? list.map(item => item.id === profile.id ? profile : item)
        : [...list, profile]);
      const memberships = profile.groups.length ? profile.groups : [''];
      setSelectedEntry(entry => entry?.profileId === profile.id && !memberships.includes(entry.group) ? undefined : entry);
      if (dialog?.kind === 'connection' && !dialog.profile) {
        setFolders(list => list.filter(group => !memberships.includes(group)));
        setFind('');
      }
    }
    if (temporary) setTabs(current => current.map(tab => ({ ...tab, panes: tab.panes.map(pane => pane.id === temporary.id
      ? { ...pane, connection: { kind: 'ssh', profile, secret: credential || undefined } }
      : pane) })));
    if (action === 'save') setDialog(undefined);
    else if (temporary) connect(profile, { replacing: temporary, secret: credential || undefined });
    else connect(profile, { temporary: action === 'connect', secret: credential || undefined });
  }

  async function saveCommand(draft: QuickCommand) {
    const temporary = draft.scope !== 'local' && !profiles.some(profile => profile.id === draft.scope);
    const command = temporary ? { ...draft, alias: draft.alias.trim(), group: draft.group.trim(), command: draft.command.trim() } : await api.saveCommand(draft);
    if (!command.alias || !command.command || /[\x00-\x1f\x7f]/.test(command.command)) throw new Error(t("请输入别名和一条有效的 Shell 命令"));
    setCommands(list => list.some(item => item.id === command.id)
      ? list.map(item => item.id === command.id ? command : item)
      : [...list, command]);
    setDialog(undefined);
  }

  async function removeCommand(command: QuickCommand) {
    if (command.scope === 'local' || profiles.some(profile => profile.id === command.scope)) await api.deleteCommand(command.id);
    setCommands(list => list.filter(item => item.id !== command.id));
    toast(t("快捷命令已删除"));
  }

  async function removeProfile(profile: Profile) {
    await api.deleteProfile(profile.id);
    setProfiles(list => list.filter(item => item.id !== profile.id));
    setSelectedEntry(entry => entry?.profileId === profile.id ? undefined : entry);
    setCommands(list => list.filter(item => item.scope !== profile.id));
    setDialog(undefined);
  }

  async function removeGroup(group: string) {
    await api.deleteGroup(group);
    setGroups(current => current.filter(name => name !== group));
    setProfiles(current => current.map(profile => profile.groups.includes(group)
      ? { ...profile, groups: profile.groups.filter(name => name !== group) }
      : profile));
    setSelectedEntry(entry => entry?.group === group ? undefined : entry);
    setFolders(current => current.filter(name => name !== group && name !== ''));
    setFind('');
    setDialog(undefined);
  }

  function decide(value: TrustDecision) {
    const item = trust[0];
    if (!item) return;
    setTrust(list => list.slice(1));
    if (!item.previous) api.trust(item.id, item.challenge, value);
  }

  function updateSettings(patch: Partial<Settings>) {
    setSettings(value => ({ ...value, ...patch }));
    if (!('fontSize' in patch)) {
      void api.settings(patch).catch(report);
      return;
    }
    Object.assign(pendingSettings.current, patch);
    clearTimeout(settingsTimer.current);
    settingsTimer.current = setTimeout(() => {
      const pending = pendingSettings.current;
      pendingSettings.current = {};
      void api.settings(pending).catch(report);
    }, 160);
  }

  async function changeBackground(action: 'choose' | 'remove') {
    try {
      const image = await api.background(action);
      if (action === 'choose' && image && image.src !== background?.src) {
        setSettings(value => ({ ...value, windowTransparency: 0 }));
      }
      setBackground(image);
    } catch (error) { report(error); }
  }

  function dragSplit(event: PointerEvent<HTMLDivElement>, tab: Tab) {
    const handle = event.currentTarget;
    const grid = handle.parentElement!;
    const rect = grid.getBoundingClientRect();
    const side = tab.direction === 'side';
    const size = side ? rect.width : rect.height;
    const start = side ? event.clientX : event.clientY;
    let value = tab.ratio;
    const move = (pointer: globalThis.PointerEvent) => {
      const position = side ? pointer.clientX : pointer.clientY;
      value = Math.min(72, Math.max(28, tab.ratio + (position - start) / size * 100));
      grid.style.setProperty('--split', value + '%');
    };
    const finish = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', finish);
      setTab(tab.id, current => ({ ...current, ratio: value }));
    };
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', finish);
  }

  const termPanes = tabs.flatMap(tab => tab.panes);
  const filter = find.trim().toLowerCase();
  const grouped = new Map<string, Profile[]>();
  for (const profile of profiles) {
    const matches = [profile.name, profile.host].some(part => part.toLowerCase().includes(filter));
    for (const group of profile.groups.length ? profile.groups : ['']) {
      if (!matches && !group.toLowerCase().includes(filter)) continue;
      const members = grouped.get(group);
      if (members) members.push(profile);
      else grouped.set(group, [profile]);
    }
  }
  const visibleGroups = groups.filter(group => group.toLowerCase().includes(filter) || grouped.has(group));
  if (grouped.has('')) visibleGroups.push('');
  const availableFile = workspace?.panes.find(pane => pane.run === file && pane.state === 'ready')?.run;
  const currentTrust = trust[0];
  const canSplit = workspace?.panes.every(isTerminal) ?? false;

  return <TranslationContext.Provider value={t}><div className={`app ${dark ? 'dark' : 'light'} ${api.platform === 'darwin' ? 'mac' : 'win'} ${background ? 'image-background' : 'solid-background'}`}
    style={{ '--window-opacity': `${windowOpacity}%`, '--window-background': background ? 'transparent' : `rgb(${shade} ${shade} ${shade})`,
      '--solid-text': terminalDark ? '#fff' : '#000', '--accent': settings.accentColor,
      '--accent-foreground': accentForeground(settings.accentColor) } as CSSProperties}>
    <div className="app-background" aria-hidden="true">
      {background && <div className="app-wallpaper" style={{ backgroundImage: `url("${background.src}")` }} />}
    </div>
    <div className={`titlebar-region ${titlebarMode}`}>
      <div className="titlebar" data-tauri-drag-region />
    </div>
    <div className={`body ${settings.collapsed ? 'collapsed' : ''}`}>
      <aside className="sidebar" aria-label={t("服务器会话")}>
        <header>
          {!settings.collapsed && <>
            <h1>{t("会话")}</h1>
            <button className="icon-button" aria-label={t("新建连接")} title={t("新建连接")} disabled={!loaded}
              onClick={() => setDialog({ kind: 'connection' })}><Plus /></button>
            <button className="icon-button" aria-label={t('添加分组')} title={t('添加分组')} disabled={!loaded}
              onClick={() => setDialog({ kind: 'group' })}><FolderPlus /></button>
          </>}
          <button className="icon-button" aria-label={settings.collapsed ? t("展开会话栏") : t("折叠会话栏")}
            title={settings.collapsed ? t("展开会话栏") : t("折叠会话栏")} onClick={() => updateSettings({ collapsed: !settings.collapsed })}>
            {settings.collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
        </header>
        {settings.collapsed ? <button className="icon-button rail-session" title={focused ? paneName(focused, t) : t("会话")}
          aria-label={t("展开服务器会话")} onClick={() => updateSettings({ collapsed: false })}><PanelsTopLeft />
          {termPanes.some(pane => pane.state === 'ready' && pane.connection.kind !== 'local') && <i />}</button>
          : <>
            <label className="search-box"><Search size={16} /><input value={find} aria-label={t("搜索会话")} placeholder={t("搜索会话")} onChange={event => setFind(event.target.value)} /></label>
            <div className="session-tree">
              {visibleGroups.map(group => {
                const name = group || t('根目录');
                const expanded = !folders.includes(group) || Boolean(filter);
                const addSession = t('在「{0}」中添加会话', name);
                return <section key={group}>
                  <div className="group-header">
                    <button className="group-row" aria-expanded={expanded}
                      onClick={() => setFolders(list => list.includes(group) ? list.filter(item => item !== group) : [...list, group])}>
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<Folder size={16} /><span title={name}>{name}</span>
                    </button>
                    <button className="icon-button group-add" aria-label={addSession} title={addSession}
                      onClick={() => setDialog({ kind: 'connection', group })}><Plus /></button>
                    {group && <button className="icon-button tree-delete" aria-label={t('删除「{0}」', name)} title={t('删除分组')}
                      onClick={() => setDialog({ kind: 'removeGroup', group })}><Trash2 /></button>}
                  </div>
                  {expanded && grouped.get(group)?.map(profile => {
                    const connected = termPanes.some(pane => paneScope(pane) === profile.id && pane.state === 'ready');
                    const ProtocolIcon = protocolIcons[profile.protocol];
                    const selected = selectedEntry?.profileId === profile.id && selectedEntry.group === group;
                    const select = () => { if (!selected) setSelectedEntry({ profileId: profile.id, group }); };
                    return <div className="session-entry" key={profile.id}>
                      <button className={`session-row ${selected ? 'selected' : ''}`}
                        title={`${profile.protocol.toUpperCase()} · ${profile.user ? profile.user + '@' : ''}${profile.host}:${profile.port}`} aria-pressed={selected}
                        onClick={select}
                        onDoubleClick={() => connect(profile)}
                        onContextMenu={event => {
                          event.preventDefault();
                          select();
                          setMenu({ kind: 'profile', x: event.clientX, y: event.clientY, value: profile });
                        }}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            if (!event.repeat) {
                              select();
                              connect(profile);
                            }
                            return;
                          }
                          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                          event.preventDefault();
                          select();
                          const box = event.currentTarget.getBoundingClientRect();
                          setMenu({ kind: 'profile', x: box.right, y: box.top, value: profile });
                        }}><ProtocolIcon className="session-protocol-icon" size={14} aria-hidden="true" /><span>{profile.name}</span><i className={connected ? 'online' : ''} />
                      </button>
                      <button className="icon-button tree-delete" aria-label={t('删除「{0}」', profile.name)} title={t('删除会话')}
                        onClick={() => setDialog({ kind: 'removeProfile', profile })}><Trash2 /></button>
                    </div>;
                  })}
                </section>;
              })}
              {!visibleGroups.length && <p className="session-empty">{filter ? t("没有匹配的会话") : t("暂无会话")}</p>}
            </div>
          </>}
        <footer className="sidebar-foot">
          <button disabled={!loaded} title={t("快速连接")} aria-label={t("快速连接")} onClick={() => setDialog({ kind: 'connection', useSelected: true })}><Zap />{!settings.collapsed && <span>{t("快速连接")}</span>}</button>
          <button disabled={!loaded} title={t("本地终端")} aria-label={t("本地终端")} onClick={() => addPane({ kind: 'local' })}><TerminalIcon />{!settings.collapsed && <span>{t("本地终端")}</span>}</button>
          <button title={t("设置")} aria-label={t("设置")} onClick={() => setDialog({ kind: 'settings', section: 'appearance' })}><Gear />{!settings.collapsed && <span>{t("设置")}</span>}</button>
          <div className="sidebar-meta">
            <span className="app-version">V{version}</span>
            <button className="icon-button github-link" title={t("打开 GitHub")} aria-label={t("打开 GitHub")} onClick={() => void api.openGitHub().catch(report)}><Github /></button>
            {updater.version && <button className="icon-button update-link" title={t('有新版本可用')} aria-label={t('有新版本可用')}
              onClick={() => setDialog({ kind: 'settings', section: 'updates' })}><ArrowDownToLine /></button>}
          </div>
        </footer>
      </aside>
      <main className="main">
        <div className="workbar">
          <div className="tabs" aria-label={t("连接标签")}>
            {tabs.map(tab => <div className={`tab ${tab.id === active ? 'active' : ''}`} key={tab.id}
              onContextMenu={event => { event.preventDefault(); setMenu({ kind: 'tab', id: tab.id, x: event.clientX, y: event.clientY }); }}>
              <button aria-pressed={tab.id === active} onClick={() => { setActive(tab.id); setFile(undefined); }} onKeyDown={event => {
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                event.preventDefault();
                const bounds = event.currentTarget.getBoundingClientRect();
                setMenu({ kind: 'tab', id: tab.id, x: bounds.left, y: bounds.bottom });
              }}>
                <i className={tab.panes.some(pane => pane.state === 'ready') ? 'online' : ''} />
                <span>{tab.panes.length > 1 ? t("分屏工作区") : paneName(tab.panes[0], t)}</span>
              </button>
              <button className="icon-button" aria-label={t("关闭标签 {0}", paneName(tab.panes[0], t))}
                onClick={() => requestClose(t("关闭当前会话"), { tabs: [tab.id] })}><X /></button>
            </div>)}
            <button className="icon-button new-tab" title={t("新建连接")} aria-label={t("新建连接")} disabled={!loaded} onClick={() => setDialog({ kind: 'connection' })}><Plus /></button>
          </div>
          <div className="work-tools">
            {workspace && workspace.panes.length === 2 && <button className="sync" role="switch" aria-checked={workspace.sync}
              aria-label={t("同步输入")} disabled={!workspace.panes.every(pane => pane.state === 'ready')}
              onClick={() => setTab(workspace.id, tab => ({ ...tab, sync: !tab.sync }))}>{t("同步输入")}{workspace.sync ? ' · 2' : ''}<i /></button>}
            <button className="icon-button" title={t("分屏")} aria-label={t("分屏")} disabled={!canSplit} onClick={() => workspace && canSplit && setDialog({ kind: 'split', tab: workspace.id })}><SplitSquareHorizontal size={activeIconSize} /></button>
          </div>
        </div>
        <div className="workarea">
          <div className="workspaces">
            {tabs.length === 0 && <div className="empty-terminal">
              <div className="empty-content">
                <img className="empty-mark" src="logo.png" alt="" draggable={false} />
                <h2>{t("终端工作区")}</h2>
                <div><button className="button primary" disabled={!loaded} onClick={() => addPane({ kind: 'local' })}><TerminalIcon size={15} />{t("打开本地终端")}</button>
                  <button className="button" disabled={!loaded} onClick={() => setDialog({ kind: 'connection' })}><Plus size={16} />{t("新建连接")}</button></div>
                {!loaded && <small>{t("正在打开本地工作区…")}</small>}
              </div>
            </div>}
            {tabs.map(tab => <Suspense key={tab.id} fallback={<div className="empty-terminal" hidden={tab.id !== active}>
              <span role="status">{t("正在打开会话…")}</span></div>}>
              <div className={`pane-grid ${tab.panes.length === 2 ? tab.direction : ''}`}
              style={{ '--split': `${tab.ratio}%` } as CSSProperties} hidden={tab.id !== active}>
              {tab.panes.map((pane, index) => {
                const Remote = pane.connection.kind === 'sftp' ? SftpPane : pane.connection.kind === 'vnc' ? VncPane : undefined;
                if (Remote) return <Remote key={pane.id} pane={pane}
                  onState={(state, message) => updateConnectionState(pane.run, state, message)}
                  onReconnect={() => reconnect(pane)} onClose={() => requestClose(t("关闭当前会话"), { tab: tab.id, pane: pane.id })} />;
                return <Fragment key={pane.id}>
                  {index > 0 && <div className="divider" role="separator" tabIndex={0}
                    aria-label={t("调整分屏比例")} aria-valuenow={Math.round(tab.ratio)}
                    aria-orientation={tab.direction === 'side' ? 'vertical' : 'horizontal'}
                    onPointerDown={event => dragSplit(event, tab)}
                    onKeyDown={event => {
                      const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : 0;
                      if (!direction) return;
                      event.preventDefault();
                      setTab(tab.id, value => ({ ...value, ratio: Math.max(28, Math.min(72, value.ratio + direction * 4)) }));
                    }} />}
                  <TerminalPane {...{ pane, settings, surfaces }} dark={terminalDark} visible={tab.id === active} focused={tab.focused === pane.id}
                    commands={commands.filter(command => command.scope === paneScope(pane))}
                    onFocus={() => focusPane(tab, pane)}
                    onInput={(data, user) => sendInput(tab.id, pane, data, user)}
                    onPaste={text => sendInput(tab.id, pane, text, true, true)}
                    onClipboardError={report}
                    onOpenError={message => updateConnectionState(pane.run, 'error', message)}
                    onReconnect={() => reconnect(pane)}
                    onClose={() => requestClose(t("关闭当前会话"), { tab: tab.id, pane: pane.id })}
                    onFiles={() => setFile(value => value === pane.run ? undefined : pane.run)}
                    onSaveTemporary={() => pane.connection.kind === 'ssh' && setDialog({ kind: 'connection', profile: pane.connection.profile, temporary: pane })}
                    onNewCommand={() => setDialog({ kind: 'command', owner: paneName(pane, t), draft: { id: crypto.randomUUID(), scope: paneScope(pane), alias: '', group: '', command: '' } })}
                    onCommand={command => runCommand(tab, pane, command)}
                    onCommandMenu={(value, x, y) => setMenu({ kind: 'command', value, x, y, owner: paneName(pane, t) })} />
                </Fragment>;
              })}
            </div></Suspense>)}
          </div>
          {availableFile && <FilePanel key={availableFile} id={availableFile} close={() => setFile(undefined)} />}
        </div>
        {(focused || !persistent) && <footer className="work-status">
          {focused && <><Circle fill="currentColor" size={7} />
            <span>{focused.connection.kind === 'local' ? t("本地") : focused.connection.kind.toUpperCase()}</span>
            {isTerminal(focused) && <><i /><span>UTF-8</span></>}<i /><span>{paneName(focused, t)}</span></>}
          {!persistent && <span className="storage-warning" role="status">{t("临时工作区 · 退出后清除本次变更")}</span>}
        </footer>}
      </main>
    </div>
    {notice && <div className="toast" role="status">{notice}</div>}
    {menu?.kind === 'tab' && tabs.some(tab => tab.id === menu.id) && <ContextMenu x={menu.x} y={menu.y}
      items={tabActions(tabs.findIndex(tab => tab.id === menu.id))} close={() => setMenu(undefined)} />}
    {menu && menu.kind !== 'tab' && <ContextMenu x={menu.x} y={menu.y} close={() => setMenu(undefined)} items={[
      { label: menu.kind === 'command' ? t("编辑快捷命令") : t("编辑会话"), run: () => {
        if (menu.kind === 'command') setDialog({ kind: 'command', draft: menu.value, owner: menu.owner });
        else setDialog({ kind: 'connection', profile: menu.value });
        setMenu(undefined);
      } },
      { label: menu.kind === 'command' ? t("删除快捷命令") : t("删除会话"), danger: true, run: () => {
        if (menu.kind === 'command') void removeCommand(menu.value).catch(report);
        else setDialog({ kind: 'removeProfile', profile: menu.value });
        setMenu(undefined);
      } },
    ]} />}
    {dialog?.kind === 'connection' && <ConnectionForm profile={dialog.profile} profiles={profiles} groups={groups} group={dialog.group}
      selected={dialog.useSelected ? selectedEntry?.profileId : undefined} locked={Boolean(dialog.temporary)} close={() => setDialog(undefined)}
      onSave={saveProfile} onConnect={(profile, kind, secret) => connect(profile, { kind, secret })} />}
    {dialog?.kind === 'group' && <GroupForm close={() => setDialog(undefined)} save={saveGroup} />}
    {dialog?.kind === 'secret' && <SecretForm {...dialog} close={() => setDialog(undefined)} />}
    {dialog?.kind === 'settings' && <SettingsPanel initial={dialog.section} {...{ settings, background }} dark={terminalDark}
      update={updateSettings} change={changeBackground} close={() => setDialog(undefined)}
      updater={updater} hasOpenTabs={tabs.length > 0}
      hasPasswordSessions={profiles.some(profile => profile.protocol === 'ssh' && profile.auth === 'password')}
      onImport={imported => {
        rememberGroups(imported.flatMap(profile => profile.groups));
        setProfiles(current => [...current, ...imported.filter(profile => !current.some(item => item.id === profile.id))]);
      }} />}
    {dialog?.kind === 'command' && <CommandForm {...dialog} close={() => setDialog(undefined)} save={saveCommand} />}
    {dialog?.kind === 'split' && <SplitPicker tab={tabs.find(tab => tab.id === dialog.tab)!} profiles={profiles.filter(profile => profile.protocol === 'ssh')}
      close={() => setDialog(undefined)} apply={(direction, profile) => {
        const tab = tabs.find(item => item.id === dialog.tab);
        if (!tab) return;
        setDialog(undefined);
        if (tab.panes.length === 2) setTab(tab.id, value => ({ ...value, direction }));
        else if (profile) connect(profile, { target: { tab: tab.id, direction } });
        else addPane({ kind: 'local' }, { tab: tab.id, direction });
      }} />}
    {dialog?.kind === 'removeProfile' && <DeleteForm title={t('删除会话')}
      message={t('删除「{0}」及其保存的快捷命令？', dialog.profile.name)}
      confirm={() => removeProfile(dialog.profile)} close={() => setDialog(undefined)} />}
    {dialog?.kind === 'removeGroup' && <DeleteForm title={t('删除分组')}
      message={t('删除分组「{0}」？没有其他分组的会话将移到根目录。', dialog.group)}
      confirm={() => removeGroup(dialog.group)} close={() => setDialog(undefined)} />}
    {dialog?.kind === 'closeSessions' && <Modal title={dialog.title} close={() => setDialog(undefined)}>
      <div className="form-body confirmation-body" data-autofocus tabIndex={-1}>
        <p className="muted">{t("确认断开以下 {0} 个会话？", dialog.names.length)}</p>
        <div className="targets close-session-targets">{dialog.names.map((name, index) => <code key={index}>{name}</code>)}</div>
      </div>
      <footer className="dialog-actions"><div className="confirmation-buttons">
        <button className="button" onClick={() => setDialog(undefined)}>{t("取消")}</button>
        <button className="button warning" onClick={() => closeSessions(dialog.target)}>{t("确认关闭")}</button>
      </div></footer>
    </Modal>}
    {dialog?.kind === 'rm' && <Modal title={t("确认使用快捷命令")} icon={<AlertTriangle className="amber" />} close={() => setDialog(undefined)}>
      <div className="form-body">
        <strong>{dialog.data.command.alias}</strong>
        <code className="command-preview">{dialog.data.command.command}</code>
        <div className="targets"><span>{t("目标会话")}</span>{dialog.data.names.map((name, index) => <code key={dialog.data.ids[index]}>{name}</code>)}</div>
      </div>
      <footer className="dialog-actions"><button data-autofocus className="button" onClick={() => setDialog(undefined)}>{t("取消")}</button>
        <button className="button warning" onClick={() => confirmRm(dialog.data)}>{t("确认填入")}</button></footer>
    </Modal>}
    {currentTrust && <TrustForm key={currentTrust.challenge} challenge={currentTrust} decide={decide}
      showTrusted={() => { decide('reject'); setDialog({ kind: 'settings', section: 'trusted' }); }} />}
  </div></TranslationContext.Provider>;
}

function SplitPicker({ tab, profiles, close, apply }: {
  tab: Tab; profiles: Profile[]; close(): void; apply(direction: Direction, profile?: Profile): void;
}) {
  const t = useTranslation();
  const [direction, setDirection] = useState<Direction>(tab.direction);
  const [host, setHost] = useState('local');
  return <Modal title={t("终端分屏")} close={close}>
    <form onSubmit={event => { event.preventDefault(); apply(direction, profiles.find(profile => profile.id === host)); }}>
      <div className="form-body">
        <div className="field"><span>{t("布局")}</span><div className="segmented">
          <button type="button" aria-pressed={direction === 'side'} onClick={() => setDirection('side')}>{t("左右分屏")}</button>
          <button type="button" aria-pressed={direction === 'stack'} onClick={() => setDirection('stack')}>{t("上下分屏")}</button>
        </div></div>
        {tab.panes.length === 1 && <label>{t("第二个 Shell")}<select value={host} onChange={event => setHost(event.target.value)}>
          <option value="local">{t("本地终端")}</option>{profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select></label>}
      </div>
      <footer className="dialog-actions"><button type="button" className="button" onClick={close}>{t("取消")}</button>
        <button className="button primary">{tab.panes.length > 1 ? t("应用") : t("打开分屏")}</button></footer>
    </form>
  </Modal>;
}

createRoot(document.getElementById('root')!).render(<App />);
