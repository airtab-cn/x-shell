import { languageNames, useTranslation } from './i18n';
import { useEffect, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { ArrowDownToLine, ArrowLeftRight, ExternalLink, ImagePlus, Keyboard, ListOrdered, Palette, Plus, ShieldCheck, Sparkles, Terminal, Trash2 } from 'lucide-react';
import { version } from '../../package.json';
import { api, errorText } from './api';
import { Modal } from './forms';
import { SettingsSelect } from './settings-select';
import { terminalFontChoice, terminalFontFamily } from './terminal-font';
import { defaults, terminalForeground } from '../shared/model';
import type { Background, HighlightRule, Profile, SelectedBackup, Settings, SidebarSort, TrustedHost } from '../shared/model';
import { formatShortcut, pressedShortcut, shortcutActions, shortcutBinding, shortcutLabels } from '../shared/shortcuts';
import type { ShortcutAction, Shortcuts } from '../shared/shortcuts';
import type { useUpdater } from './updater';

const sections = {
  appearance: { label: '外观', icon: Palette },
  sorting: { label: '会话排序', icon: ListOrdered },
  terminal: { label: '终端', icon: Terminal },
  highlights: { label: '关键词高亮', icon: Sparkles },
  keys: { label: '快捷键', icon: Keyboard },
  trusted: { label: '信任主机', icon: ShieldCheck },
  migration: { label: '会话迁移', icon: ArrowLeftRight },
  updates: { label: '软件更新', icon: ArrowDownToLine },
} as const;

type UpdateSettings = (value: Partial<Settings>) => void;

const languageOptions = (Object.keys(languageNames) as Settings['language'][]).map(value => ({
  value, label: languageNames[value], lang: value,
}));

const sortOptions: { value: SidebarSort; label: string }[] = [
  { value: 'createdAsc', label: '创建时间升序' },
  { value: 'createdDesc', label: '创建时间降序' },
  { value: 'nameAsc', label: '名称升序' },
  { value: 'nameDesc', label: '名称降序' },
];

function BackgroundSetting({ background, settings, update, change }:
  { background: Background | null; settings: Settings; update(value: Partial<Settings>): void; change(action: 'choose' | 'remove'): Promise<void> }) {
  const t = useTranslation();
  const [changing, setChanging] = useState(false);
  const setting = background ? 'windowTransparency' : 'backgroundShade';
  async function changeImage(action: 'choose' | 'remove') {
    setChanging(true);
    try { await change(action); } finally { setChanging(false); }
  }
  return <div className="settings-group">
    <label className="settings-row range-row">
      <span><strong>{t("窗口背景透明度")}</strong><small>{background ? t("0% 完整显示图片") : t("从纯黑到纯白")}</small></span>
      <span><output>{settings[setting]}%</output><input type="range" min={0} max={100}
        value={settings[setting]} disabled={changing} aria-label={t("窗口背景透明度")}
        onChange={event => update({ [setting]: Number(event.target.value) })} /></span>
    </label>
    <div className="image-row settings-row">
      {background ? <img src={background.src} alt="" /> : <span className="image-placeholder"><ImagePlus size={17} /></span>}
      <span title={background?.name}><strong>{t("背景图片")}</strong><small>{background?.name ?? t("选择本地图片")}</small></span>
      <button className="button compact" disabled={changing} onClick={() => void changeImage('choose')}>{background ? t("更换") : t("选择")}</button>
      {background && <button className="button subtle compact" disabled={changing} onClick={() => void changeImage('remove')}>{t("移除")}</button>}
    </div>
  </div>;
}

export function SettingsPanel({ initial, settings, background, dark, update, change, close, hasPasswordSessions, onImport, updater, hasOpenTabs }:
  { initial: 'appearance' | 'terminal' | 'trusted' | 'updates'; settings: Settings; background: Background | null; dark: boolean;
    update(value: Partial<Settings>): void; change(action: 'choose' | 'remove'): Promise<void>; close(): void;
    hasPasswordSessions: boolean; onImport(profiles: Profile[]): void;
    updater: ReturnType<typeof useUpdater>; hasOpenTabs: boolean }) {
  const t = useTranslation();
  const [section, setSection] = useState<keyof typeof sections>(initial);
  const [trusted, setTrusted] = useState<TrustedHost[]>([]);
  const [error, setError] = useState('');
  const load = async () => {
    try { setTrusted(await api.trustedHosts()); } catch (e) { setError(errorText(e)); }
  };
  useEffect(() => { if (section === 'trusted') void load(); }, [section]);
  return <Modal title={t("设置")} close={close} className="settings-dialog">
    <div className="settings-layout">
    <nav className="settings-navigation" aria-label={t("设置分类")} data-autofocus tabIndex={-1}>
      {(Object.keys(sections) as (keyof typeof sections)[]).map(value => {
        const ItemIcon = sections[value].icon;
        return <button key={value} aria-pressed={value === section} onClick={() => setSection(value)}>
          <ItemIcon size={16} />{t(sections[value].label)}
        </button>;
      })}
    </nav>
    <section className="form-body settings-body" key={section} tabIndex={0} aria-label={t(sections[section].label)}>
      <h2>{t(sections[section].label)}</h2>
      {section === 'appearance' && <>
        <div className="settings-group">
        <SettingsSelect label={t('语言')} value={settings.language} options={languageOptions} onChange={language => update({ language })} />
        <SettingsSelect label={t("主题")} value={settings.theme}
          options={[{ value: 'dark', label: t("深色") }, { value: 'light', label: t("浅色") }, { value: 'system', label: t("跟随系统") }]}
          onChange={theme => {
            if (theme === 'system') {
              update({ theme });
              return;
            }
            update({ theme, [background ? 'windowTransparency' : 'backgroundShade']: theme === 'light' ? 100 : 0 });
          }} />
        <AccentSetting color={settings.accentColor} update={update} />
        <SettingsSelect label={t("关闭按钮行为")} value={settings.windowCloseAction}
          options={[{ value: 'minimize', label: t("最小化窗口") }, { value: 'quit', label: t("退出应用") }]}
          onChange={windowCloseAction => update({ windowCloseAction })} />
        </div>
        <h3>{t("窗口背景")}</h3>
        <BackgroundSetting {...{ background, settings, update, change }} />
      </>}
      {section === 'sorting' && <>
        <p className="muted">{t('拖动会保存手动顺序。选择规则会重新排序。')}</p>
        <div className="settings-group">
          <SettingsSelect label={t('分组排序')} value={settings.groupSort} reapply
            options={sortOptions.map(({ value, label }) => ({ value, label: t(label) }))}
            onChange={groupSort => update({ groupSort })} />
          <SettingsSelect label={t('分组内会话排序')} value={settings.sessionSort} reapply
            options={sortOptions.map(({ value, label }) => ({ value, label: t(label) }))}
            onChange={sessionSort => update({ sessionSort })} />
        </div>
      </>}
      {section === 'terminal' && <>
        <div className="settings-group">
        <TerminalFontPicker font={settings.font} update={update} />
        <label className="settings-row range-row"><strong>{t("字号")}</strong><span><output>{settings.fontSize}</output><input type="range" aria-label={t("字号")} min="10" max="28" value={settings.fontSize}
          onChange={event => update({ fontSize: Number(event.target.value) })} /></span></label>
        <SettingsSelect label={t("光标样式")} value={settings.cursor} onChange={cursor => update({ cursor })}
          options={[{ value: 'block', label: t("方块") }, { value: 'bar', label: t("竖线") }, { value: 'underline', label: t("下划线") }]} />
        <SettingsSelect label={t("终端回看行数")} value={settings.scrollback} onChange={scrollback => update({ scrollback })}
          options={[500, 1000, 2000, 4000].map(value => ({ value, label: t("{0} 行", value) }))} />
        <label className="settings-row">
        <span><strong>{t("rm 快捷命令二次确认")}</strong><small>{t("使用 rm 开头的快捷命令时显示实际命令和目标会话。")}</small></span>
        <input type="checkbox" checked={settings.confirmRm} onChange={event => update({ confirmRm: event.target.checked })} />
        </label>
        </div>
        <h3>{t("鼠标")}</h3>
        <div className="settings-group">
          <label className="settings-row"><strong>{t("鼠标左键双击复制")}</strong>
            <input type="checkbox" checked={settings.doubleClickCopy} onChange={event => update({ doubleClickCopy: event.target.checked })} />
          </label>
          <label className="settings-row"><strong>{t("鼠标右键自动粘贴")}</strong>
            <input type="checkbox" checked={settings.rightClickPaste} onChange={event => update({ rightClickPaste: event.target.checked })} />
          </label>
        </div>
        <h3>{t("文字颜色")}</h3>
        <TerminalColors {...{ settings, dark, update }} />
        <SessionLogSettings />
      </>}
      {section === 'highlights' && <Highlights rules={settings.highlights} update={update} />}
      {section === 'keys' && <ShortcutSettings shortcuts={settings.shortcuts} update={update} />}
      {section === 'trusted' && <>
        <p className="muted">{t("首次连接 SSH 或 SFTP 时，核对服务器指纹并选择「信任并连接」，记录就会保存在这里。以后应用会用它核验同一主机的身份，移除记录后下次连接会重新询问。")}</p>
        {!trusted.length && <p className="muted">{t("暂无已信任的主机")}</p>}
        {trusted.map(host => <div className="trusted-row" key={host.host + ':' + host.port}>
          <div><strong>{host.host}:{host.port}</strong><small className="mono">{host.fingerprint}</small></div>
          <button className="icon-button" title={t("移除信任")} aria-label={t("移除 {0} 的信任", host.host)} onClick={async () => {
            try { await api.forgetHost(host.host, host.port); await load(); } catch (e) { setError(errorText(e)); }
          }}><Trash2 /></button>
        </div>)}
        {error && <p className="form-error" role="alert">{t(error)}</p>}
      </>}
      {section === 'migration' && <SessionMigration {...{ hasPasswordSessions, onImport }} />}
      {section === 'updates' && <UpdateSettings updater={updater} hasOpenTabs={hasOpenTabs} />}
    </section>
    </div>
  </Modal>;
}

function SessionLogSettings() {
  const t = useTranslation();
  const [directory, setDirectory] = useState<{ path: string; custom: boolean }>();
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api.sessionLogDirectory().then(setDirectory).catch(failure => setError(errorText(failure)));
  }, []);
  async function change(action: 'choose' | 'reset') {
    setChanging(true);
    setError('');
    try { setDirectory(await api.sessionLogDirectory(action)); }
    catch (failure) { setError(errorText(failure)); }
    finally { setChanging(false); }
  }
  return <>
    <h3>{t('会话日志')}</h3>
    <div className="settings-group">
      <div className="settings-row log-directory-row">
        <span><strong>{t('日志保存目录')}</strong><small title={directory?.path}>{directory?.path}</small></span>
        <button className="button compact" disabled={changing} onClick={() => void change('choose')}>{t('选择')}</button>
        {directory?.custom && <button className="button subtle compact" disabled={changing}
          onClick={() => void change('reset')}>{t('重置')}</button>}
      </div>
    </div>
    <p className="muted">{t('在 SSH 会话中开启记录。日志以纯文本保存，可能包含终端中输入的敏感信息。')}</p>
    {error && <p className="form-error" role="alert">{t(error)}</p>}
  </>;
}

function UpdateSettings({ updater, hasOpenTabs }: { updater: ReturnType<typeof useUpdater>; hasOpenTabs: boolean }) {
  const t = useTranslation();
  const [confirm, setConfirm] = useState(false);
  const [notesError, setNotesError] = useState('');
  const { status, percent, error } = updater;
  const working = status === 'checking' || status === 'downloading' || status === 'installing';
  return <>
    <div className="settings-group">
      <div className="settings-row">
        <span><strong>{t('当前版本')}</strong><small>V{version}</small></span>
        <button className="button compact" disabled={working || confirm || status === 'installed'}
          onClick={() => void updater.check(true)}>{t('检查更新')}</button>
      </div>
      {updater.version && <div className="settings-row">
        <span><strong>{t('有新版本可用')}</strong><small>V{updater.version}</small></span>
        <button className="button primary compact" disabled={working || confirm} onClick={() => {
          if (hasOpenTabs) setConfirm(true);
          else void updater.install();
        }}>{status === 'installed' ? t('重新启动') : t('下载并安装')}</button>
      </div>}
      <div className="settings-row">
        <button className="button subtle compact" onClick={() => {
          setNotesError('');
          void api.openGitHub('latestRelease').catch(failure => setNotesError(errorText(failure)));
        }}><ExternalLink size={14} />{t('查看更新说明')}</button>
      </div>
    </div>
    {status === 'checking' && <p className="muted" role="status">{t('正在检查更新…')}</p>}
    {status === 'current' && <p className="muted" role="status">{t('已是最新版本。')}</p>}
    {status === 'downloading' && <div className="update-progress" role="status">
      <span>{t('正在下载更新…')}</span><progress aria-label={t('正在下载更新…')} max={100} value={percent} />
    </div>}
    {status === 'installing' && <p className="muted" role="status">{t('正在安装更新…')}</p>}
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    {notesError && <p className="form-error" role="alert">{t(notesError)}</p>}
    {confirm && <div className="settings-group">
      <p className="muted">{t('安装后应用会重启，所有打开的会话都会断开。')}</p>
      <div className="settings-row">
        <button className="button compact" onClick={() => setConfirm(false)}>{t('取消')}</button>
        <button className="button primary compact" onClick={() => { setConfirm(false); void updater.install(); }}>{t('继续')}</button>
      </div>
    </div>}
  </>;
}

function ShortcutSettings({ shortcuts, update }: { shortcuts: Shortcuts; update: UpdateSettings }) {
  const t = useTranslation();
  const [recording, setRecording] = useState<ShortcutAction>();
  const [error, setError] = useState('');
  const platform = api.platform;

  function assign(action: ShortcutAction, value?: string) {
    const next = { ...shortcuts };
    if (value) next[action] = value;
    else delete next[action];
    const binding = shortcutBinding(action, next, platform);
    const conflict = shortcutActions.find(other => other !== action && shortcutBinding(other, next, platform) === binding);
    if (conflict) {
      setError(t("此组合键已用于「{0}」。", t(shortcutLabels[conflict])));
      return;
    }
    update({ shortcuts: next });
    setRecording(undefined);
    setError('');
  }

  function record(action: ShortcutAction, event: KeyboardEvent<HTMLButtonElement>) {
    if (recording !== action || event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { setRecording(undefined); setError(''); return; }
    if (event.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
    const binding = pressedShortcut(event.nativeEvent);
    if (!binding) { setError(t("请同时使用 Ctrl、Alt 或系统修饰键。")); return; }
    const mac = platform === 'darwin';
    if (mac && /^Meta\+(?:KeyQ|KeyW|KeyM|KeyH)$/.test(binding)
      || !mac && /^(?:Alt\+F4|Ctrl\+Alt\+Delete)$/.test(binding)) {
      setError(t("此组合键由系统保留，请换一个。"));
      return;
    }
    assign(action, binding);
  }

  return <>
    <p className="muted">{t("点击快捷键后按下新的组合键。按 Esc 取消。")}</p>
    <div className="settings-group">
      {shortcutActions.map(action => <div className="settings-row shortcut-row" key={action}>
        <strong>{t(shortcutLabels[action])}</strong>
        <div className="color-controls">
          {shortcuts[action] && <button className="button subtle compact" aria-label={t("重置{0}", t(shortcutLabels[action]))} onClick={() => assign(action)}>{t("重置")}</button>}
          <button className="button compact shortcut-key" aria-label={t("{0}快捷键", t(shortcutLabels[action]))} aria-pressed={recording === action}
            onClick={() => { setRecording(action); setError(''); }} onBlur={() => setRecording(undefined)} onKeyDown={event => record(action, event)}>
            <kbd>{recording === action ? t("请按组合键") : formatShortcut(shortcutBinding(action, shortcuts, platform), platform)}</kbd>
          </button>
        </div>
      </div>)}
    </div>
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    <div><button className="button subtle compact" onClick={() => { update({ shortcuts: {} }); setRecording(undefined); setError(''); }}>{t("恢复默认快捷键")}</button></div>
  </>;
}

function AccentSetting({ color, update }: { color: string; update: UpdateSettings }) {
  const t = useTranslation();
  const [code, setCode] = useState<string>();
  const normalized = code?.trim().replace(/^#/, '');
  const invalid = code !== undefined && !/^[0-9a-f]{6}$/i.test(normalized ?? '');
  return <div className="settings-row accent-row">
    <div><strong>{t("主题色")}</strong><small>{invalid ? t("请输入 6 位十六进制色值") : t("取色或输入 HEX 色值")}</small></div>
    <div className="color-controls">
      <input type="color" aria-label={t("选择主题色")} value={color} onChange={event => { setCode(undefined); update({ accentColor: event.target.value }); }} />
      <input className="mono accent-code" aria-label={t("主题色色值")} maxLength={7} value={code ?? color.toUpperCase()}
        spellCheck={false} autoComplete="off" aria-invalid={invalid} onChange={event => {
          const value = event.target.value;
          setCode(value);
          if (/^#?[0-9a-f]{6}$/i.test(value)) update({ accentColor: `#${value.replace(/^#/, '').toLowerCase()}` });
        }} onBlur={() => setCode(undefined)} onKeyDown={event => { if (event.key === 'Enter' && !invalid) event.currentTarget.blur(); }} />
      <button className="button subtle compact" aria-label={t("重置主题色")} onClick={() => { setCode(undefined); update({ accentColor: defaults.accentColor }); }}>{t("重置")}</button>
    </div>
  </div>;
}

function TerminalFontPicker({ font, update }: { font: string; update: UpdateSettings }) {
  const t = useTranslation();
  const [installed, setInstalled] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void api.terminalFonts().then(fonts => { if (current) setInstalled(fonts); }).catch(console.error);
    return () => { current = false; };
  }, []);
  const mac = api.platform === 'darwin';
  const families = [...new Set([...(mac ? ['Menlo', 'Monaco'] : ['Cascadia Mono', 'Cascadia Code', 'Consolas']),
    'Courier New', ...installed])];
  const value = font === 'Courier New, monospace' ? 'font:Courier New' : terminalFontChoice(font);
  return <SettingsSelect label={t('字体')} value={value} onChange={font => update({ font })} options={[
    { value: 'system-terminal', label: t('系统终端字体（{0}）', mac ? 'SF Mono' : 'Cascadia Mono') },
    ...families.map(name => ({ value: `font:${name}`, label: name })),
    { value: 'monospace', label: t('浏览器等宽') },
  ]} />;
}

function TerminalColors({ settings, dark, update }: { settings: Settings; dark: boolean; update: UpdateSettings }) {
  const t = useTranslation();
  const output = settings.outputColor ?? terminalForeground(dark);
  const input = settings.inputColor ?? terminalForeground(dark);
  return <>
    <div className="settings-group">
      {(['outputColor', 'inputColor'] as const).map(key => <div className="settings-row" key={key}>
        <label htmlFor={key}><strong>{key === 'outputColor' ? t("默认输出") : t("手动输入回显")}</strong></label>
        <div className="color-controls">
          {settings[key] && <button className="button subtle compact" onClick={() => update({ [key]: null })}>{t("恢复主题默认")}{' '}</button>}
          <input id={key} type="color" value={key === 'outputColor' ? output : input} onChange={event => update({ [key]: event.target.value })} />
        </div>
      </div>)}
    </div>
    <div className="terminal-preview" style={{ fontFamily: terminalFontFamily(settings.font, api.platform), fontSize: settings.fontSize, color: output }}>
      x-shell ~ $ <span style={{ color: input }}>pwd</span><br />/home/dev
    </div>
  </>;
}

function Highlights({ rules, update }: { rules: HighlightRule[]; update: UpdateSettings }) {
  const t = useTranslation();
  const [keyword, setKeyword] = useState('');
  const [color, setColor] = useState('#42be78');
  const [error, setError] = useState('');

  function save(value: string, color: string, index = rules.length) {
    const word = value.trim();
    if (!word || rules.some((rule, i) => i !== index && rule.keyword.toLowerCase() === word.toLowerCase())) {
      setError(t("请输入尚未添加的关键词。"));
      return false;
    }
    const highlights = [...rules];
    highlights[index] = { keyword: word, color };
    update({ highlights });
    setError('');
    return true;
  }

  return <>
    <p className="muted">{t("终端中匹配的文字会使用指定颜色，匹配时忽略大小写。")}</p>
    <div className="settings-group">
      {rules.map((rule, index) => <div className="settings-row highlight-row" key={rule.keyword}>
        <input type="text" maxLength={40} defaultValue={rule.keyword} aria-label={t("编辑关键词 {0}", rule.keyword)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
          onBlur={event => {
            const value = event.currentTarget.value.trim();
            if (value !== rule.keyword && !save(value, rule.color, index)) event.currentTarget.value = rule.keyword;
          }} />
        <input type="color" aria-label={t("{0} 的颜色", rule.keyword)} value={rule.color}
          onChange={event => save(rule.keyword, event.target.value, index)} />
        <button className="icon-button" aria-label={t("删除关键词 {0}", rule.keyword)} onClick={() => {
          update({ highlights: rules.filter((_, i) => i !== index) });
          setError('');
        }}><Trash2 size={15} /></button>
      </div>)}
      <form className="settings-row highlight-row" onSubmit={event => {
        event.preventDefault();
        if (rules.length < 32 && save(keyword, color)) setKeyword('');
      }}>
        <input type="text" aria-label={t("新关键词")} placeholder={t("添加关键词")} maxLength={40} disabled={rules.length >= 32}
          value={keyword} onChange={event => setKeyword(event.target.value)} />
        <input type="color" aria-label={t("新关键词颜色")} value={color} disabled={rules.length >= 32} onChange={event => setColor(event.target.value)} />
        <button className="icon-button" aria-label={t("添加关键词")} disabled={rules.length >= 32 || !keyword.trim()}><Plus size={16} /></button>
      </form>
    </div>
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    {rules.length >= 32 && <p className="muted">{t("最多设置 32 个关键词。")}</p>}
    <div><button className="button subtle compact" onClick={() => { update({ highlights: defaults.highlights }); setError(''); }}>{t("恢复默认关键词")}</button></div>
  </>;
}

function SessionMigration({ hasPasswordSessions, onImport }:
  { hasPasswordSessions: boolean; onImport(profiles: Profile[]): void }) {
  const t = useTranslation();
  const [mode, setMode] = useState<'export' | 'import'>(hasPasswordSessions ? 'export' : 'import');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [file, setFile] = useState<SelectedBackup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const exporting = mode === 'export';

  function select(next: typeof mode) {
    setMode(next);
    setPassword('');
    setConfirmation('');
    setFile(undefined);
    setError('');
    setMessage('');
  }

  async function chooseBackup() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const selected = await api.chooseSessionBackup();
      if (selected) setFile(selected);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exporting && (!file || !password)) return;
    setMessage('');
    setError('');
    if (exporting && password !== confirmation) {
      setError(t("两次输入的导出密码不一致。"));
      return;
    }
    setBusy(true);
    try {
      if (exporting) {
        const count = await api.exportSessions(password);
        if (count === null) return;
        setMessage(t("已导出 {0} 个会话。", count));
      } else if (file) {
        const result = await api.importSessions(file.id, password);
        onImport(result.profiles);
        setFile(undefined);
        setMessage(t("已导入 {0} 个会话，跳过 {1} 个已有会话。", result.profiles.length, result.skipped));
      }
      setPassword('');
      setConfirmation('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return <form className="session-migration" onSubmit={submit}>
    <div className="segmented">
      <button type="button" aria-pressed={exporting} disabled={busy || !hasPasswordSessions} onClick={() => select('export')}>{t("导出会话")}</button>
      <button type="button" aria-pressed={!exporting} disabled={busy} onClick={() => select('import')}>{t("导入会话")}</button>
    </div>
    <p className="muted">{exporting
      ? t("会话信息和已保存的 SSH 登录密码会加密到同一个备份文件。")
      : t("选择 .xshell 加密备份文件，再输入导出时设置的密码。")}</p>
    {!exporting && <div className="backup-file-row">
      <span title={file?.name}>{file?.name ?? t("尚未选择备份文件")}</span>
      <button type="button" className="button" disabled={busy} onClick={() => void chooseBackup()}>{file ? t("更换文件") : t("选择备份文件")}</button>
    </div>}
    <label>{exporting ? t("设置导出密码（至少 12 个字符）") : t("导出密码")}
      <input type="password" required autoComplete={exporting ? 'new-password' : 'off'} maxLength={1024}
        disabled={busy} value={password} onChange={event => setPassword(event.target.value)} />
    </label>
    {exporting && <label>{t("确认导出密码")}{' '}<input type="password" required autoComplete="new-password" maxLength={1024}
        disabled={busy} value={confirmation} onChange={event => setConfirmation(event.target.value)} />
    </label>}
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    {message && <p className="muted" role="status">{t(message)}</p>}
    <div><button className="button primary" disabled={busy || (exporting ? !hasPasswordSessions : !file || !password)}>
      {busy ? t("处理中…") : exporting ? t("选择保存位置") : t("开始导入")}
    </button></div>
  </form>;
}
