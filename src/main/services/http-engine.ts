import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import {
  MAX_HISTORY_BODY_BYTES,
  MAX_PICKED_FILES,
  MAX_RESPONSE_BYTES,
} from '../../shared/constants';
import { toCurl, type PreparedBody } from '../../shared/curl';
import type { RequestArgs, SendRequestArgs } from '../../shared/ipc-contract';
import {
  RAW_CONTENT_TYPES,
  STANDARD_METHODS,
  type HistoryEntry,
  type OAuthTokens,
  type RequestDefinition,
  type ResponseResult,
  type Settings,
} from '../../shared/models';
import { newId } from '../../shared/tree';
import { buildUrl } from '../../shared/url';
import type { VariableScope } from '../../shared/variables';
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

  /** Substitutes variables using the project's and the active environment's scopes. */
  async resolve({
    projectId,
    request,
  }: RequestArgs): Promise<ResolvedRequest & { settings: Settings }> {
    const settings = await this.storage.settings.getSettings();
    const scopes = await this.scopesFor(projectId, settings.activeEnvironmentId);
    return { ...this.resolver.resolveRequest(request, scopes), settings };
  }

  /** The request exactly as `send` would build it, as a curl command (files are not read). */
  async curl(args: RequestArgs): Promise<string> {
    const prepared = prepareRequest((await this.resolve(args)).request);
    return toCurl({ ...prepared, url: prepared.url.href });
  }

  async send({ sendId, projectId, request }: SendRequestArgs): Promise<ResponseResult> {
    // Register before the first await so a cancel during setup is not lost.
    const controller = new AbortController();
    this.inFlight.set(sendId, controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const resolvedArgs = await this.resolve({ projectId, request });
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
      }
      const withTokens = (r: ResponseResult): ResponseResult => (tokens ? { ...r, tokens } : r);

      let init: { url: URL; init: TransportInit };
      try {
        init = await toTransportInit(prepareRequest(resolved), settings.pickedFiles);
      } catch (err) {
        return withTokens(errorResult(errorMessage(err), unresolved));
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
          .then(() => this.record(projectId, request, result))
          .catch(() => undefined);
      }
      return withTokens(result);
    } finally {
      clearTimeout(timer);
      this.inFlight.delete(sendId);
    }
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
      scopes.push({ name: 'Project', variables: project.variables });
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
    throw new Error(`Invalid URL: ${raw}`);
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
      throw new Error(`Invalid header: ${name}`);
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
