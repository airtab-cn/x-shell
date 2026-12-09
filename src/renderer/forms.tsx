import { useTranslation } from './i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { AlertTriangle, Check, ChevronRight, FolderOpen, FolderPlus, KeyRound, List, Monitor, Search, Terminal, X } from 'lucide-react';
import { api, errorText } from './api';
import type { AppEvent, Profile, ProfileDraft, Protocol, QuickCommand, TrustDecision } from '../shared/model';
import { GroupTags } from './group-tags';

export function Modal({ title, icon, children, close, cancel = close, className }:
  { title: string; icon?: ReactNode; children: ReactNode; close(): void; cancel?(): void; className?: string }) {
  const t = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className={className} aria-label={title} onCancel={event => { event.preventDefault(); cancel(); }}>
    <header className="dialog-head"><h2>{icon}{title}</h2>
      <button className="icon-button" aria-label={t("关闭")} onClick={close}><X /></button>
    </header>
    {children}
  </dialog>;
}

export function GroupForm({ save, close }: { save(name: string): Promise<void>; close(): void }) {
  const t = useTranslation();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={t('添加分组')} icon={<FolderPlus />} close={close}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (saving || !name.trim()) return;
      setError('');
      setSaving(true);
      try { await save(name); } catch (error) { setError(errorText(error)); } finally { setSaving(false); }
    }}>
      <div className="form-body">
        <label>{t('分组名称')}<input data-autofocus required maxLength={100} value={name}
          onChange={event => setName(event.target.value)} /></label>
        {error && <p className="form-error" role="alert">{t(error)}</p>}
      </div>
      <footer className="dialog-actions">
        <button type="button" className="button subtle" disabled={saving} onClick={close}>{t('取消')}</button>
        <button className="button primary" disabled={saving || !name.trim()}>{t('保存')}</button>
      </footer>
    </form>
  </Modal>;
}

export function DeleteForm({ title, message, confirm, close }:
  { title: string; message: string; confirm(): Promise<void>; close(): void }) {
  const t = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={title} close={() => { if (!deleting) close(); }}>
    <div className="form-body confirmation-body" data-autofocus tabIndex={-1}>
      <div>{message}</div>
      {error && <p className="form-error" role="alert">{t(error)}</p>}
    </div>
    <footer className="dialog-actions"><div className="confirmation-buttons">
      <button className="button" disabled={deleting} onClick={close}>{t('取消')}</button>
      <button className="button warning" disabled={deleting} onClick={async () => {
        setError('');
        setDeleting(true);
        try { await confirm(); } catch (error) { setError(errorText(error)); } finally { setDeleting(false); }
      }}>{t('删除')}</button>
    </div></footer>
  </Modal>;
}

export function CommandForm({ draft, owner, save, close }: { draft: QuickCommand; owner: string; save(value: QuickCommand): Promise<void>; close(): void }) {
  const t = useTranslation();
  const [value, set] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={draft.alias ? t("编辑快捷命令") : t("添加快捷命令")} close={close}>
    <form onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      try { await save(value); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
    }}>
      <div className="form-body">
        <div className="field"><span>{t("所属会话")}</span><strong>{owner}</strong></div>
        <label>{t("显示别名")}<input data-autofocus required maxLength={80} value={value.alias} onChange={e => set({ ...value, alias: e.target.value })} /></label>
        <label>{t("分组")}<input maxLength={80} value={value.group} onChange={e => set({ ...value, group: e.target.value })} /></label>
        <label>{t("命令")}<input className="mono" required maxLength={8192} value={value.command} onChange={e => set({ ...value, command: e.target.value })} /></label>
        {error && <p className="form-error" role="alert">{t(error)}</p>}
      </div>
      <footer className="dialog-actions"><button type="button" className="button subtle" onClick={close}>{t("取消")}</button>
        <button className="button primary" disabled={busy}>{t("保存")}</button></footer>
    </form>
  </Modal>;
}

export function SecretForm({ profile, close, connect }: { profile: Profile; close(): void; connect(secret: string): void }) {
  const t = useTranslation();
  const [secret, set] = useState('');
  return <Modal title={t("SSH 认证")} icon={<KeyRound />} close={close}>
    <form onSubmit={event => { event.preventDefault(); connect(secret); }}>
      <div className="form-body">
        <div className="mono">{profile.user}@{profile.host}:{profile.port}</div>
        <label>{profile.auth === 'key' ? t("私钥口令") : t("密码")}
          <input data-autofocus type="password" autoComplete="off" maxLength={4096} value={secret} onChange={e => set(e.target.value)} />
        </label>
      </div>
      <footer className="dialog-actions"><button type="button" className="button subtle" onClick={close}>{t("取消")}</button>
        <button className="button primary">{t("连接")}</button></footer>
    </form>
  </Modal>;
}

const protocols: Protocol[] = ['ssh', 'sftp', 'vnc'];
export const protocolIcons = { ssh: Terminal, sftp: FolderOpen, vnc: Monitor };
const protocolLabels = { ssh: '远程终端', sftp: '文件传输', vnc: '远程桌面' };
type ConnectionAction = 'save' | 'connect' | 'both';
function newProfile(protocol: Protocol): ProfileDraft {
  return { id: crypto.randomUUID(), protocol, name: '', groups: [], host: '', port: protocol === 'vnc' ? 5900 : 22,
    user: '', auth: 'password', keyPath: '', keepAlive: true, logEnabled: false, secret: '', remember: false };
}

function ConnectionPicker({ options, selected, choose, back }:
  { options: { value: string; label: string; detail?: string; protocol?: Protocol }[];
    selected: string; choose(value: string): void; back(): void }) {
  const t = useTranslation();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const filter = query.trim().toLocaleLowerCase();
  const results = options.filter(option => [option.label, option.detail ?? ''].some(text => text.toLocaleLowerCase().includes(filter)));
  const searchLabel = t('搜索会话');
  useLayoutEffect(() => { search.current?.focus(); }, []);
  return <section className="connect-picker">
    <label className="search-box"><Search size={16} /><input ref={search} value={query} aria-label={searchLabel}
      placeholder={searchLabel} onChange={event => setQuery(event.target.value)} /></label>
    <ul className="connect-picker-results">
      {results.map(option => {
        const Icon = option.protocol ? protocolIcons[option.protocol] : List;
        return <li key={option.value}>
          <button type="button" aria-pressed={selected === option.value} onClick={() => choose(option.value)}>
            <Icon size={16} aria-hidden="true" />
            <span><strong dir="auto">{option.label}</strong>{option.detail && <small dir="auto">{option.detail}</small>}</span>
            {selected === option.value && <Check className="connect-picker-check" size={16} />}
          </button>
        </li>;
      })}
      {!results.length && <li className="connect-picker-empty" role="status">{t('没有匹配的会话')}</li>}
    </ul>
    <footer className="dialog-actions">
      <button type="button" className="button" onClick={back}>{t('取消')}</button>
    </footer>
  </section>;
}

export function ConnectionForm({ profile, profiles, groups, group = '', selected, locked = false, close, onSave, onConnect }:
  { profile?: Profile; profiles: Profile[]; groups: string[]; group?: string; selected?: string; locked?: boolean; close(): void;
    onSave(value: ProfileDraft, action: ConnectionAction): Promise<void>; onConnect(profile: Profile, protocol: Protocol, secret?: string): void }) {
  const t = useTranslation();
  const [protocol, setProtocol] = useState(profile?.protocol ?? profiles.find(item => item.id === selected)?.protocol ?? 'ssh');
  const [saved, setSaved] = useState(selected ?? '');
  const [savedSecret, setSavedSecret] = useState('');
  const [directories, setDirectories] = useState(profile?.groups ?? (group ? [group] : []));
  const [name, setName] = useState(profile?.name ?? '');
  const [drafts, setDrafts] = useState(() => {
    const fromProfile = profile && { ...profile, secret: '', remember: profile.hasSecret };
    return {
      ssh: fromProfile && fromProfile.protocol !== 'vnc' ? fromProfile : newProfile('ssh'),
      vnc: fromProfile?.protocol === 'vnc' ? fromProfile : newProfile('vnc'),
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [picker, setPicker] = useState(false);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const vnc = protocol === 'vnc';
  const family = vnc ? 'vnc' : 'ssh';
  const choices = profile ? [] : profiles.filter(item => (item.protocol === 'vnc') === vnc);
  const existing = choices.find(item => item.id === saved);
  const draft = drafts[family];
  const connection = existing ?? draft;
  const key = connection.auth === 'key';
  const readOnly = locked || Boolean(existing);

  useLayoutEffect(() => {
    if (!picker && pickerTrigger.current) {
      pickerTrigger.current.focus();
      pickerTrigger.current = null;
    }
  }, [picker]);

  function openPicker(trigger: HTMLButtonElement) {
    pickerTrigger.current = trigger;
    setPicker(true);
  }

  function change<K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) {
    setDrafts(current => ({ ...current, [family]: { ...current[family], [field]: value } }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const host = connection.host.trim().replace(/^\[|\]$/g, '');
    if (!/^[a-z0-9._:%-]+$/i.test(host)) {
      setError(t('请填写有效的主机、端口、用户名和认证信息'));
      return;
    }
    if (existing) {
      onConnect(existing, protocol, savedSecret || undefined);
      return;
    }
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const action = (button?.value || 'save') as ConnectionAction;
    setError('');
    setSaving(true);
    try {
      await onSave({ ...draft, protocol, host, user: draft.user.trim(), name: name.trim() || host, groups: directories }, action);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  function selectProtocol(next: Protocol) {
    if (next === protocol) return;
    setSavedSecret('');
    setError('');
    setProtocol(next);
  }

  const title = picker ? t('已保存的会话')
    : locked ? t('保存 SSH 会话') : profile ? t('编辑会话') : t('新建连接');
  const requiredMark = <span className="required-mark" aria-hidden="true">*</span>;
  const passwordField = <label>{key ? t('私钥口令') : t('密码')}
    <input type="password" autoComplete="off" maxLength={4096} value={existing ? savedSecret : draft.secret}
      placeholder={(existing ?? profile)?.hasSecret ? t('留空使用已保存的凭据') : t('可在连接时填写')}
      onChange={event => existing ? setSavedSecret(event.target.value) : change('secret', event.target.value)} />
  </label>;
  return <Modal title={title} close={close} cancel={picker ? () => setPicker(false) : undefined}
    className={profile || picker ? 'connect-dialog without-protocols' : 'connect-dialog'}>
    {!profile && <div hidden={Boolean(picker)} className="connect-protocols" role="tablist" aria-label={t('连接协议')}>
      {protocols.map((value, index) => {
        const Icon = protocolIcons[value];
        return <button key={value} type="button" role="tab" id={`connect-${value}`} aria-label={value.toUpperCase()}
          aria-selected={protocol === value} aria-controls="connection-form" tabIndex={protocol === value ? 0 : -1}
          onClick={() => selectProtocol(value)} onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const next = protocols[(index + (event.key === 'ArrowLeft' ? 2 : 1)) % protocols.length];
            selectProtocol(next);
            document.getElementById(`connect-${next}`)?.focus();
          }}><Icon size={17} /><span><strong>{value.toUpperCase()}</strong><small>{t(protocolLabels[value])}</small></span></button>;
      })}
    </div>}
    <form id="connection-form" hidden={Boolean(picker)} role={profile ? undefined : 'tabpanel'}
      aria-labelledby={profile ? undefined : `connect-${protocol}`} onSubmit={submit}>
      <div className="form-body connect-fields">
        <div className="connect-details">
          {!existing &&
            <label>{t('会话名称')}<input data-autofocus={profile ? true : undefined} value={name} maxLength={100}
              placeholder={t('显示名称')} onChange={event => setName(event.target.value)} /></label>}
          {choices.length > 0 && <div className="field">
            <span id="connection-saved-label">{t('已保存的会话')}</span>
            <button type="button" className="connect-picker-trigger" aria-labelledby="connection-saved-label connection-saved-value"
              onClick={event => openPicker(event.currentTarget)}>
              <List size={14} /><span id="connection-saved-value" dir="auto">{existing?.name ?? t('手动输入')}</span><ChevronRight size={14} />
            </button>
          </div>}
        </div>
        {!existing && <GroupTags groups={groups} selected={directories} change={setDirectories} />}
        <div className="host-grid">
          <label><span>{t('主机')}{!readOnly && requiredMark}</span><input data-autofocus={profile ? undefined : true} required autoComplete="off" className="mono" maxLength={253}
            readOnly={readOnly} value={connection.host} placeholder="example.com" onChange={event => change('host', event.target.value)}
            onPaste={event => {
              if (vnc || readOnly) return;
              const address = /^(?:(?:ssh|sftp):\/\/)?([^@\s]+)@(\[[^\]]+\]|[a-z\d._-]+)(?::(\d+))?$/i.exec(event.clipboardData.getData('text').trim());
              if (!address) return;
              event.preventDefault();
              setDrafts(current => ({ ...current, ssh: { ...current.ssh, user: address[1], host: address[2], port: Number(address[3] || 22) } }));
            }} /></label>
          <label><span>{t('端口')}{!readOnly && requiredMark}</span><input required type="number" min={1} max={65535} readOnly={readOnly}
            value={connection.port || ''} onChange={event => change('port', Number(event.target.value))} /></label>
        </div>
        <div className="connect-details">
          <label><span>{t('用户名')}{!vnc && !readOnly && requiredMark}</span><input required={!vnc} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={100} readOnly={readOnly}
            value={connection.user} onChange={event => change('user', event.target.value)} /></label>
          {vnc || existing ? passwordField : <div className="field">
            <span>{t('认证方式')}</span>
            <div className="segmented">
              {(['password', 'key'] as const).map(auth => <button key={auth} type="button" disabled={locked} aria-pressed={draft.auth === auth}
                onClick={() => {
                  if (auth === draft.auth) return;
                  setDrafts(current => ({ ...current, ssh: { ...current.ssh, auth, secret: '',
                    remember: auth === profile?.auth && Boolean(profile.hasSecret) } }));
                }}>{t(auth === 'password' ? '密码' : '私钥')}</button>)}
            </div>
          </div>}
        </div>
        {!vnc && (!existing || key) && <div className="connect-details">
          {key && <div className="field">
            <label htmlFor="connection-key-path"><span>{t('私钥文件')}{!readOnly && requiredMark}</span></label>
            <div className="field-action">
              <input id="connection-key-path" value={connection.keyPath} readOnly={readOnly} required onChange={event => change('keyPath', event.target.value)} />
              {!readOnly && <button type="button" className="button" onClick={() => {
                void api.chooseKey().then(path => { if (path) change('keyPath', path); }).catch(error => setError(errorText(error)));
              }}>{t('选择文件')}</button>}
            </div>
          </div>}
          {!existing && passwordField}
        </div>}
        {!existing && <div className="field-inline">
          <label><input type="checkbox" checked={draft.remember} onChange={event => change('remember', event.target.checked)} />{key ? t('记住口令') : t('记住密码')}</label>
          {!vnc && <label><input type="checkbox" checked={draft.keepAlive} onChange={event => change('keepAlive', event.target.checked)} />{t('保持连接')}</label>}
          {protocol === 'ssh' && <label title={t('日志以纯文本保存，可能包含终端中输入的敏感信息。')}>
            <input type="checkbox" checked={draft.logEnabled} onChange={event => change('logEnabled', event.target.checked)} />{t('记录会话日志')}
          </label>}
        </div>}
        {vnc && <small className="muted">{t('按服务器的认证方式填写。传统 VNC 仅使用密码。请在受信任的网络使用 VNC。')}</small>}
        {error && <p className="form-error" role="alert">{t(error)}</p>}
      </div>
      <footer className="dialog-actions">
        <button type="button" className="button subtle" onClick={close}>{t('取消')}</button>
        {existing
          ? <button className="button primary">{t('连接')}</button>
          : <>
            {!profile && <button className="button" value="connect" disabled={saving}>{t('仅连接')}</button>}
            <button className={locked ? 'button primary' : 'button'} value="save" disabled={saving}>{t('保存')}</button>
            {!locked && <button className="button primary" value="both" disabled={saving}>{t('保存并连接')}</button>}
          </>}
      </footer>
    </form>
    {picker && <ConnectionPicker
      options={[{ value: '', label: t('手动输入') }, ...choices.map(item => ({
          value: item.id, label: item.name, protocol: item.protocol, detail: item.user ? `${item.user}@${item.host}` : item.host,
        }))]}
      selected={existing?.id ?? ''}
      choose={value => {
        if (value !== saved) { setSaved(value); setSavedSecret(''); }
        setPicker(false);
      }}
      back={() => setPicker(false)} />}
  </Modal>;
}

export function TrustForm({ challenge, decide, showTrusted }:
  { challenge: Extract<AppEvent, {type: 'trust'}>; decide(value: TrustDecision): void; showTrusted(): void }) {
  const t = useTranslation();
  const { candidate, previous } = challenge;
  return <Modal title={previous ? t("主机指纹已变更") : t("信任此主机？")} icon={previous ? <AlertTriangle className="amber" /> : <KeyRound />}
    close={() => decide('reject')}>
    <div className="form-body">
      <div className="mono">{candidate.host}:{candidate.port} · {candidate.algorithm}</div>
      {previous && <label>{t("已保存")}<code className="command-preview">{previous.fingerprint}</code></label>}
      <label>{previous ? t("服务器返回") : t("主机指纹")}<code className="command-preview">{candidate.fingerprint}</code></label>
      <button className="button subtle compact" onClick={() => void api.copy(candidate.fingerprint).catch(console.error)}>{t("复制指纹")}</button>
    </div>
    <footer className="dialog-actions">
      <button data-autofocus className="button subtle" onClick={() => decide('reject')}>{previous ? t("关闭") : t("取消")}</button>
      {previous
        ? <button className="button" onClick={showTrusted}>{t("查看信任记录")}</button>
        : <><button className="button" onClick={() => decide('once')}>{t("仅此一次")}</button>
          <button className="button primary" onClick={() => decide('save')}>{t("信任并连接")}</button></>}
    </footer>
  </Modal>;
}

export function ContextMenu({ x, y, items, close }:
  { x: number; y: number; items: { label: string; run(): void; danger?: boolean }[]; close(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.style.left = `${Math.max(4, Math.min(x, innerWidth - node.offsetWidth - 4))}px`;
    node.style.top = `${Math.max(4, Math.min(y, innerHeight - node.offsetHeight - 4))}px`;
    node.querySelector('button')?.focus();
  }, [x, y, items.length]);
  useEffect(() => {
    function dismiss(event: PointerEvent) { if (!ref.current?.contains(event.target as Node)) close(); }
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') close();
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const buttons = Array.from(ref.current?.querySelectorAll('button') ?? []);
        const current = buttons.findIndex(button => button === document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        buttons[(current + step + buttons.length) % buttons.length]?.focus();
      }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', key);
    };
  }, []);
  return <div ref={ref} className="context-menu" role="menu">
    {items.map(item => <button key={item.label} role="menuitem" className={item.danger ? 'danger-text' : undefined}
      onClick={item.run}>{item.label}</button>)}
  </div>;
}
