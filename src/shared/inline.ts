/**
 * Inline dynamic values: tags such as `{{$firstName}}` or `{{$response requestId:… path:…}}`
 * that belong to one request, with no variable to define. Arguments are `name:value` with every
 * value percent-encoded, so a tag is safe inside JSON strings and URLs. Pure.
 */
import { DEFAULT_INTEGER_RANGE, generatorSummary } from './dynamic';
import {
  GENERATOR_TYPES,
  type Auth,
  type Body,
  type GeneratedSource,
  type GeneratorType,
  type Id,
  type KeyValue,
  type RequestDefinition,
  type ResponseSource,
  type VariableSource,
} from './models';
import { variableSourceSchema } from './schemas';
import { VARIABLE_PATTERN } from './variables';

/** A from-response source before anything is chosen; tags leave out what equals it. */
export const DEFAULT_RESPONSE_SOURCE: ResponseSource = {
  kind: 'response',
  requestId: '',
  from: 'body',
  path: '$',
  policy: 'expired',
  maxAge: 5,
  maxAgeUnit: 'minutes',
};

/** Generators with a Postman dynamic variable of the same meaning. */
const POSTMAN_GENERATORS: Partial<Record<GeneratorType, string>> = {
  uuid: '$guid',
  timestamp: '$timestamp',
  firstName: '$randomFirstName',
  lastName: '$randomLastName',
  fullName: '$randomFullName',
  email: '$randomEmail',
  phone: '$randomPhoneNumber',
  street: '$randomStreetAddress',
  city: '$randomCity',
  country: '$randomCountry',
  company: '$randomCompanyName',
  boolean: '$randomBoolean',
  word: '$randomLoremWord',
  sentence: '$randomLoremSentence',
};

/** Tag names → generators: our own names, and Postman's as aliases. */
const GENERATOR_BY_NAME = new Map<string, GeneratorType>([
  ...GENERATOR_TYPES.map((g) => [`$${g}`, g] as const),
  ...Object.entries(POSTMAN_GENERATORS).map(([g, name]) => [name, g as GeneratorType] as const),
  ['$randomInt', 'integer'],
  ['$isoTimestamp', 'datetime'],
]);

/** The Postman dynamic variable equal to a source, e.g. `$guid`. */
export function postmanName(source: VariableSource): string | undefined {
  if (source.kind === 'response') return undefined;
  if (source.generator === 'datetime') {
    return !source.format && source.utc !== false && !source.offset ? '$isoTimestamp' : undefined;
  }
  if (source.generator === 'integer') {
    // Postman's $randomInt is 0–1000, the integer generator's default range.
    const { min = DEFAULT_INTEGER_RANGE.min, max = DEFAULT_INTEGER_RANGE.max } = source;
    return min === 0 && max === 1000 ? '$randomInt' : undefined;
  }
  return POSTMAN_GENERATORS[source.generator];
}

const GENERATED_DEFAULTS: Omit<Required<GeneratedSource>, 'kind' | 'generator'> = {
  format: '',
  utc: true,
  offset: 0,
  offsetUnit: 'seconds',
  ...DEFAULT_INTEGER_RANGE,
};
const RESPONSE_DEFAULTS = Object.fromEntries(
  Object.entries(DEFAULT_RESPONSE_SOURCE).filter(([key]) => key !== 'kind'),
) as Omit<ResponseSource, 'kind'>;
const GENERATOR_ARGS: Partial<Record<GeneratorType, readonly string[]>> = {
  datetime: ['format', 'utc', 'offset', 'offsetUnit'],
  integer: ['min', 'max'],
};

type Args = Record<string, string | number | boolean>;

/** The tag's text without its braces; arguments with default values are left out. */
export function formatTag(source: VariableSource): string {
  const [name, defaults, keys]: [string, Args, readonly string[]] =
    source.kind === 'response'
      ? ['response', RESPONSE_DEFAULTS, Object.keys(RESPONSE_DEFAULTS)]
      : [source.generator, GENERATED_DEFAULTS, GENERATOR_ARGS[source.generator] ?? []];
  const values = source as unknown as Partial<Args>;
  const args = keys.flatMap((key) => {
    const value = values[key];
    return value === undefined || value === defaults[key] ? [] : [`${key}:${encode(value)}`];
  });
  return [`$${name}`, ...args].join(' ');
}

function encode(value: string | number | boolean): string {
  const wellFormed = String(value).replace(/\p{Surrogate}/gu, '\uFFFD');
  return encodeURIComponent(wellFormed).replaceAll("'", '%27');
}

/** The source a tag describes (`text` is what is between the braces), or undefined if invalid. */
export function parseTag(text: string): VariableSource | undefined {
  const [name = '', ...parts] = text.trim().split(/\s+/);
  const generator = GENERATOR_BY_NAME.get(name);
  if (!generator && name !== '$response') return undefined;
  const defaults: Args = generator ? GENERATED_DEFAULTS : RESPONSE_DEFAULTS;
  const allowed = generator ? (GENERATOR_ARGS[generator] ?? []) : Object.keys(RESPONSE_DEFAULTS);
  const args: Args = {};
  for (const part of parts) {
    const colon = part.indexOf(':');
    const key = part.slice(0, Math.max(colon, 0));
    if (!allowed.includes(key) || Object.hasOwn(args, key)) return undefined;
    const value = decode(part.slice(colon + 1), typeof defaults[key]);
    if (value === undefined) return undefined;
    args[key] = value;
  }
  const parsed = variableSourceSchema.safeParse(
    generator ? { kind: 'generated', generator, ...args } : { ...DEFAULT_RESPONSE_SOURCE, ...args },
  );
  return parsed.success ? parsed.data : undefined;
}

function decode(raw: string, type: string): string | number | boolean | undefined {
  if (type === 'number') return /^-?\d+$/.test(raw) ? Number(raw) : undefined;
  if (type === 'boolean') return raw === 'true' ? true : raw === 'false' ? false : undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

// ── Labels ──────────────────────────────────────────────────────────────

/** Looks up a request's name; undefined when it is gone. */
export type RequestNames = (id: Id) => string | undefined;

/** e.g. `Generated ⇒ First name` or `Response ⇒ Create User → $.id`. */
export function tagLabel(source: VariableSource, nameOf: RequestNames): string {
  if (source.kind === 'generated') return `Generated ⇒ ${generatorSummary(source)}`;
  const name = source.requestId
    ? (nameOf(source.requestId) ?? 'deleted request')
    : 'choose a request';
  return `Response ⇒ ${name} → ${pathLabel(source)}`;
}

/** Names a tag in an error: `From response "Create User" → $.id` or `Generated Date-time · …`. */
export function tagErrorLabel(source: VariableSource, requestName: string | undefined): string {
  return source.kind === 'generated'
    ? `Generated ${generatorSummary(source)}`
    : `From response${requestName === undefined ? '' : ` "${requestName}"`} → ${pathLabel(source)}`;
}

function pathLabel(source: ResponseSource): string {
  return source.from === 'header' ? `header ${source.path || '?'}` : source.path || '$';
}

/** An unresolved name as shown to people: tag arguments are encoded, so they are left out. */
export function unresolvedLabel(name: string, nameOf: RequestNames): string {
  if (!name.startsWith('$')) return name;
  const source = parseTag(name);
  if (source) return tagLabel(source, nameOf);
  return /\s/.test(name) ? `${name.split(/\s/)[0] ?? ''} … (not a valid tag)` : name;
}

/** Text with its tags in their friendly form, for places that show a URL as plain text. */
export function friendlyText(text: string, nameOf: RequestNames = () => 'another request'): string {
  return mapTags(text, (source) => `{{${tagLabel(source, nameOf)}}}`);
}

// ── Tags inside requests ────────────────────────────────────────────────

/** Replaces every valid tag of `text` (braces included); undefined keeps it as it is. */
export function mapTags(
  text: string,
  fn: (source: VariableSource, name: string) => string | undefined,
): string {
  return text.replace(VARIABLE_PATTERN, (match, name: string) => {
    const source = name.startsWith('$') ? parseTag(name) : undefined;
    return (source && fn(source, name)) ?? match;
  });
}

/** The from-response tags in `text`. */
export function responseTags(text: string): ResponseSource[] {
  const found: ResponseSource[] = [];
  mapTags(text, (source) => {
    if (source.kind === 'response') found.push(source);
    return undefined;
  });
  return found;
}

/** Points from-response tags whose source request was copied at the copy. */
export function remapTags(text: string, ids: ReadonlyMap<Id, Id>): string {
  return mapTags(text, (source) => {
    const next = source.kind === 'response' ? ids.get(source.requestId) : undefined;
    return next === undefined
      ? undefined
      : `{{${formatTag({ ...source, requestId: next } as ResponseSource)}}}`;
  });
}

/**
 * Applies `sub` to every part of a request that may hold `{{vars}}`. A send skips disabled rows;
 * copying, importing and exporting include them (`disabled`).
 */
export function mapRequestText(
  request: RequestDefinition,
  sub: (text: string) => string,
  disabled = false,
): RequestDefinition {
  const used = (row: { enabled: boolean }): boolean => row.enabled || disabled;
  const subRows = (rows: KeyValue[]): KeyValue[] =>
    rows.map((row) => (used(row) ? { ...row, key: sub(row.key), value: sub(row.value) } : row));
  return {
    ...request,
    url: sub(request.url),
    params: subRows(request.params),
    headers: subRows(request.headers),
    auth: resolveAuth(request.auth, sub),
    body: resolveBody(request.body, sub, subRows, used),
  };
}

function resolveAuth(auth: Auth, sub: (text: string) => string): Auth {
  switch (auth.type) {
    case 'none':
      return auth;
    case 'bearer':
      return {
        ...auth,
        token: sub(auth.token),
        ...(auth.prefix === undefined ? {} : { prefix: sub(auth.prefix) }),
      };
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
  used: (row: { enabled: boolean }) => boolean,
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
          used(f)
            ? { ...f, key: sub(f.key), value: f.kind === 'text' ? sub(f.value) : f.value }
            : f,
        ),
      };
    default:
      return body;
  }
}
