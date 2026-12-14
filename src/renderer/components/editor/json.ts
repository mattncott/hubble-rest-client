/** JSON helpers that tolerate `{{var}}` placeholders anywhere in the text. */
import { VARIABLE_PATTERN } from '../../../shared/variables';

const VARIABLE_AT = new RegExp(VARIABLE_PATTERN.source, 'y');

/** Replaces each `{{var}}` with a same-length JSON number so positions stay accurate. */
function maskVariables(text: string): string {
  return text.replace(VARIABLE_PATTERN, (m) => '1'.padEnd(m.length, '0'));
}

/** Returns null when the text is valid JSON (with variables), else the error and its offset. */
export function findJsonError(text: string): { message: string; from: number } | null {
  if (text.trim() === '') return null;
  try {
    JSON.parse(maskVariables(text));
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const position = /at position (\d+)/.exec(message)?.[1];
    return { message, from: position ? Number(position) : text.length };
  }
}

/**
 * Re-indents JSON without parsing values, so `{{var}}` placeholders and number
 * formatting are kept exactly. The caller should check `findJsonError` first.
 */
export function beautifyJson(text: string, indent = '  '): string {
  let out = '';
  let depth = 0;
  const newline = (): string => `\n${indent.repeat(depth)}`;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === '{' && text[i + 1] === '{') {
      VARIABLE_AT.lastIndex = i;
      const match = VARIABLE_AT.exec(text);
      if (match) {
        out += match[0];
        i += match[0].length - 1;
        continue;
      }
    }
    if (/\s/.test(ch)) continue;
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      let j = i + 1;
      while (j < text.length && /\s/.test(text.charAt(j))) j++;
      if (text[j] === close) {
        out += ch + close;
        i = j;
        continue;
      }
      depth++;
      out += ch + newline();
    } else if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      out += newline() + ch;
    } else if (ch === ',') {
      out += `,${newline()}`;
    } else if (ch === ':') {
      out += ': ';
    } else {
      out += ch;
    }
  }
  return out;
}
