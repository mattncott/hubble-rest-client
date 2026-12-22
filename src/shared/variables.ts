/** `{{var}}` lookup and substitution (data-model.md §3). Pure; used by main and renderer. */
import { MAX_VARIABLE_DEPTH } from './constants';
import type { Id, Variable, VariableSource } from './models';

/** A named set of variables, e.g. `{ name: 'Project', variables }`. Earlier scopes win. */
export interface VariableScope {
  name: string;
  variables: Variable[];
  /** Set on a project's scope: its from-response variables use requests of this project only. */
  projectId?: Id;
}

export interface VariableMatch {
  value: string;
  scope: string;
  secret: boolean;
  /** Set for a dynamic variable: `value` is then not its value. */
  source?: VariableSource;
}

/** Matches `{{ name }}`; group 1 is the trimmed name. Global: reset `lastIndex` or use `matchAll`. */
export const VARIABLE_PATTERN = /\{\{\s*([^{}\s](?:[^{}]*[^{}\s])?)\s*\}\}/g;

function toMatch(v: Variable, scope: string): VariableMatch {
  return {
    value: v.value,
    scope,
    secret: v.secret,
    ...(v.source ? { source: v.source } : {}),
  };
}

/** The variable `name` resolves to, and the scope it is defined in. */
export function findVariable(
  name: string,
  scopes: VariableScope[],
): { variable: Variable; scope: VariableScope } | undefined {
  for (const scope of scopes) {
    const variable = scope.variables.find((v) => v.enabled && v.key === name);
    if (variable) return { variable, scope };
  }
  return undefined;
}

export function lookupVariable(name: string, scopes: VariableScope[]): VariableMatch | undefined {
  const found = findVariable(name, scopes);
  return found && toMatch(found.variable, found.scope.name);
}

/**
 * Replaces every `{{name}}` in `text`, recursively up to MAX_VARIABLE_DEPTH.
 * Dynamic variables take their value from `dynamic` (used as-is: never resolved again, so a
 * response cannot pull other variables into a request); without one they stay unresolved.
 * Names no scope defines may be inline tags: `inline` gives their value, also used as-is.
 * Names that cannot be resolved (or that cycle) are left as-is and added to `unresolved`.
 */
export function resolveTemplate(
  text: string,
  scopes: VariableScope[],
  unresolved = new Set<string>(),
  dynamic?: ReadonlyMap<string, string>,
  inline?: (name: string) => string | undefined,
): string {
  const resolve = (input: string, depth: number): string =>
    input.replace(VARIABLE_PATTERN, (match, name: string) => {
      const found = lookupVariable(name, scopes);
      const literal = !found || found.source !== undefined;
      const value = !found ? inline?.(name) : found.source ? dynamic?.get(name) : found.value;
      if (value === undefined || depth >= MAX_VARIABLE_DEPTH) {
        unresolved.add(name);
        return match;
      }
      return literal ? value : resolve(value, depth + 1);
    });
  return resolve(text, 0);
}

/**
 * Every dynamic variable `texts` use, directly or through static variables, with its scope.
 * Only these are generated or fetched for a send. Names no scope defines are added to
 * `undefinedNames` (they may be inline tags).
 */
export function collectDynamic(
  texts: string[],
  scopes: VariableScope[],
  undefinedNames = new Set<string>(),
): Map<string, { variable: Variable; scope: VariableScope }> {
  const used = new Map<string, { variable: Variable; scope: VariableScope }>();
  const seen = new Set<string>();
  const walk = (text: string, depth: number): void => {
    if (depth >= MAX_VARIABLE_DEPTH) return;
    for (const [, name = ''] of text.matchAll(VARIABLE_PATTERN)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const found = findVariable(name, scopes);
      if (found?.variable.source) used.set(name, found);
      else if (found) walk(found.variable.value, depth + 1);
      else undefinedNames.add(name);
    }
  };
  for (const text of texts) walk(text, 0);
  return used;
}

/** Every distinct variable name available across the scopes, first scope winning. */
export function listVariables(scopes: VariableScope[]): (VariableMatch & { key: string })[] {
  const seen = new Map<string, VariableMatch & { key: string }>();
  for (const scope of scopes) {
    for (const v of scope.variables) {
      if (v.enabled && v.key && !seen.has(v.key)) {
        seen.set(v.key, { key: v.key, ...toMatch(v, scope.name) });
      }
    }
  }
  return [...seen.values()];
}
