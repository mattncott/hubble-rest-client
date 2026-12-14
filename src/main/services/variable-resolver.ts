import type { KeyValue, RequestDefinition } from '../../shared/models';
import { resolveTemplate, type VariableScope } from '../../shared/variables';

export interface ResolvedRequest {
  request: RequestDefinition;
  /** Distinct variable names that were left as `{{name}}`. */
  unresolved: string[];
}

/**
 * Applies `{{var}}` substitution to every resolvable part of a request:
 * URL, params, headers, bearer token, JSON body text and form fields (data-model.md §3).
 */
export class VariableResolver {
  resolveRequest(request: RequestDefinition, scopes: VariableScope[]): ResolvedRequest {
    const unresolved = new Set<string>();
    const sub = (text: string): string => resolveTemplate(text, scopes, unresolved);
    const subRows = (rows: KeyValue[]): KeyValue[] =>
      rows.map((row) => (row.enabled ? { ...row, key: sub(row.key), value: sub(row.value) } : row));

    const { auth, body } = request;
    const resolved: RequestDefinition = {
      ...request,
      url: sub(request.url),
      params: subRows(request.params),
      headers: subRows(request.headers),
      auth: auth.type === 'bearer' ? { ...auth, token: sub(auth.token) } : auth,
      body:
        body.type === 'json'
          ? { type: 'json', text: sub(body.text) }
          : body.type === 'form-urlencoded'
            ? { type: 'form-urlencoded', fields: subRows(body.fields) }
            : body,
    };
    return { request: resolved, unresolved: [...unresolved] };
  }
}
