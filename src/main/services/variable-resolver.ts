import type { Auth, Body, KeyValue, RequestDefinition } from '../../shared/models';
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
  /** `dynamic`: this send's values of the dynamic variables (see `collectDynamic`). */
  resolveRequest(
    request: RequestDefinition,
    scopes: VariableScope[],
    dynamic?: ReadonlyMap<string, string>,
  ): ResolvedRequest {
    const unresolved = new Set<string>();
    const resolved = mapRequestText(request, (text) =>
      resolveTemplate(text, scopes, unresolved, dynamic),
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

/** Applies `sub` to every part of a request that may hold `{{vars}}`. */
function mapRequestText(
  request: RequestDefinition,
  sub: (text: string) => string,
): RequestDefinition {
  const subRows = (rows: KeyValue[]): KeyValue[] =>
    rows.map((row) => (row.enabled ? { ...row, key: sub(row.key), value: sub(row.value) } : row));
  return {
    ...request,
    url: sub(request.url),
    params: subRows(request.params),
    headers: subRows(request.headers),
    auth: resolveAuth(request.auth, sub),
    body: resolveBody(request.body, sub, subRows),
  };
}

function resolveAuth(auth: Auth, sub: (text: string) => string): Auth {
  switch (auth.type) {
    case 'none':
      return auth;
    case 'bearer':
      return { ...auth, token: sub(auth.token) };
    case 'basic':
      return { ...auth, username: sub(auth.username), password: sub(auth.password) };
    case 'apikey':
      return { ...auth, key: sub(auth.key), value: sub(auth.value) };
    case 'oauth2':
      return {
        ...auth,
        accessTokenUrl: sub(auth.accessTokenUrl),
        authUrl: sub(auth.authUrl),
        clientId: sub(auth.clientId),
        clientSecret: sub(auth.clientSecret),
        scope: sub(auth.scope),
        redirectUri: sub(auth.redirectUri),
        accessToken: sub(auth.accessToken),
        refreshToken: sub(auth.refreshToken),
        headerPrefix: sub(auth.headerPrefix),
      };
  }
}

function resolveBody(
  body: Body,
  sub: (text: string) => string,
  subRows: (rows: KeyValue[]) => KeyValue[],
): Body {
  switch (body.type) {
    case 'json':
    case 'raw':
      return { ...body, text: sub(body.text) };
    case 'form-urlencoded':
      return { ...body, fields: subRows(body.fields) };
    case 'graphql':
      return { ...body, query: sub(body.query), variables: sub(body.variables) };
    case 'multipart':
      return {
        ...body,
        fields: body.fields.map((f) =>
          f.enabled
            ? { ...f, key: sub(f.key), value: f.kind === 'text' ? sub(f.value) : f.value }
            : f,
        ),
      };
    default:
      return body;
  }
}
