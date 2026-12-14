/** `{{var}}` lookup and substitution (data-model.md §3). Pure; used by main and renderer. */
import { MAX_VARIABLE_DEPTH } from './constants';
import type { Variable } from './models';

/** A named set of variables, e.g. `{ name: 'Project', variables }`. Earlier scopes win. */
export interface VariableScope {
  name: string;
  variables: Variable[];
}

export interface VariableMatch {
  value: string;
  scope: string;
  secret: boolean;
}

/** Matches `{{ name }}`; group 1 is the trimmed name. Global: reset `lastIndex` or use `matchAll`. */
export const VARIABLE_PATTERN = /\{\{\s*([^{}\s](?:[^{}]*[^{}\s])?)\s*\}\}/g;

export function lookupVariable(name: string, scopes: VariableScope[]): VariableMatch | undefined {
  for (const scope of scopes) {
    const found = scope.variables.find((v) => v.enabled && v.key === name);
    if (found) return { value: found.value, scope: scope.name, secret: found.secret };
  }
  return undefined;
}

/**
 * Replaces every `{{name}}` in `text`, recursively up to MAX_VARIABLE_DEPTH.
 * Names that cannot be resolved (or that cycle) are left as-is and added to `unresolved`.
 */
export function resolveTemplate(
  text: string,
  scopes: VariableScope[],
  unresolved = new Set<string>(),
): string {
  const resolve = (input: string, depth: number): string =>
    input.replace(VARIABLE_PATTERN, (match, name: string) => {
      const found = lookupVariable(name, scopes);
      if (!found || depth >= MAX_VARIABLE_DEPTH) {
        unresolved.add(name);
        return match;
      }
      return resolve(found.value, depth + 1);
    });
  return resolve(text, 0);
}

/** Every distinct variable name available across the scopes, first scope winning. */
export function listVariables(scopes: VariableScope[]): (VariableMatch & { key: string })[] {
  const seen = new Map<string, VariableMatch & { key: string }>();
  for (const scope of scopes) {
    for (const v of scope.variables) {
      if (v.enabled && v.key && !seen.has(v.key)) {
        seen.set(v.key, { key: v.key, value: v.value, scope: scope.name, secret: v.secret });
      }
    }
  }
  return [...seen.values()];
}
