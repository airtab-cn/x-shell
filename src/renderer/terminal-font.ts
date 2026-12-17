const legacySystemFont = 'Menlo, Consolas, monospace';

export function terminalFontChoice(font: string) {
  return font === legacySystemFont ? 'system-terminal' : font;
}

export function terminalFontFamily(font: string, platform: string) {
  const fallback = platform === 'darwin' ? 'ui-monospace, Menlo, monospace' : '"Cascadia Mono", Consolas, monospace';
  const choice = terminalFontChoice(font);
  if (choice === 'system-terminal') return fallback;
  if (choice.startsWith('font:')) return `${JSON.stringify(choice.slice(5))}, ${fallback}`;
  return choice;
}
