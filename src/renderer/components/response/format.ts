import { beautifyJson } from '../editor/json';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export type StatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'error';

export function statusClass(status: number, error?: string): StatusClass {
  if (error !== undefined || status < 200) return 'error';
  if (status < 300) return '2xx';
  if (status < 400) return '3xx';
  if (status < 500) return '4xx';
  return '5xx';
}

/**
 * Pretty-prints JSON bodies; returns null when the text is not JSON. Parsing is
 * only the validity check: re-indenting the original text keeps numbers exact.
 */
export function prettyJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  return beautifyJson(text);
}

export function isJsonType(contentType: string): boolean {
  return /[/+]json\b/i.test(contentType);
}
