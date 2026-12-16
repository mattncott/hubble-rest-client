/**
 * A safe JSONPath subset (no eval, no filters, no scripts):
 * `$`, `.name`, `['name']` / `["name"]`, `[n]` (negative counts from the end), `[*]` / `.*`,
 * and `..name` / `..[…]` / `..*` (recursive descent). Only own properties are followed.
 */

type Selector =
  | { type: 'key'; key: string }
  | { type: 'index'; index: number }
  | { type: 'wildcard' }
  | { type: 'descend' };

/** Parses `path`; throws with the position of the first unsupported part. */
export function parseJsonPath(path: string): Selector[] {
  const src = path.trim();
  if (!src.startsWith('$')) throw new Error('JSONPath must start with $');
  const out: Selector[] = [];
  let i = 1;
  const fail = (): never => {
    throw new Error(`Unsupported JSONPath at position ${i + 1}: ${src.slice(i)}`);
  };
  while (i < src.length) {
    if (src.startsWith('..', i)) {
      out.push({ type: 'descend' });
      i += 2;
      if (src[i] === '[') continue;
    } else if (src[i] === '.') {
      i += 1;
    } else if (src[i] !== '[') {
      return fail();
    }
    if (src[i] === '[') {
      const close = readBracket(src, i);
      if (!close) return fail();
      out.push(close.selector);
      i = close.end;
      continue;
    }
    if (src[i] === '*') {
      out.push({ type: 'wildcard' });
      i += 1;
      continue;
    }
    const name = /^[^.[\]\s]+/.exec(src.slice(i))?.[0];
    if (!name) return fail();
    out.push({ type: 'key', key: name });
    i += name.length;
  }
  return out;
}

function readBracket(src: string, start: number): { selector: Selector; end: number } | null {
  const rest = src.slice(start);
  const index = /^\[\s*(-?\d+)\s*\]/.exec(rest);
  if (index)
    return { selector: { type: 'index', index: Number(index[1]) }, end: start + index[0].length };
  const star = /^\[\s*\*\s*\]/.exec(rest);
  if (star) return { selector: { type: 'wildcard' }, end: start + star[0].length };
  const quoted = /^\[\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*\]/.exec(rest);
  if (quoted) {
    const raw = quoted[1] ?? quoted[2] ?? '';
    return {
      selector: { type: 'key', key: raw.replace(/\\(.)/g, '$1') },
      end: start + quoted[0].length,
    };
  }
  return null;
}

function children(node: unknown): unknown[] {
  if (Array.isArray(node)) return node;
  if (typeof node === 'object' && node !== null) return Object.values(node);
  return [];
}

/** Most nodes one query may visit; a path like `$..*..*..*` on a nested body stops here. */
export const MAX_JSONPATH_NODES = 100_000;

function apply(nodes: unknown[], selector: Selector, spend: (n: number) => void): unknown[] {
  switch (selector.type) {
    case 'descend': {
      // Iterative (deep documents cannot overflow the stack); each object is walked once.
      const all: unknown[] = [];
      const seen = new Set<object>();
      const stack = [...nodes].reverse();
      while (stack.length > 0) {
        const node = stack.pop();
        if (typeof node === 'object' && node !== null) {
          if (seen.has(node)) continue;
          seen.add(node);
        }
        spend(1);
        all.push(node);
        const kids = children(node);
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
      return all;
    }
    case 'wildcard': {
      const out: unknown[] = [];
      for (const node of nodes) {
        const kids = children(node);
        spend(kids.length);
        for (const kid of kids) out.push(kid);
      }
      return out;
    }
    // Key and index steps never return more nodes than they get: only `..` and `*` are counted.
    case 'index':
      return nodes.flatMap((node): unknown[] => {
        if (!Array.isArray(node)) return [];
        const list = node as unknown[];
        const i = selector.index < 0 ? list.length + selector.index : selector.index;
        return i >= 0 && i < list.length ? [list[i]] : [];
      });
    case 'key':
      return nodes.flatMap((node) =>
        typeof node === 'object' &&
        node !== null &&
        !Array.isArray(node) &&
        Object.hasOwn(node, selector.key)
          ? [(node as Record<string, unknown>)[selector.key]]
          : [],
      );
  }
}

/** Every value `path` matches in `doc`, in document order (each object once per `..`). */
export function queryJsonPath(doc: unknown, path: string): unknown[] {
  let left = MAX_JSONPATH_NODES;
  const spend = (n: number): void => {
    left -= n;
    if (left < 0) throw new Error('JSONPath is too expensive');
  };
  return parseJsonPath(path).reduce<unknown[]>((nodes, s) => apply(nodes, s, spend), [doc]);
}

/** A variable value: strings as they are, anything else as JSON. */
export function stringifyValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}
