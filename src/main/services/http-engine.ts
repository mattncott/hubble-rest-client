import { MAX_RESPONSE_BYTES } from '../../shared/constants';
import type { SendRequestArgs } from '../../shared/ipc-contract';
import { STANDARD_METHODS, type RequestDefinition, type ResponseResult } from '../../shared/models';
import { buildUrl } from '../../shared/url';
import type { VariableScope } from '../../shared/variables';
import { nodeHttpFetch, type Transport, type TransportResponse } from './http-transport';
import type { StorageProvider } from './storage/types';
import type { TelemetryService } from './telemetry/types';
import type { VariableResolver } from './variable-resolver';

const TIMEOUT = 'timeout';

const TEXT_TYPE =
  /^text\/|[+/](json|xml|javascript|ecmascript|x-www-form-urlencoded)\b|^application\/(graphql|yaml|x-yaml|toml)/i;

/**
 * Sends requests from the main process over `node:http`/`https` (no CORS, no forbidden
 * headers, no blocked ports), resolving variables first (architecture.md §5).
 */
export class HttpEngine {
  private readonly inFlight = new Map<string, AbortController>();

  constructor(
    private readonly resolver: VariableResolver,
    private readonly storage: StorageProvider,
    private readonly telemetry: TelemetryService,
    private readonly fetchImpl: Transport = nodeHttpFetch,
  ) {}

  async send({ sendId, projectId, request }: SendRequestArgs): Promise<ResponseResult> {
    // Register before the first await so a cancel during setup is not lost.
    const controller = new AbortController();
    this.inFlight.set(sendId, controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const settings = await this.storage.settings.getSettings();
      const scopes = await this.scopesFor(projectId, settings.activeEnvironmentId);
      const { request: resolved, unresolved } = this.resolver.resolveRequest(request, scopes);

      let init: { url: URL; init: RequestInit };
      try {
        init = buildFetchInit(resolved);
      } catch (err) {
        return errorResult(errorMessage(err), unresolved);
      }

      if (settings.requestTimeoutMs > 0) {
        timer = setTimeout(() => {
          controller.abort(TIMEOUT);
        }, settings.requestTimeoutMs);
      }

      const started = performance.now();
      try {
        controller.signal.throwIfAborted(); // Cancelled during setup: never start the fetch.
        const response = await this.fetchImpl(init.url, {
          ...init.init,
          signal: controller.signal,
        });
        const { bytes, total, truncated } = await readCapped(response, MAX_RESPONSE_BYTES);
        const timeMs = Math.round(performance.now() - started);
        const contentType = response.headers.get('content-type') ?? '';
        const result: ResponseResult = {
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
        return result;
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
        return {
          ...errorResult(message, unresolved),
          timeMs: Math.round(performance.now() - started),
        };
      }
    } finally {
      clearTimeout(timer);
      this.inFlight.delete(sendId);
    }
  }

  cancel(sendId: string): void {
    this.inFlight.get(sendId)?.abort();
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

/** Builds the URL, headers and body for the transport. Throws with a user-facing message on bad input. */
export function buildFetchInit(request: RequestDefinition): { url: URL; init: RequestInit } {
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

  const headers = new Headers();
  for (const h of request.headers) {
    if (!h.enabled || h.key.trim() === '') continue;
    try {
      headers.append(h.key.trim(), h.value);
    } catch {
      throw new Error(`Invalid header: ${h.key}`);
    }
  }

  const { auth, body } = request;
  if (auth.type === 'bearer' && auth.token !== '') {
    headers.set('Authorization', `${auth.prefix ?? 'Bearer'} ${auth.token}`.trim());
  }

  let payload: string | undefined;
  if (body.type === 'json') {
    payload = body.text;
    if (!headers.has('content-type')) headers.set('Content-Type', 'application/json');
  } else if (body.type === 'form-urlencoded') {
    const form = new URLSearchParams();
    for (const f of body.fields) if (f.enabled && f.key !== '') form.append(f.key, f.value);
    payload = form.toString();
    if (!headers.has('content-type')) {
      headers.set('Content-Type', 'application/x-www-form-urlencoded');
    }
  }
  if (payload !== undefined && (method === 'GET' || method === 'HEAD')) {
    throw new Error(`${method} requests cannot have a body. Set the body type to None.`);
  }

  return {
    url,
    init: {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      redirect: 'follow',
    },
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
