import { useTranslation } from './i18n';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { RotateCw, X } from 'lucide-react';
import { api, errorText } from './api';
import { FilePanel } from './files';
import { paneName } from './panes';
import type { Pane } from './panes';
import type { SessionState } from '../shared/model';

export type RemotePaneProps = {
  pane: Pane;
  onState(state: SessionState, message?: string): void;
  onReconnect(): void;
  onClose(): void;
};

export function RemotePane({ pane, onReconnect, onClose, children }:
  Omit<RemotePaneProps, 'onState'> & { children?: ReactNode }) {
  const t = useTranslation();
  const status = { connecting: t("连接中"), reconnecting: t("正在重连"), closed: t("已断开"), error: t("连接失败") };
  const ended = pane.state === 'closed' || pane.state === 'error';

  return <article className="pane connection-pane">
    <header className="pane-head">
      <div className="pane-identity"><strong>{paneName(pane, t)}</strong></div>
      {pane.state !== 'ready' && <span className={`status ${pane.state}`}><i />{status[pane.state]}</span>}
      <div className="pane-tools"><button className="icon-button" aria-label={t("关闭窗格")} onClick={onClose}><X /></button></div>
    </header>
    <div className="connection-content">
      {children}
      {ended && <aside className="reconnect">
        <strong>{t(pane.message ?? "连接已断开")}</strong>
        <button className="button" onClick={onReconnect}><RotateCw size={14} />{t("重新连接")}</button>
      </aside>}
    </div>
  </article>;
}

export function SftpPane(props: RemotePaneProps) {
  const { pane, onState } = props;
  const latest = useRef(onState);
  latest.current = onState;

  useEffect(() => {
    let active = true;
    void api.open(pane.run, pane.connection, 80, 24).catch(error => {
      if (active) latest.current('error', errorText(error));
    });
    return () => {
      active = false;
      void api.close(pane.run).catch(() => {});
    };
  }, [pane.run, pane.connection]);

  return <RemotePane {...props}>
    {pane.state === 'ready' && <FilePanel id={pane.run} />}
  </RemotePane>;
}
