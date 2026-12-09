const MAX_SOURCE = 1024 * 1024;
const MAX_OUTPUT = 4 * MAX_SOURCE;

type Addition = { start: number; end: number };
export type JsonDocument = { original: string; formatted?: string; additions?: Addition[]; error?: string };

export function jsonTokens() {
  return /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g;
}

function closingSuffix(value: string) {
  const pending: string[] = [];
  let quoted = false;
  let escaped = false;
  for (const char of value) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') pending.push(char === '{' ? '}' : ']');
    else if ((char === '}' || char === ']') && pending.pop() !== char) return '';
  }
  if (escaped) return '';
  return (quoted ? '"' : '') + pending.reverse().join('');
}

export function formatJson(original: string): JsonDocument {
  if (original.length > MAX_SOURCE) return { original: '', error: 'JSON 内容过大，请复制较小的片段。' };
  let value = original.trim();
  if (!value) return { original, error: '请先复制一段 JSON。' };
  let addedAt = value.length;
  try {
    JSON.parse(value);
  } catch {
    // Spaces at the end of a truncated string may be part of its value.
    value = original.trimStart();
    addedAt = value.length;
    const suffix = closingSuffix(value);
    if (!suffix) return { original, error: '这段内容不是有效的 JSON，无法自动补全。' };
    value += suffix;
    try {
      JSON.parse(value);
    } catch {
      return { original, error: '这段内容不是有效的 JSON，无法自动补全。' };
    }
  }

  // Validate with JSON.parse, then format the original tokens so numeric precision,
  // object member order, duplicate keys and string escapes survive the round trip.
  const parts: string[] = [];
  const additions: Addition[] = [];
  let depth = 0;
  let previous = '';
  let length = 0;
  for (const { 0: token, index } of value.matchAll(jsonTokens())) {
    const closing = token === '}' || token === ']';
    const opened = previous === '{' || previous === '[';
    if (closing) depth--;
    const multiline = closing ? !opened : opened || previous === ',';
    length += token.length + (multiline ? 1 + depth * 2 : Number(previous === ':'));
    if (length > MAX_OUTPUT) return { original, error: 'JSON 内容过大，请复制较小的片段。' };
    const prefix = multiline ? `\n${'  '.repeat(depth)}` : previous === ':' ? ' ' : '';
    parts.push(prefix + token);
    if (index + token.length > addedAt) {
      additions.push({ start: length - Math.min(token.length, index + token.length - addedAt), end: length });
    }
    if (token === '{' || token === '[') depth++;
    previous = token;
  }
  return { original, formatted: parts.join(''), additions };
}
