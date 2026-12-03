import type { IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';
import type { HighlightRule } from '../shared/model';

// xterm 6 leaves bit 31 of its cell background attributes unused. A tag in
// that bit moves with the cell when the buffer scrolls, edits or reflows.
const INPUT_CELL = 0x80000000;
type Print = (data: Uint32Array, start: number, end: number) => void;
type ColorDecoration = { options: { layer: 'bottom' }; foregroundColorRGB: { rgba: number; css: string } };
type VisitCell = (column: number, row: number, layer: 'top' | 'bottom' | undefined, visit: (decoration: ColorDecoration) => void) => void;
type RenderLine = Pick<IBufferLine, 'isWrapped' | 'length' | 'translateToString'> & {
  loadCell(column: number, cell: IBufferCell): IBufferCell & { bg: number };
};
type RowFactory = { createRow(line: RenderLine, row: number, ...args: unknown[]): HTMLSpanElement[]; _decorationService: { forEachDecorationAtCell: VisitCell } };
type DomRenderer = { _rowFactory?: RowFactory; renderRows(start: number, end: number): void };

function decoration(css: string): ColorDecoration {
  return { options: { layer: 'bottom' }, foregroundColorRGB: { rgba: (Number.parseInt(css.slice(1), 16) * 256 + 255) >>> 0, css } };
}

export function terminalColors(term: Terminal) {
  const handler = (term as unknown as { _core?: { _inputHandler?: { print: Print; getAttrData(): { bg: number } } } })._core?._inputHandler;
  let pending: number[] = [];
  let consumed = 0;
  let echoTimer: ReturnType<typeof setTimeout> | undefined;
  const cell = term.buffer.active.getNullCell();
  const discardEcho = () => { pending.length = 0; consumed = 0; clearTimeout(echoTimer); };
  const lineFeed = term.onLineFeed(discardEcho);
  const bufferChange = term.buffer.onBufferChange(discardEcho);
  if (handler) {
    const print = handler.print.bind(handler);
    handler.print = (data, start, end) => {
      if (pending.length === 0) { print(data, start, end); return; }
      let next = start;
      // Line editors such as zsh may back up and repaint part of the input
      // before echoing the new key. Keep previously confirmed echo cells.
      if (data[next] !== pending[consumed]) {
        const buffer = term.buffer.active;
        const line = buffer.getLine(buffer.baseY + buffer.cursorY);
        let column = buffer.cursorX;
        while (next < end && data[next] !== pending[consumed]) {
          const previous = line?.getCell(column, cell) as (IBufferCell & { bg: number }) | undefined;
          if (!previous || !(previous.bg & INPUT_CELL) || previous.getChars() !== String.fromCodePoint(data[next])) break;
          next++;
          column += previous.getWidth();
        }
      }
      while (next < end && consumed < pending.length && data[next] === pending[consumed]) {
        next++;
        consumed++;
      }
      if (next > start) {
        const attr = handler.getAttrData();
        const background = attr.bg;
        attr.bg = background | INPUT_CELL;
        try { print(data, start, next); } finally { attr.bg = background; }
      }
      if (consumed === pending.length || next < end) discardEcho();
      if (next < end) print(data, next, end);
    };
  }

  let keywords: RegExp | undefined;
  let colors: ColorDecoration[] = [];
  let overlap = 0;
  let input: ColorDecoration | undefined;
  const paints: (ColorDecoration | undefined)[] = [];

  return {
    trackInput(text: string) {
      if (!handler || term.buffer.active.type !== 'normal') return;
      const printable = text.split(/[\u0000-\u001f\u007f-\u009f]/, 1)[0];
      if (!printable) return;
      pending = pending.slice(consumed);
      consumed = 0;
      for (const character of printable) {
        if (pending.length >= 4096) break;
        pending.push(character.codePointAt(0)!);
      }
      clearTimeout(echoTimer);
      echoTimer = setTimeout(discardEcho, 2000);
    },
    update(rules: HighlightRule[], inputColor: string, outputColor: string) {
      const entries = [...rules].sort((left, right) => right.keyword.length - left.keyword.length);
      keywords = entries.length ? new RegExp(entries.map(rule => `(${rule.keyword.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&')})`).join('|'), 'giu') : undefined;
      overlap = Math.max(0, (entries[0]?.keyword.length ?? 0) - 1);
      colors = entries.map(rule => decoration(rule.color));
      input = inputColor === outputColor ? undefined : decoration(inputColor);
    },
    attach(value: unknown) {
      const renderer = value as DomRenderer;
      const factory = renderer._rowFactory;
      if (!factory) return;
      const render = renderer.renderRows.bind(renderer);
      renderer.renderRows = (start, end) => {
        if (overlap) {
          const buffer = term.buffer.active;
          const top = buffer.viewportY;
          if (start > 0 && buffer.getLine(top + start)?.isWrapped) start--;
          if (end < term.rows - 1 && buffer.getLine(top + end + 1)?.isWrapped) end++;
        }
        render(start, end);
      };
      const create = factory.createRow.bind(factory);
      const service = factory._decorationService;
      factory.createRow = (line, row, ...args) => {
        if (!input && !keywords) return create(line, row, ...args);
        const buffer = term.buffer.active;
        const next = overlap ? buffer.getLine(row + 1) : undefined;
        const text = keywords ? line.translateToString(!next?.isWrapped, 0, term.cols) : '';
        const before = overlap && line.isWrapped ? (buffer.getLine(row - 1)?.translateToString(false, 0, term.cols) ?? '').slice(-overlap) : '';
        const after = next?.isWrapped ? next.translateToString(true, 0, term.cols).slice(0, overlap) : '';
        const matches = keywords ? [...(before + text + after).matchAll(keywords)].filter(match =>
          match.index < before.length + text.length && match.index + match[0].length > before.length).map(match => ({
          start: match.index, end: match.index + match[0].length, color: colors[match.findIndex((group, i) => i > 0 && group !== undefined) - 1],
        })) : [];
        if (!input && !matches.length) return create(line, row, ...args);

        let matchIndex = 0;
        let offset = before.length;
        for (let column = 0; column < Math.min(term.cols, line.length); column++) {
          const glyph = line.loadCell(column, cell);
          if (glyph.getWidth() === 0) continue;
          const end = offset + (glyph.getChars().length || 1);
          while (matchIndex < matches.length && matches[matchIndex].end <= offset) matchIndex++;
          const match = matches[matchIndex];
          paints[column] = match && match.start < end ? match.color
            : (glyph.bg & INPUT_CELL) ? input : undefined;
          offset = end;
        }
        const visitCell = service.forEachDecorationAtCell;
        service.forEachDecorationAtCell = (column, row, layer, visit) => {
          const paint = paints[column];
          if (paint && layer !== 'top') visit(paint);
          visitCell.call(service, column, row, layer, visit);
        };
        try { return create(line, row, ...args); } finally {
          service.forEachDecorationAtCell = visitCell;
          paints.length = 0;
        }
      };
    },
    dispose() {
      discardEcho();
      lineFeed.dispose();
      bufferChange.dispose();
    },
  };
}
