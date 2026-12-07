import { useEffect, useRef, useState } from 'react';
import type { Update } from '@tauri-apps/plugin-updater';

export function useUpdater(loaded: boolean) {
  const [update, setUpdate] = useState<Update>();
  const [status, setStatus] = useState<'idle' | 'checking' | 'current' | 'downloading' | 'installing' | 'installed'>('idle');
  const [error, setError] = useState('');
  const [percent, setPercent] = useState<number>();
  const busy = useRef(false);

  async function check(report: boolean) {
    if (busy.current || status === 'installed') return;
    busy.current = true;
    setError('');
    setStatus('checking');
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const result = await check({ timeout: 10_000, headers: { 'Cache-Control': 'no-cache' } });
      setUpdate(result ?? undefined);
      setStatus(result || !report ? 'idle' : 'current');
    } catch {
      setStatus('idle');
      if (report) setError('检查更新失败，请稍后重试。');
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => {
    if (loaded) void check(false);
  }, [loaded]);

  useEffect(() => () => {
    if (update) void update.close().catch(console.error);
  }, [update]);

  async function install() {
    if (!update || busy.current) return;
    busy.current = true;
    setError('');
    setPercent(undefined);
    let installed = status === 'installed';
    try {
      if (!installed) {
        setStatus('downloading');
        let total = 0;
        let downloaded = 0;
        await update.downloadAndInstall(event => {
          if (event.event === 'Started') total = event.data.contentLength ?? 0;
          if (event.event === 'Progress' && total) {
            downloaded += event.data.chunkLength;
            setPercent(Math.min(100, Math.floor(downloaded / total * 100)));
          }
          if (event.event === 'Finished') setStatus('installing');
        });
        installed = true;
      }
      setStatus('installed');
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch {
      setStatus(installed ? 'installed' : 'idle');
      setError(installed ? '重启失败，请重新打开应用。' : '安装更新失败，请重试。');
    } finally {
      busy.current = false;
    }
  }

  return { version: update?.version, status, error, percent, check, install };
}
