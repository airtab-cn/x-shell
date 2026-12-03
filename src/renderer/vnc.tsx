import { useTranslation } from './i18n';
import { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { api, errorText } from './api';
import { RemotePane } from './remote-pane';
import type { RemotePaneProps } from './remote-pane';
import type { VncConnection } from '../shared/model';

class VncChannel {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  protocol = '';
  binaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | undefined = undefined;
  onmessage: ((event: MessageEvent<ArrayBufferLike>) => void) | undefined = undefined;
  onclose: ((event: CloseEvent) => void) | undefined = undefined;
  onerror: ((event: Event) => void) | undefined = undefined;
  private incoming: Uint8Array[] = [];
  private writes = Promise.resolve();
  private pending = 0;
  private unsubscribe?: () => void;

  constructor(private id: string, private report: (message: string) => void) {}

  start({ host, port }: VncConnection) {
    this.unsubscribe = api.subscribe(event => {
      if (event.id !== this.id || event.type !== 'state') return;
      if (event.state === 'ready' && this.readyState === 'connecting') {
        this.readyState = 'open';
        this.onopen?.(new Event('open'));
        for (const data of this.incoming.splice(0)) this.receive(data);
      } else if (event.state === 'error') {
        this.fail(event.message ?? 'VNC 连接失败');
      } else if (event.state === 'closed') {
        this.close();
      }
    });
    void api.open(this.id, { kind: 'vnc', host, port }, 80, 24, data => this.receive(data))
      .catch(error => this.fail(errorText(error)));
  }

  private receive(data: Uint8Array) {
    if (this.readyState === 'connecting') {
      this.incoming.push(data);
      return;
    }
    if (this.readyState !== 'open') return;
    try {
      this.onmessage?.(new MessageEvent('message', { data: data.buffer }));
    } catch (error) {
      this.fail(errorText(error));
    } finally {
      api.ack(this.id, data.byteLength);
    }
  }

  send(data: Uint8Array) {
    if (this.readyState !== 'open') return;
    if (this.pending >= 64) {
      this.fail('VNC 输入积压，连接已关闭');
      return;
    }
    const bytes = data.slice();
    this.pending++;
    this.writes = this.writes.then(async () => {
      if (this.readyState === 'open') await api.vncWrite(this.id, bytes);
    }).catch(error => this.fail(errorText(error))).finally(() => { this.pending--; });
  }

  fail(message: string) {
    if (this.readyState === 'closed') return;
    this.report(message);
    this.close();
  }

  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.incoming = [];
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    void api.close(this.id).catch(() => {});
    queueMicrotask(() => this.onclose?.(new CloseEvent('close', { code: 1000 })));
  }
}

export function VncPane(props: RemotePaneProps) {
  const t = useTranslation();
  const { pane, onState } = props;
  const surface = useRef<HTMLDivElement>(null);
  const [approval, setApproval] = useState<{ fingerprint: string; accept(): void; reject(): void }>();
  const latest = useRef(onState);
  latest.current = onState;

  useEffect(() => {
    if (!surface.current || pane.connection.kind !== 'vnc') return;
    const connection = pane.connection;
    setApproval(undefined);
    let mounted = true;
    let failed = false;
    const channel = new VncChannel(pane.run, message => {
      failed = true;
      if (mounted) latest.current('error', message);
    });
    const target = surface.current;
    let viewer: RFB;
    try {
      // noVNC accepts binary channels with the WebSocket interface.
      viewer = new RFB(target, channel as unknown as WebSocket, {
        shared: true,
        credentials: { username: connection.user, password: connection.password },
      });
    } catch (error) {
      target.replaceChildren();
      latest.current('error', errorText(error));
      return;
    }
    viewer.scaleViewport = true;
    viewer.background = 'var(--well)';
    const handshakeTimeout = () => setTimeout(() => channel.fail(t("等待 VNC 桌面响应超时")), 25_000);
    let timeout = handshakeTimeout();
    viewer.addEventListener('connect', () => {
      clearTimeout(timeout);
      if (!mounted) return;
      latest.current('ready');
      if (target.getClientRects().length) viewer.focus();
    });
    viewer.addEventListener('disconnect', event => {
      clearTimeout(timeout);
      channel.close();
      if (!mounted) return;
      setApproval(undefined);
      if (failed) return;
      const clean = (event as CustomEvent<{ clean?: boolean }>).detail?.clean;
      latest.current(clean ? 'closed' : 'error', clean ? t("VNC 连接已关闭") : t("VNC 连接中断"));
    });
    viewer.addEventListener('credentialsrequired', () => channel.fail(t("服务器需要 VNC 登录凭据，请在新建连接中填写")));
    viewer.addEventListener('securityfailure', event => {
      const reason = (event as CustomEvent<{ reason?: string }>).detail?.reason;
      channel.fail(reason || t("VNC 认证失败，请核对登录信息"));
    });
    viewer.addEventListener('serververification', async event => {
      const detail = (event as CustomEvent<{ type: string; publickey?: Uint8Array }>).detail;
      if (detail.type !== 'RSA' || !detail.publickey) {
        channel.fail(t("无法验证此 VNC 服务器公钥"));
        return;
      }
      clearTimeout(timeout);
      timeout = setTimeout(() => channel.fail(t("VNC 主机验证超时")), 60_000);
      try {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(detail.publickey)));
        if (!mounted || channel.readyState !== 'open') return;
        const fingerprint = 'SHA256:' + btoa(String.fromCharCode(...digest)).replace(/=+$/, '');
        setApproval({
          fingerprint,
          accept() {
            setApproval(undefined);
            clearTimeout(timeout);
            timeout = handshakeTimeout();
            viewer.approveServer();
          },
          reject() { channel.fail(t("未确认 VNC 服务器公钥")); },
        });
      } catch {
        channel.fail(t("无法计算 VNC 主机指纹"));
      }
    });
    channel.start(connection);

    return () => {
      mounted = false;
      clearTimeout(timeout);
      viewer.disconnect();
      channel.close();
      target.replaceChildren();
    };
  }, [pane.run, pane.connection]);

  return <RemotePane {...props}>
    <div className="vnc-screen" ref={surface} />
    {approval && <aside className="vnc-trust">
      <strong>{t("核对 VNC 服务器指纹")}</strong>
      <code className="command-preview">{approval.fingerprint}</code>
      <div className="field-inline">
        <button className="button" onClick={approval.reject}>{t("取消连接")}</button>
        <button className="button primary" onClick={approval.accept}>{t("确认并连接")}</button>
      </div>
    </aside>}
  </RemotePane>;
}
