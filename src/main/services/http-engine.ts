import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import {
  MAX_HISTORY_BODY_BYTES,
  MAX_PICKED_FILES,
  MAX_RESPONSE_BYTES,
  MAX_SOURCE_DEPTH,
} from '../../shared/constants';
import { toCurl, type PreparedBody } from '../../shared/curl';
import { friendlyText, parseTag, tagErrorLabel } from '../../shared/inline';
import type { RequestArgs, SendRequestArgs } from '../../shared/ipc-contract';
import {
  RAW_CONTENT_TYPES,
  STANDARD_METHODS,
  type HistoryEntry,
  type Id,
  type MaxAgeUnit,
  type OAuthTokens,
  type ResponseSource,
  type RequestDefinition,
  type ResponseResult,
  type Settings,
  type SourceTokens,
  type Variable,
} from '../../shared/models';
import { findRequest, newId } from '../../shared/tree';
import { buildUrl } from '../../shared/url';
import { collectDynamic, type VariableScope } from '../../shared/variables';
import { generate } from './dynamic/generators';
import { queryJsonPath, stringifyValue } from './dynamic/jsonpath';
import {
  deleteHeader,
  getHeader,
  setHeader,
  type CookieHooks,
  type HeaderList,
  type Transport,
  type TransportInit,
  type TransportResponse,
  type UploadBody,
} from './http-transport';
import type { OAuthService } from './oauth';
import type { StorageProvider } from './storage/types';
import type { TelemetryService } from './telemetry/types';
import type { ResolvedRequest, VariableResolver } from './variable-resolver';

const TIMEOUT = 'timeout';
/** A token this close to expiry is refreshed before sending, so it does not expire in flight. */
const REFRESH_SKEW_MS = 30_000;
/** Never stored in history: they are session credentials. */
const UNSTORED_RESPONSE_HEADERS = ['set-cookie', 'set-cookie2'];

const MAX_AGE_UNIT_MS: Record<MaxAgeUnit, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
};

/** How dynamic variables are resolved for one send, shared with its nested source sends. */
export interface DynamicContext {
  /** `send` sends source requests as their policy says; `preview` (Copy as cURL) never sends. */
  mode: 'send' | 'preview';
  signal: AbortSignal;
  /** Requests being sent for this resolution, outermost first (cycle guard). */
  chain: Id[];
  /** How many source sends deep this resolution is (0: the send itself, or a Test). */
  depth: number;
  /** Source requests sent during this send: every variable reuses them. Shared by reference. */
  responses: Map<Id, Promise<ResponseResult>>;
  /** OAuth tokens refreshed by source sends, for the renderer to store. Shared by reference. */
  sourceTokens: SourceTokens[];
}

function newContext(
  mode: DynamicContext['mode'],
  signal: AbortSignal,
  chain: Id[],
): DynamicContext {
  return { mode, signal, chain, depth: 0, responses: new Map(), sourceTokens: [] };
}

type SourceResponse = Pick<
  ResponseResult,
  'status' | 'statusText' | 'headers' | 'bodyText' | 'error'
>;

function isOk(response: SourceResponse): boolean {
  return response.error === undefined && response.status >= 200 && response.status < 300;
}

/** The value a from-response variable takes from a response; throws a readable reason. */
export function extractValue(response: SourceResponse, source: ResponseSource): string {
  if (source.from === 'header') {
    const name = source.path.trim().toLowerCase();
    const header = response.headers.find(([key]) => key.toLowerCase() === name);
    if (!header) throw new Error(`the response has no header "${source.path.trim()}"`);
    return header[1];
  }
  let doc: unknown;
  try {
    doc = JSON.parse(response.bodyText);
  } catch {
    throw new Error('the response body is not JSON');
  }
  const path = source.path.trim() || '$';
  const matches = queryJsonPath(doc, path);
  if (matches.length === 0) throw new Error(`JSONPath ${path} matched nothing`);
  return stringifyValue(matches[0]);
}

const TEXT_TYPE =
  /^text\/|[+/](json|xml|javascript|ecmascript|x-www-form-urlencoded)\b|^application\/(graphql|yaml|x-yaml|toml)/i;

/**
 * Sends requests from the main process over `node:http`/`https` (no CORS, no forbidden
 * headers, no blocked ports), resolving variables first (architecture.md §5).
 */
export class HttpEngine {
  private readonly inFlight = new Map<string, AbortController>();
  /** History writes run after the response is returned, one at a time. */
  private recording: Promise<void> = Promise.resolve();

  constructor(
    private readonly resolver: VariableResolver,
    private readonly storage: StorageProvider,
    private readonly telemetry: TelemetryService,
    private readonly fetchImpl: Transport,
    private readonly cookies: CookieHooks,
    private readonly oauth: Pick<OAuthService, 'refresh'>,
  ) {}

  /** Resolves once every history write started so far has finished (it never rejects). */
  historyWritten(): Promise<void> {
    return this.recording;
  }

  /**
   * Substitutes variables using the project's and the active environment's scopes. Dynamic
   * variables are generated, or taken from source responses as `ctx` allows (by default the
   * last known response only: nothing is sent).
   */
  async resolve(
    { projectId, request }: RequestArgs,
    ctx: DynamicContext = newContext('preview', new AbortController().signal, []),
  ): Promise<ResolvedRequest & { settings: Settings }> {
    const settings = await this.storage.settings.getSettings();
    const scopes = await this.scopesFor(projectId, settings.activeEnvironmentId);
    const used = ctx.mode === 'send' ? this.resolver.forSend(request) : request;
    const texts = this.resolver.templates(used);
    const { values, inline } = await this.dynamicValues(texts, scopes, projectId, ctx);
    return { ...this.resolver.resolveRequest(used, scopes, values, inline), settings };
  }

  /**
   * The request exactly as `send` would build it, as a curl command (files are not read).
   * Generated variables get fresh values; from-response ones use the last known response only.
   */
  async curl(args: RequestArgs): Promise<string> {
    const prepared = prepareRequest((await this.resolve(args)).request);
    return toCurl({ ...prepared, url: prepared.url.href });
  }

  async send({
    sendId,
    projectId,
    request,
    withCurl = false,
  }: SendRequestArgs): Promise<ResponseResult> {
    // Register before the first await so a cancel during setup is not lost.
    const controller = new AbortController();
    this.inFlight.set(sendId, controller);
    try {
      const ctx = newContext('send', controller.signal, [request.id]);
      const result = await this.execute(projectId, request, ctx, withCurl);
      return ctx.sourceTokens.length > 0 ? { ...result, sourceTokens: ctx.sourceTokens } : result;
    } finally {
      this.inFlight.delete(sendId);
    }
  }

  /**
   * Resolves one variable as a send would and returns its value (the editor's Test button).
   * `projectId` limits a from-response source to that project's requests.
   */
  async testVariable(
    projectId: Id | null,
    variable: Variable,
  ): Promise<{ value: string; sourceTokens: SourceTokens[] }> {
    const { source } = variable;
    // ponytail: not cancellable from the UI; each source send still has the request timeout.
    const ctx = newContext('send', new AbortController().signal, []);
    const value = !source
      ? variable.value
      : source.kind === 'generated'
        ? generate(source)
        : ((await this.fromResponse(variable.key, source, projectId ?? undefined, ctx)) ?? '');
    return { value, sourceTokens: ctx.sourceTokens };
  }

  /** One send, nested inside `ctx` (a source request of another send, or the send itself). */
  private async execute(
    projectId: Id,
    request: RequestDefinition,
    ctx: DynamicContext,
    withCurl = false,
  ): Promise<ResponseResult> {
    // Cancelling the outer send cancels this one too.
    const controller = new AbortController();
    const cancel = (): void => {
      controller.abort();
    };
    if (ctx.signal.aborted) cancel();
    else ctx.signal.addEventListener('abort', cancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let resolvedArgs: ResolvedRequest & { settings: Settings };
      try {
        resolvedArgs = await this.resolve(
          { projectId, request },
          { ...ctx, signal: controller.signal },
        );
      } catch (err) {
        return errorResult(controller.signal.aborted ? 'Request cancelled' : errorMessage(err), []);
      }
      const { unresolved, settings } = resolvedArgs;
      let resolved = resolvedArgs.request;

      if (settings.requestTimeoutMs > 0) {
        timer = setTimeout(() => {
          controller.abort(TIMEOUT);
        }, settings.requestTimeoutMs);
      }

      // An expired OAuth 2.0 token with a refresh token is refreshed first.
      let tokens: OAuthTokens | undefined;
      const auth = resolved.auth;
      if (
        auth.type === 'oauth2' &&
        auth.refreshToken &&
        auth.expiresAt !== null &&
        auth.expiresAt <= Date.now() + REFRESH_SKEW_MS
      ) {
        try {
          tokens = await this.oauth.refresh(auth, controller.signal);
        } catch (err) {
          return errorResult(`Token refresh failed: ${errorMessage(err)}`, unresolved);
        }
        resolved = { ...resolved, auth: { ...auth, ...tokens } };
        // A source request's rotated tokens must be kept too, or the next refresh fails.
        if (ctx.depth > 0) ctx.sourceTokens.push({ projectId, requestId: request.id, tokens });
      }
      let curl: string | undefined;
      let curlError: string | undefined;
      const finish = (r: ResponseResult): ResponseResult => ({
        ...r,
        ...(tokens ? { tokens } : {}),
        ...(curl === undefined ? {} : { curl }),
        ...(curlError === undefined ? {} : { curlError }),
      });

      let init: { url: URL; init: TransportInit };
      try {
        const prepared = prepareRequest(resolved);
        if (withCurl) {
          // A request curl cannot express is still sent; only the copy fails.
          try {
            curl = toCurl({ ...prepared, url: prepared.url.href });
          } catch (err) {
            curlError = errorMessage(err);
          }
        }
        init = await toTransportInit(prepared, settings.pickedFiles);
      } catch (err) {
        return finish(errorResult(errorMessage(err), unresolved));
      }
      if (settings.cookiesEnabled) init.init.cookies = this.cookies;

      const started = performance.now();
      let result: ResponseResult;
      try {
        controller.signal.throwIfAborted(); // Cancelled during setup: never start the fetch.
        const response = await this.fetchImpl(init.url, {
          ...init.init,
          signal: controller.signal,
        });
        const { bytes, total, truncated } = await readCapped(response, MAX_RESPONSE_BYTES);
        const timeMs = Math.round(performance.now() - started);
        const contentType = response.headers.get('content-type') ?? '';
        result = {
          status: response.status,
          statusText: response.statusText,
          headers: [...response.headers.entries()],
          contentType,
          sizeBytes: total,
          timeMs,
          truncated,
          unresolved,
          ...decodeBody(bytes, contentType),
        };
        this.telemetry.track('request_sent', {
          method: methodLabel(resolved.method),
          statusClass: `${Math.floor(response.status / 100)}xx`,
        });
      } catch (err) {
        const message = controller.signal.aborted
          ? controller.signal.reason === TIMEOUT
            ? `Request timed out after ${settings.requestTimeoutMs} ms`
            : 'Request cancelled'
          : errorMessage(err);
        this.telemetry.track('request_sent', {
          method: methodLabel(resolved.method),
          statusClass: 'error',
        });
        result = {
          ...errorResult(message, unresolved),
          timeMs: Math.round(performance.now() - started),
        };
      }
      const cancelled = controller.signal.aborted && controller.signal.reason !== TIMEOUT;
      if (settings.saveHistory && !cancelled) {
        // In the background: the response is not held up by the (sealed) history write.
        // record() catches its own errors; the catch keeps the chain from ever staying rejected.
        this.recording = this.recording
          .then(() => this.record(projectId, request, result, settings.activeEnvironmentId))
          .catch(() => undefined);
      }
      return finish(result);
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', cancel);
    }
  }

  /**
   * Values for the dynamic variables `texts` use (directly or through static variables), and the
   * lookup for inline tags: a generated tag gives a new value for every occurrence, a
   * from-response one uses requests of `projectId` (the project of the request being sent) only.
   */
  private async dynamicValues(
    texts: string[],
    scopes: VariableScope[],
    projectId: Id,
    ctx: DynamicContext,
  ): Promise<{ values: Map<string, string>; inline: (name: string) => string | undefined }> {
    const values = new Map<string, string>();
    const undefinedNames = new Set<string>();
    for (const [name, { variable, scope }] of collectDynamic(texts, scopes, undefinedNames)) {
      const { source } = variable;
      if (source?.kind === 'generated') {
        try {
          values.set(name, generate(source));
        } catch (err) {
          throw new Error(`Variable {{${name}}}: ${errorMessage(err)}`);
        }
      } else if (source?.kind === 'response') {
        const value = await this.fromResponse(name, source, scope.projectId, ctx);
        if (value !== undefined) values.set(name, value);
      }
    }
    const responses = new Map<string, string>();
    for (const name of undefinedNames) {
      const source = parseTag(name);
      if (source?.kind !== 'response') continue;
      const value = await this.fromResponse('', source, projectId, ctx);
      if (value !== undefined) responses.set(name, value);
    }
    const inline = (name: string): string | undefined => {
      const source = parseTag(name);
      if (source?.kind !== 'generated') return responses.get(name);
      try {
        return generate(source);
      } catch (err) {
        throw new Error(`${tagErrorLabel(source, undefined)}: ${errorMessage(err)}`);
      }
    };
    return { values, inline };
  }

  /**
   * A from-response value. When sending, a failure throws an error naming the variable (or, for
   * an inline tag, where `name` is empty, its source request and path). In preview mode nothing
   * is sent, and undefined means "no last known value".
   */
  private async fromResponse(
    name: string,
    source: ResponseSource,
    projectId: Id | undefined,
    ctx: DynamicContext,
  ): Promise<string | undefined> {
    const found = source.requestId ? await this.findSource(source.requestId, projectId) : undefined;
    const subject = name ? `Variable {{${name}}}` : tagErrorLabel(source, found?.request.name);
    const fail = (reason: string): Error => new Error(`${subject}: ${reason}`);
    if (ctx.mode === 'preview') {
      const last = found && (await this.lastResponse(found.request.id, source));
      if (!last) return undefined;
      try {
        return extractValue(last, source);
      } catch {
        return undefined;
      }
    }
    if (!found) {
      throw fail(
        source.requestId ? 'the source request no longer exists' : 'pick a source request',
      );
    }
    const label = `"${found.request.name}"`;
    let response: SourceResponse;
    try {
      response = await this.sourceResponse(found, source, ctx);
    } catch (err) {
      throw fail(errorMessage(err));
    }
    if (response.error !== undefined) throw fail(`request ${label} failed: ${response.error}`);
    if (!isOk(response)) {
      throw fail(`request ${label} returned ${`${response.status} ${response.statusText}`.trim()}`);
    }
    try {
      return extractValue(response, source);
    } catch (err) {
      throw fail(errorMessage(err));
    }
  }

  /**
   * A response sent earlier in this send, else the last known one if the policy allows it, else
   * a fresh send (after the cycle and depth checks: reusing a response sends nothing).
   */
  private async sourceResponse(
    found: { projectId: Id; request: RequestDefinition },
    source: ResponseSource,
    ctx: DynamicContext,
  ): Promise<SourceResponse> {
    const id = found.request.id;
    // Sent earlier in this send; one still in flight is an ancestor: a cycle, unless reusable.
    const sent = ctx.responses.get(id);
    if (sent && !ctx.chain.includes(id)) return sent;
    if (source.policy !== 'always') {
      const last = await this.lastResponse(id, source);
      const maxAgeMs = source.maxAge * MAX_AGE_UNIT_MS[source.maxAgeUnit];
      if (
        last &&
        (source.policy === 'never' || Date.now() - Date.parse(last.timestamp) < maxAgeMs)
      ) {
        return last;
      }
    }
    if (ctx.chain.includes(id)) {
      throw new Error(`circular dependency on request "${found.request.name}"`);
    }
    if (ctx.depth >= MAX_SOURCE_DEPTH) {
      throw new Error(`source requests are nested more than ${MAX_SOURCE_DEPTH} deep`);
    }
    const pending = this.execute(found.projectId, found.request, {
      ...ctx,
      chain: [...ctx.chain, id],
      depth: ctx.depth + 1,
    });
    ctx.responses.set(id, pending);
    return pending;
  }

  /**
   * The newest history entry of a request, if it can stand in for a send: history is on, it is
   * 2xx and complete, holds the wanted header, and was sent under the active environment (a
   * token from one environment is never sent to another's hosts).
   */
  private async lastResponse(
    requestId: Id,
    source: ResponseSource,
  ): Promise<HistoryEntry | undefined> {
    const { saveHistory, activeEnvironmentId } = await this.storage.settings.getSettings();
    if (!saveHistory) return undefined;
    await this.recording; // Include a response that was just recorded.
    let last: HistoryEntry | null | undefined;
    try {
      const [latest] = await this.storage.history.listHistory(requestId);
      last = latest && (await this.storage.history.getHistoryEntry(requestId, latest.id));
    } catch {
      return undefined;
    }
    // A cut body or a header history never keeps (Set-Cookie) cannot give the value.
    const unusable =
      !last ||
      last.truncated ||
      !isOk(last) ||
      (last.environmentId ?? null) !== activeEnvironmentId ||
      (source.from === 'header' &&
        UNSTORED_RESPONSE_HEADERS.includes(source.path.trim().toLowerCase()));
    return unusable ? undefined : (last ?? undefined);
  }

  /** A request of `projectId`, or of any project when undefined (global environments). */
  private async findSource(
    requestId: Id,
    projectId: Id | undefined,
  ): Promise<{ projectId: Id; request: RequestDefinition } | undefined> {
    const projects =
      projectId === undefined
        ? await this.storage.workspace.listProjects()
        : [await this.storage.workspace.getProject(projectId).catch(() => undefined)];
    for (const project of projects) {
      const request = project && findRequest(project.items, requestId);
      if (project && request) return { projectId: project.id, request };
    }
    return undefined;
  }

  /** Records a file the user picked in the native dialog: only those may be read when sending. */
  async allowFile(path: string): Promise<void> {
    const { pickedFiles } = await this.storage.settings.getSettings();
    await this.storage.settings.updateSettings({
      pickedFiles: [path, ...pickedFiles.filter((p) => p !== path)].slice(0, MAX_PICKED_FILES),
    });
  }

  cancel(sendId: string): void {
    this.inFlight.get(sendId)?.abort();
  }

  /**
   * Stores the response with the request as typed (never the resolved URL, headers or auth).
   * Skipped when the request was deleted while in flight, so its history is not written back.
   */
  private async record(
    projectId: string,
    request: RequestDefinition,
    result: ResponseResult,
    environmentId: Id | null,
  ): Promise<void> {
    const { status, statusText, contentType, sizeBytes, timeMs, error } = result;
    const headers = result.headers.filter(
      ([name]) => !UNSTORED_RESPONSE_HEADERS.includes(name.toLowerCase()),
    );
    const entry: HistoryEntry = {
      id: newId(),
      timestamp: new Date().toISOString(),
      method: request.method.toUpperCase(),
      url: buildUrl(request.url, request.params),
      status,
      statusText,
      headers,
      contentType,
      sizeBytes,
      timeMs,
      ...capHistoryBody(result),
      ...(error === undefined ? {} : { error }),
      ...(environmentId === null ? {} : { environmentId }),
    };
    try {
      if (!(await this.storage.workspace.hasRequest(projectId, request.id))) return;
      await this.storage.history.addHistory(request.id, entry);
    } catch (err) {
      console.error('Could not save response history:', err);
    }
  }

  private async scopesFor(
    projectId: string,
    activeEnvironmentId: string | null,
  ): Promise<VariableScope[]> {
    const scopes: VariableScope[] = [];
    try {
      const project = await this.storage.workspace.getProject(projectId);
      scopes.push({ name: 'Project', variables: project.variables, projectId });
    } catch {
      // Unsaved or deleted project: no project variables.
    }
    if (activeEnvironmentId) {
      const envs = await this.storage.environments.listEnvironments();
      const env = envs.find((e) => e.id === activeEnvironmentId);
      if (env) scopes.push({ name: env.name, variables: env.variables });
    }
    return scopes;
  }
}

export interface PreparedRequest {
  method: string;
  url: URL;
  /** In the order and case of the header table (auth and default headers after them). */
  headers: HeaderList;
  body?: PreparedBody;
}

/**
 * Builds the URL, headers, auth and body description of a resolved request; shared by send and
 * Copy as cURL. Throws with a user-facing message on bad input.
 */
export function prepareRequest(request: RequestDefinition): PreparedRequest {
  const method = request.method.toUpperCase();
  let raw = buildUrl(request.url.trim(), request.params);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${friendlyText(raw)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${url.protocol}`);
  }

  let headers: HeaderList = [];
  /** Validates and normalises like fetch's Headers; appends, or replaces any same-named header. */
  const put = (name: string, value: string, append = false): void => {
    let normalised: string;
    try {
      const check = new Headers();
      check.append(name, value);
      normalised = check.get(name) ?? '';
    } catch {
      throw new Error(`Invalid header: ${friendlyText(name)}`);
    }
    headers = append ? [...headers, [name, normalised]] : setHeader(headers, name, normalised);
  };
  for (const h of request.headers) {
    if (h.enabled && h.key.trim() !== '') put(h.key.trim(), h.value, true);
  }

  const { auth, body } = request;
  if (auth.type === 'bearer' && auth.token !== '') {
    put('Authorization', `${auth.prefix ?? 'Bearer'} ${auth.token}`.trim());
  } else if (auth.type === 'basic' && (auth.username !== '' || auth.password !== '')) {
    const encoded = Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64');
    put('Authorization', `Basic ${encoded}`);
  } else if (auth.type === 'apikey' && auth.key.trim() !== '') {
    if (auth.addTo === 'header') put(auth.key.trim(), auth.value);
    else {
      // Appended by hand: URLSearchParams would re-encode the user's existing query.
      const pair = `${encodeURIComponent(auth.key.trim())}=${encodeURIComponent(auth.value)}`;
      url.search = url.search ? `${url.search}&${pair}` : `?${pair}`;
    }
  } else if (auth.type === 'oauth2' && auth.accessToken !== '') {
    put('Authorization', `${auth.headerPrefix} ${auth.accessToken}`.trim());
  }

  const defaultType = (type: string): void => {
    if (getHeader(headers, 'content-type') === undefined) headers.push(['Content-Type', type]);
  };
  let prepared: PreparedBody | undefined;
  switch (body.type) {
    case 'json':
      prepared = { kind: 'text', text: body.text };
      defaultType('application/json');
      break;
    case 'form-urlencoded': {
      const form = new URLSearchParams();
      for (const f of body.fields) if (f.enabled && f.key !== '') form.append(f.key, f.value);
      prepared = { kind: 'text', text: form.toString() };
      defaultType('application/x-www-form-urlencoded');
      break;
    }
    case 'raw':
      prepared = { kind: 'text', text: body.text };
      defaultType(RAW_CONTENT_TYPES[body.language]);
      break;
    case 'graphql': {
      let variables: unknown;
      if (body.variables.trim() !== '') {
        try {
          variables = JSON.parse(body.variables);
        } catch (err) {
          throw new Error(`GraphQL variables are not valid JSON: ${errorMessage(err)}`);
        }
      }
      prepared = { kind: 'text', text: JSON.stringify({ query: body.query, variables }) };
      defaultType('application/json');
      break;
    }
    case 'multipart': {
      const fields = body.fields.filter((f) => f.enabled && f.key !== '');
      for (const f of fields) {
        if (f.kind === 'file' && f.value === '')
          throw new Error(`Pick a file for field "${f.key}"`);
      }
      prepared = {
        kind: 'multipart',
        fields: fields.map((f) => ({ name: f.key, value: f.value, file: f.kind === 'file' })),
      };
      // The engine sets it with the boundary at send time; a user value could never match.
      headers = deleteHeader(headers, 'content-type');
      break;
    }
    case 'binary':
      if (body.filePath === '') throw new Error('Pick a file for the binary body');
      prepared = { kind: 'file', path: body.filePath };
      defaultType('application/octet-stream');
      break;
    case 'none':
    case 'unsupported':
      break;
  }
  if (prepared !== undefined && (method === 'GET' || method === 'HEAD')) {
    throw new Error(`${method} requests cannot have a body. Set the body type to None.`);
  }
  return { method, url, headers, ...(prepared ? { body: prepared } : {}) };
}

/**
 * Turns a prepared request into transport input. Files are streamed from disk when sent, not
 * read here; only files the user picked in a native dialog (`pickedFiles`) may be used, so a
 * tampered request cannot read others.
 */
export async function toTransportInit(
  prepared: PreparedRequest,
  pickedFiles: string[],
): Promise<{ url: URL; init: TransportInit }> {
  const { method, url, body } = prepared;
  let { headers } = prepared;
  /** Checks the file may be read and returns its size (the size when sending is assumed). */
  const sizeOf = async (path: string): Promise<number> => {
    if (!pickedFiles.includes(path)) {
      throw new Error(`File not allowed: ${path}. Choose it again with "Choose file".`);
    }
    try {
      const info = await stat(path);
      if (!info.isFile()) throw new Error('not a file');
      return info.size;
    } catch (err) {
      throw new Error(`Cannot read file ${path}: ${errorMessage(err)}`);
    }
  };
  let payload: string | undefined;
  let upload: UploadBody | undefined;
  if (body?.kind === 'text') payload = body.text;
  else if (body?.kind === 'file') {
    const { path } = body;
    upload = { open: () => createReadStream(path), length: await sizeOf(path) };
  } else if (body?.kind === 'multipart') {
    const boundary = `----HubbleFormBoundary${randomUUID().replaceAll('-', '')}`;
    // Framed as fetch's FormData encodes it: quoted names escaped, text line breaks as CRLF.
    const quoted = (s: string): string =>
      s.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
    const crlf = (s: string): string => s.replace(/\r?\n|\r/g, '\r\n');
    const parts: (Buffer | { path: string })[] = [];
    let length = 0;
    const add = (part: Buffer | { path: string }, size: number): void => {
      parts.push(part);
      length += size;
    };
    const text = (s: string): void => {
      const bytes = Buffer.from(s, 'utf8');
      add(bytes, bytes.byteLength);
    };
    for (const f of body.fields) {
      const name = quoted(crlf(f.name));
      if (f.file) {
        text(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; ` +
            `filename="${quoted(basename(f.value))}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        );
        add({ path: f.value }, await sizeOf(f.value));
        text('\r\n');
      } else {
        text(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${crlf(f.value)}\r\n`,
        );
      }
    }
    text(`--${boundary}--\r\n`);
    upload = {
      open: () =>
        Readable.from(
          (async function* () {
            for (const part of parts) {
              if (Buffer.isBuffer(part)) yield part;
              else yield* createReadStream(part.path);
            }
          })(),
          { objectMode: false },
        ),
      length,
    };
    headers = setHeader(headers, 'Content-Type', `multipart/form-data; boundary=${boundary}`);
  }
  return {
    url,
    init: {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      ...(upload === undefined ? {} : { upload }),
      redirect: 'follow',
    },
  };
}

/** History keeps at most MAX_HISTORY_BODY_BYTES of the body. */
function capHistoryBody(
  result: ResponseResult,
): Pick<HistoryEntry, 'bodyText' | 'bodyBase64' | 'truncated'> {
  const limit = MAX_HISTORY_BODY_BYTES;
  if (result.bodyBase64 !== undefined) {
    const max = Math.ceil(limit / 3) * 4;
    const cut = result.bodyBase64.length > max;
    return {
      bodyText: '',
      bodyBase64: cut ? result.bodyBase64.slice(0, max) : result.bodyBase64,
      truncated: result.truncated || cut,
    };
  }
  const bytes = Buffer.from(result.bodyText, 'utf8');
  const cut = bytes.byteLength > limit;
  return {
    bodyText: cut ? bytes.subarray(0, limit).toString('utf8') : result.bodyText,
    truncated: result.truncated || cut,
  };
}

/** Reads the body, keeping at most `limit` bytes. `total` is the full size when known. */
async function readCapped(
  response: TransportResponse,
  limit: number,
): Promise<{ bytes: Uint8Array; total: number; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let received = 0;
  let truncated = false;
  // Leaving the loop early (truncation) destroys the body stream. The transport ties it to the
  // response, so the connection closes too, plain or compressed (pipeline in http-transport.ts).
  for await (const value of response.body ?? []) {
    const room = limit - received;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      received = limit;
      truncated = true;
      break;
    }
    chunks.push(value);
    received += value.byteLength;
  }
  const bytes = Buffer.concat(chunks);
  const declared = Number(response.headers.get('content-length'));
  const total = truncated && Number.isFinite(declared) && declared > received ? declared : received;
  return { bytes, total, truncated };
}

/** Text content is decoded with its charset; everything else is returned as base64. */
function decodeBody(
  bytes: Uint8Array,
  contentType: string,
): { bodyText: string; bodyBase64?: string } {
  const charset = /charset=["']?([^;"'\s]+)/i.exec(contentType)?.[1];
  if (TEXT_TYPE.test(contentType)) return { bodyText: decodeText(bytes, charset) };
  if (contentType === '') {
    try {
      return { bodyText: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      // Not UTF-8: treat as binary.
    }
  }
  return { bodyText: '', bodyBase64: Buffer.from(bytes).toString('base64') };
}

function decodeText(bytes: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes); // Unknown charset label.
  }
}

function errorResult(error: string, unresolved: string[]): ResponseResult {
  return {
    status: 0,
    statusText: '',
    headers: [],
    bodyText: '',
    contentType: '',
    sizeBytes: 0,
    timeMs: 0,
    truncated: false,
    unresolved,
    error,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function methodLabel(method: string): string {
  return (STANDARD_METHODS as readonly string[]).includes(method) ? method : 'CUSTOM';
}
