import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { Braces, Copy, X } from 'lucide-react';
import { api } from './api';
import { useTranslation } from './i18n';
import { formatJson, jsonTokens } from './json-format';
import type { JsonDocument } from './json-format';

function highlight(value: string) {
  if (value.length > 32 * 1024) return value;
  const parts = [];
  let offset = 0;
  for (const { 0: token, index } of value.matchAll(jsonTokens())) {
    const end = index + token.length;
    const kind = token[0] === '"' ? (/^\s*:/.test(value.slice(end)) ? 'key' : 'string')
      : /^[\d-]/.test(token) ? 'number' : /^(true|false|null)$/.test(token) ? 'literal' : undefined;
    if (!kind) continue;
    parts.push(value.slice(offset, index), <span className={`json-${kind}`} key={index}>{token}</span>);
    offset = end;
  }
  parts.push(value.slice(offset));
  return parts;
}

function renderJson(value: string, additions: NonNullable<JsonDocument['additions']>) {
  if (!additions.length) return highlight(value);
  const result: ReactNode[] = [highlight(value.slice(0, additions[0].start))];
  let offset = additions[0].start;
  for (const { start, end } of additions) {
    result.push(value.slice(offset, start), <mark className="json-added" key={start}>{value.slice(start, end)}</mark>);
    offset = end;
  }
  result.push(value.slice(offset));
  return result;
}

export function JsonPanel({ source, ratio, resize, close }:
  { source: string; ratio: number; resize(value: number): void; close(): void }) {
  const t = useTranslation();
  const [content, setContent] = useState<JsonDocument>();
  const [original, showOriginal] = useState(false);
  const [feedback, setFeedback] = useState('');
  const drag = useRef<{ pointer: number; x: number; start: number; total: number; min: number; width: number; workarea: HTMLElement }>(undefined);

  useEffect(() => {
    let active = true;
    void api.paste().then(value => {
      if (active) setContent(formatJson(value));
    }).catch(() => {
      if (active) setContent({ original: '', error: '无法读取剪贴板。' });
    });
    return () => {
      active = false;
      const workarea = drag.current?.workarea;
      if (workarea) {
        delete workarea.dataset.jsonResizing;
        workarea.style.removeProperty('--json-drag-width');
      }
    };
  }, []);

  function geometry(handle: HTMLDivElement) {
    const terminal = handle.previousElementSibling!.getBoundingClientRect().width;
    const panel = handle.nextElementSibling!.getBoundingClientRect().width;
    const total = terminal + panel;
    const min = Number.parseFloat(getComputedStyle(handle.parentElement!).getPropertyValue('--json-min-width'));
    return { panel, total, min: Math.min(min, total / 2) };
  }

  function clamp(width: number, total: number, min: number) {
    return Math.max(min, Math.min(total - min, width));
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const held = drag.current;
    if (!held || event.pointerId !== held.pointer) return;
    drag.current = undefined;
    const { workarea } = held;
    delete workarea.dataset.jsonResizing;
    if (!cancelled && held.width !== held.start) resize(held.width / held.total * 100);
    workarea.style.removeProperty('--json-drag-width');
  }

  async function copy() {
    if (content?.formatted === undefined) return;
    try {
      await api.copy(content.formatted);
      setFeedback('已复制格式化 JSON');
    } catch { setFeedback('无法复制 JSON。'); }
  }

  const formatted = content?.formatted;
  const value = original || formatted === undefined ? content?.original : formatted;
  const additions = content?.additions;
  const addedCount = additions?.reduce((sum, { start, end }) => sum + end - start, 0) ?? 0;
  const code = useMemo(() => value !== undefined && formatted !== undefined
    ? renderJson(value, !original ? additions ?? [] : []) : value, [value, formatted, original, additions]);
  return <>
    <div className="divider json-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-controls="json-inspector"
      aria-label={t('调整 JSON 面板宽度')} aria-valuenow={Math.round(ratio)}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        const handle = event.currentTarget;
        const { panel, total, min } = geometry(handle);
        if (total <= 0) return;
        const workarea = handle.parentElement!;
        drag.current = { pointer: event.pointerId, x: event.clientX, start: panel, width: panel, total, min, workarea };
        handle.setPointerCapture(event.pointerId);
        workarea.dataset.jsonResizing = '';
      }}
      onPointerMove={event => {
        const held = drag.current;
        if (!held || event.pointerId !== held.pointer) return;
        held.width = clamp(held.start + held.x - event.clientX, held.total, held.min);
        held.workarea.style.setProperty('--json-drag-width', `${held.width}px`);
      }}
      onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => finish(event, true)}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); close(); return; }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const { panel, total, min } = geometry(event.currentTarget);
        if (total <= 0) return;
        event.preventDefault();
        resize(clamp(panel + (event.key === 'ArrowLeft' ? 24 : -24), total, min) / total * 100);
      }} />
    <aside className="json-inspector" id="json-inspector" aria-label={t('JSON 格式化')}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}>
      <header className="json-head">
        <Braces size={16} aria-hidden="true" />
        <div><strong>{t('JSON 格式化')}</strong><small title={source}>{source}</small></div>
        <button className="icon-button" title={t('关闭 JSON 面板')} aria-label={t('关闭 JSON 面板')} onClick={close}><X size={14} /></button>
      </header>
      {formatted !== undefined && <div className="json-actions">
        <div className="segmented" aria-label={t('JSON 显示方式')}>
          <button type="button" aria-pressed={!original} onClick={() => showOriginal(false)}>{t('格式化')}</button>
          <button type="button" aria-pressed={original} onClick={() => showOriginal(true)}>{t('原始')}</button>
        </div>
        <button className="button compact" onClick={() => void copy()}><Copy size={13} />{t('复制 JSON')}</button>
      </div>}
      {value && <pre className="json-code" tabIndex={0}><code>{code}</code></pre>}
      <footer className={`json-status${addedCount && !feedback ? ' repaired' : ''}`} role="status">
        {feedback || !addedCount ? t(feedback || content?.error || (content ? '有效 JSON' : '正在读取剪贴板…'))
          : t('已补全 {0} 个字符，请核对。', addedCount)}
      </footer>
    </aside>
  </>;
}
