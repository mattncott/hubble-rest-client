import { mapRequestText } from '../../shared/inline';
import type { RequestDefinition } from '../../shared/models';
import { resolveTemplate, type VariableScope } from '../../shared/variables';

export interface ResolvedRequest {
  request: RequestDefinition;
  /** Distinct variable names that were left as `{{name}}`. */
  unresolved: string[];
}

/**
 * Applies `{{var}}` substitution to every resolvable part of a request:
 * URL, params, headers, every auth field, and body text, GraphQL query/variables, form fields and
 * multipart text values (data-model.md §3). File paths are never substituted.
 */
export class VariableResolver {
  /**
   * `dynamic`: this send's values of the dynamic variables (see `collectDynamic`).
   * `inline`: the value of an inline tag, asked for once per occurrence.
   */
  resolveRequest(
    request: RequestDefinition,
    scopes: VariableScope[],
    dynamic?: ReadonlyMap<string, string>,
    inline?: (name: string) => string | undefined,
  ): ResolvedRequest {
    const unresolved = new Set<string>();
    const resolved = mapRequestText(request, (text) =>
      resolveTemplate(text, scopes, unresolved, dynamic, inline),
    );
    return { request: resolved, unresolved: [...unresolved] };
  }

  /**
   * The request as a send uses it: the OAuth fields only an interactive login needs (auth URL, scope,
   * redirect URI) are blanked, so a dynamic variable used only there is neither sent nor reported
   * as unresolved.
   */
  forSend(request: RequestDefinition): RequestDefinition {
    return request.auth.type === 'oauth2'
      ? { ...request, auth: { ...request.auth, authUrl: '', scope: '', redirectUri: '' } }
      : request;
  }

  /** Every text of the request that `{{vars}}` are substituted in. */
  templates(request: RequestDefinition): string[] {
    const texts: string[] = [];
    mapRequestText(request, (text) => {
      texts.push(text);
      return text;
    });
    return texts;
  }
}
