import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';

interface Option<Value> {
  value: Value;
  label: string;
  lang?: string;
}

export function SettingsSelect<Value extends string | number>({ label, value, options, onChange, reapply }:
  { label: string; value: Value; options: Option<Value>[]; onChange(value: Value): void; reapply?: boolean }) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState<number>();
  const selected = options.findIndex(option => option.value === value);
  const open = active !== undefined;

  useLayoutEffect(() => {
    const menu = list.current;
    const row = active === undefined ? undefined : menu?.children[active] as HTMLElement | undefined;
    if (!menu || !row) return;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    }
  }, [active]);

  function choose(index: number) {
    setActive(undefined);
    if (reapply || options[index].value !== value) onChange(options[index].value);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive(active === undefined ? Math.max(0, selected) : Math.max(0, Math.min(options.length - 1, active + step)));
        return;
      }
      case 'Home':
      case 'End':
        event.preventDefault();
        setActive(event.key === 'Home' ? 0 : options.length - 1);
        return;
      case 'Enter':
      case ' ':
        if (active === undefined) return;
        event.preventDefault();
        choose(active);
        return;
      case 'Escape':
        if (!open) return;
        event.preventDefault();
        event.stopPropagation();
        setActive(undefined);
        return;
      default:
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
        const start = (active ?? selected) + 1;
        const character = event.key.toLocaleLowerCase();
        const match = options.findIndex((_, offset) => options[(start + offset) % options.length].label.toLocaleLowerCase().startsWith(character));
        if (match < 0) return;
        event.preventDefault();
        setActive((start + match) % options.length);
    }
  }

  return <div className="settings-row">
    <strong id={`${id}-label`}>{label}</strong>
    <div className="settings-select">
      <button type="button" className="settings-select-trigger" role="combobox" aria-labelledby={`${id}-label`}
        aria-expanded={open} aria-controls={open ? `${id}-list` : undefined} aria-activedescendant={open ? `${id}-option-${active}` : undefined}
        onClick={event => { event.currentTarget.focus(); setActive(open ? undefined : Math.max(0, selected)); }}
        onBlur={() => setActive(undefined)} onKeyDown={navigate}>
        <span lang={options[selected]?.lang} dir="auto">{options[selected]?.label ?? value}</span><ChevronDown size={14} />
      </button>
      {open && <ul ref={list} className="settings-select-menu" id={`${id}-list`} role="listbox" aria-labelledby={`${id}-label`} tabIndex={-1}>
        {options.map((option, index) => <li key={option.value} id={`${id}-option-${index}`} role="option"
          aria-selected={index === selected} data-active={index === active}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>
          <span lang={option.lang} dir="auto">{option.label}</span>
          {index === selected && <Check size={14} />}
        </li>)}
      </ul>}
    </div>
  </div>;
}
