import type { Terminal } from '@xterm/xterm';

type WordAt = (coords: [number, number], allowWhitespace: boolean, wrapAbove?: boolean, wrapBelow?: boolean) =>
  { start: number; length: number } | undefined;

const whitespace = /^\s/u;
const delimiter = /^(?![_-])[\s\p{P}\p{S}]/u;

export function setTerminalWordBoundaries(term: Terminal) {
  // xterm 6 skips the leading half of a wide delimiter when selecting from its right.
  // Keep its mouse selection modes and replace only the lookup of word boundaries.
  const service = (term as unknown as { _core?: { _selectionService?: { _getWordAt?: WordAt } } })._core?._selectionService;
  const fallback = service?._getWordAt?.bind(service);
  if (!service || !fallback) return;

  service._getWordAt = (coords, allowWhitespace, wrapAbove = true, wrapBelow = true) => {
    const [column, row] = coords;
    const { cols } = term;
    if (column < 0 || column >= cols) return;
    const buffer = term.buffer.active;
    const cell = buffer.getNullCell();
    const rowStart = row * cols;
    const glyphAt = (position: number) => {
      const col = position % cols;
      const line = buffer.getLine(Math.floor(position / cols));
      let glyph = line?.getCell(col, cell);
      if (glyph?.getWidth() === 0 && col > 0) {
        glyph = line?.getCell(col - 1, cell);
        position--;
      }
      const width = glyph?.getWidth();
      if (glyph && width) return { position, width, text: glyph.getChars() };
    };

    const clicked = glyphAt(rowStart + column);
    if (!clicked?.text || whitespace.test(clicked.text)) return fallback(coords, allowWhitespace, wrapAbove, wrapBelow);
    let start = clicked.position;
    let end = start + clicked.width;
    if (!delimiter.test(clicked.text)) {
      while (start > 0 && (start % cols !== 0 || (wrapAbove && buffer.getLine(start / cols)?.isWrapped))) {
        const previous = glyphAt(start - 1);
        if (!previous?.text || delimiter.test(previous.text)) break;
        start = previous.position;
      }
      while (end % cols !== 0 || (wrapBelow && buffer.getLine(end / cols)?.isWrapped)) {
        const next = glyphAt(end);
        if (!next?.text || delimiter.test(next.text)) break;
        end += next.width;
      }
    }
    return { start: start - rowStart, length: end - start };
  };
}
