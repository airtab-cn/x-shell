import type { IDisposable, Terminal } from '@xterm/xterm';

interface Renderer {
  dimensions: unknown;
  onRequestRedraw(listener: (range: { start: number; end: number }) => void): IDisposable;
  dispose(): void;
  handleDevicePixelRatioChange(): void;
  handleResize(cols: number, rows: number): void;
  handleCharSizeChanged(): void;
  handleBlur(): void;
  handleFocus(): void;
  handleSelectionChanged(start?: [number, number], end?: [number, number], columnSelectMode?: boolean): void;
  handleCursorMove(): void;
  clear(): void;
  renderRows(start: number, end: number): void;
}

type RenderCore = {
  _renderService?: { dimensions: unknown; setRenderer(renderer: Renderer): void; _renderer?: { value?: Renderer } };
  _createRenderer?(): Renderer;
};

const idle = () => {};

// xterm 6.0.0 separates the renderer from the parser and buffers. Swapping the
// renderer keeps ANSI state, alternate screen, scrollback and terminal replies live.
export function terminalDisplay(terminal: Terminal, attach: (renderer: Renderer) => void) {
  const core = (terminal as unknown as { _core?: RenderCore })._core;
  const service = core?._renderService;
  const renderer = service?._renderer?.value;
  if (renderer) attach(renderer);
  let parked = false;
  return {
    suspend() {
      if (parked || !service?.setRenderer || !core?._createRenderer) return;
      service.setRenderer({
        dimensions: service.dimensions,
        onRequestRedraw: () => ({ dispose: idle }),
        dispose: idle,
        handleDevicePixelRatioChange: idle,
        handleResize: idle,
        handleCharSizeChanged: idle,
        handleBlur: idle,
        handleFocus: idle,
        handleSelectionChanged: idle,
        handleCursorMove: idle,
        clear: idle,
        renderRows: idle,
      });
      parked = true;
    },
    resume() {
      if (!parked || !service || !core?._createRenderer) return;
      try {
        const renderer = core._createRenderer();
        attach(renderer);
        service.setRenderer(renderer);
        parked = false;
        terminal.refresh(0, terminal.rows - 1);
      } catch (error) {
        console.error('Could not restore terminal renderer', error);
      }
    },
  };
}
