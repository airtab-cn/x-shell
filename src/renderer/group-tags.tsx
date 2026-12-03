import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, Folder, FolderPlus, X } from 'lucide-react';
import { useTranslation } from './i18n';

export function GroupTags({ groups, selected, change }:
  { groups: string[]; selected: string[]; change(groups: string[]): void }) {
  const t = useTranslation();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number>();
  const [error, setError] = useState('');
  const root = t('根目录');
  const name = query.trim();
  const filter = name.toLocaleLowerCase();
  const options = [{ value: '', label: root, create: false },
    ...[...new Set([...groups, ...selected])].map(value => ({ value, label: value, create: false }))]
    .filter(({ label }) => label.toLocaleLowerCase().includes(filter));
  const exact = options.find(option => option.value === name)
    ?? options.find(option => option.label.toLocaleLowerCase() === filter);
  if (name && !exact) options.push({ value: name, label: name, create: true });

  useLayoutEffect(() => {
    const strip = tags.current;
    if (strip) strip.scrollLeft = getComputedStyle(strip).direction === 'rtl' ? -strip.scrollWidth : strip.scrollWidth;
  }, [selected]);
  useLayoutEffect(() => {
    if (active !== undefined) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function pick(value: string) {
    if (value && (Array.from(value).length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(value))) {
      setError(t('请输入有效的分组名称'));
      return;
    }
    if (!value) change([]);
    else if (!selected.includes(value)) change([...selected, value]);
    setQuery('');
    setError('');
    setActive(undefined);
    setOpen(true);
    input.current?.focus();
  }

  function remove(value: string) {
    change(selected.filter(item => item !== value));
    input.current?.focus();
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const option = active === undefined ? name ? exact ?? options.at(-1) : undefined : options[active];
      if (option) pick(option.value);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(current => current === undefined ? (step > 0 ? 0 : options.length - 1)
        : Math.min(options.length - 1, Math.max(0, current + step)));
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActive(undefined);
    } else if (event.key === 'Backspace' && !query && selected.length) {
      remove(selected[selected.length - 1]);
    }
  }

  return <div className="field group-tags" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setOpen(false);
      setActive(undefined);
    }
  }}>
    <label htmlFor={id}>{t('分组')}</label>
    <div className="group-tags-control">
      <div className="group-tags-list" ref={tags}>
        {selected.length ? selected.map(value => <span key={value} className="group-tag">
          <span title={value} dir="auto">{value}</span>
          <button type="button" aria-label={`${t('移除')} ${value}`} onClick={() => remove(value)}><X size={12} /></button>
        </span>) : <span className="group-tag root-tag"><Folder size={13} />{root}</span>}
      </div>
      <input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={open} autoComplete="off"
        aria-controls={open ? `${id}-list` : undefined} aria-activedescendant={open && active !== undefined ? `${id}-${active}` : undefined}
        placeholder={t('搜索分组')} value={query} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={navigate}
        onChange={event => { setQuery(event.target.value); setError(''); setActive(undefined); setOpen(true); }} />
    </div>
    {open && <ul ref={list} id={`${id}-list`} className="group-tags-options" role="listbox" aria-label={t('分组')} aria-multiselectable="true">
      {options.map((option, index) => {
        const checked = option.value ? selected.includes(option.value) : selected.length === 0;
        const Icon = option.create ? FolderPlus : Folder;
        return <li key={option.value} id={`${id}-${index}`} role="option" aria-selected={checked} data-active={active === index}
          onMouseDown={event => event.preventDefault()} onClick={() => pick(option.value)}>
          <Icon size={15} aria-hidden="true" />
          <span dir="auto">{option.create ? `${t('添加分组')} · ${option.label}` : option.label}</span>
          {option.create ? <kbd aria-hidden="true">↵</kbd> : checked && <Check size={14} aria-hidden="true" />}
        </li>;
      })}
    </ul>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
