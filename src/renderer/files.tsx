import { useTranslation } from './i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpToLine, ChevronUp, File, Folder, RefreshCw, X } from 'lucide-react';
import { api, errorText } from './api';
import type { AppEvent, RemoteDirectory } from '../shared/model';

type Transfer = Extract<AppEvent, {type: 'transfer'}>;

export function FilePanel({ id, close }: { id: string; close?(): void }) {
  const t = useTranslation();
  const [directory, setDirectory] = useState<RemoteDirectory>();
  const [path, setPath] = useState('.');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [transfer, setTransfer] = useState<Transfer>();
  const [busy, setBusy] = useState(false);
  const version = useRef(0);

  const list = useCallback(async (target: string) => {
    const token = ++version.current;
    setLoading(true);
    setError('');
    try {
      const value = await api.sftpList(id, target);
      if (token !== version.current) return;
      setDirectory(value);
      setPath(value.path);
      setSelected('');
    } catch (e) {
      if (token === version.current) setError(errorText(e));
    } finally {
      if (token === version.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const unsubscribe = api.subscribe(event => {
      if (event.type === 'transfer' && event.id === id) setTransfer(event);
    });
    void list('.');
    return () => { version.current++; unsubscribe(); api.sftpClose(id); };
  }, [id, list]);

  const child = (name: string) => (directory?.path.replace(/\/$/, '') ?? '') + '/' + name;
  const start = async (direction: 'upload' | 'download', target: string) => {
    setError('');
    setTransfer(undefined);
    setBusy(true);
    try {
      await api.sftpTransfer(id, direction, target);
      if (direction === 'upload') await list(target);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const percent = transfer && (transfer.status === 'done' ? 100 : transfer.total ? Math.min(100, Math.round(transfer.sent / transfer.total * 100)) : 0);

  return <aside className="files">
    {close && <header><strong>{t("远程文件")}{' '}<small>SFTP</small></strong><button className="icon-button" aria-label={t("关闭远程文件")} onClick={close}><X /></button></header>}
    <form className="remote-path" onSubmit={event => { event.preventDefault(); void list(path); }}>
      <button className="icon-button" type="button" aria-label={t("上一级目录")} title={t("上一级目录")} onClick={() => void list(child('..'))}><ChevronUp /></button>
      <input aria-label={t("远程路径")} className="mono" value={path} onChange={event => setPath(event.target.value)} />
      <button className="icon-button" aria-label={t("刷新目录")} title={t("刷新目录")}><RefreshCw /></button>
    </form>
    <div className="file-actions">
      <button className="button" disabled={busy || !directory} onClick={() => void start('upload', directory!.path)}><ArrowUpToLine size={14} />{t("上传")}</button>
      <button className="button" disabled={busy || !directory?.items.some(item => item.name === selected && !item.directory)}
        onClick={() => void start('download', child(selected))}><ArrowDownToLine size={14} />{t("下载")}</button>
    </div>
    {error && <p className="file-feedback form-error" role="alert">{t(error)}</p>}
    {loading && <p className="file-feedback">{t("正在读取目录…")}</p>}
    <div className="file-list">
      {directory?.items.map(item => <button key={item.name} className={item.name === selected ? 'selected' : ''}
        onClick={() => setSelected(item.name)} onDoubleClick={() => item.directory && void list(child(item.name))}
        onKeyDown={event => { if (event.key === 'Enter' && item.directory) void list(child(item.name)); }}>
        {item.directory ? <Folder size={16} /> : <File size={16} />}<span>{item.name}</span>
        <small>{!item.directory && (item.size < 1024 ? `${item.size} B` : `${(item.size / 1024).toFixed(1)} KB`)}</small>
      </button>)}
      {!loading && directory?.items.length === 0 && <p className="file-feedback">{t("此目录为空")}</p>}
    </div>
    {transfer && <footer className="transfer">
      <div><strong>{transfer.name}</strong><small>{{
        running: `${percent}%`, done: t("已完成"), cancelled: t("已取消"), error: t("传输失败"),
      }[transfer.status]}</small>
      {transfer.status === 'running' && <button className="icon-button" aria-label={t("取消传输")} onClick={() => api.sftpCancel(id)}><X /></button>}</div>
      <progress max={100} value={percent} /><small>{transfer.message && t(transfer.message)}</small>
    </footer>}
  </aside>;
}
