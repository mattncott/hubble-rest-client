/** URL ↔ query-params sync. Keys and values are kept exactly as typed (no decoding). */
import type { KeyValue } from './models';

export function splitUrl(raw: string): { url: string; params: KeyValue[] } {
  const q = raw.indexOf('?');
  if (q === -1) return { url: raw, params: [] };
  const params = raw
    .slice(q + 1)
    .split('&')
    .filter((part) => part !== '')
    .map((part): KeyValue => {
      const eq = part.indexOf('=');
      return eq === -1
        ? { key: part, value: '', enabled: true }
        : { key: part.slice(0, eq), value: part.slice(eq + 1), enabled: true };
    });
  return { url: raw.slice(0, q), params };
}

export function buildQuery(params: KeyValue[]): string {
  return params
    .filter((p) => p.enabled && (p.key !== '' || p.value !== ''))
    .map((p) => (p.value === '' ? p.key : `${p.key}=${p.value}`))
    .join('&');
}

export function buildUrl(url: string, params: KeyValue[]): string {
  const query = buildQuery(params);
  return query ? `${url}?${query}` : url;
}

/**
 * Applies params parsed from the URL bar onto the existing rows: enabled rows are replaced
 * in order (keeping their descriptions), disabled rows stay put, extra parsed rows are appended.
 */
export function mergeParams(parsed: KeyValue[], existing: KeyValue[]): KeyValue[] {
  const queue = [...parsed];
  const merged = existing.flatMap((row): KeyValue[] => {
    if (!row.enabled) return [row];
    const next = queue.shift();
    if (!next) return [];
    return [row.description === undefined ? next : { ...next, description: row.description }];
  });
  return [...merged, ...queue];
}

/** OAuth logins come back to a one-shot server on this machine: only loopback http qualifies. */
export function isLoopbackHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  } catch {
    return false;
  }
}
