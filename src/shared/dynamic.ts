/** Labels and summaries of dynamic variables (generated and from-response). Pure. */
import type { GeneratedSource, GeneratorType, VariableSource } from './models';

export const GENERATOR_LABELS: Record<GeneratorType, string> = {
  uuid: 'UUID',
  datetime: 'Date-time',
  timestamp: 'Unix timestamp (s)',
  timestampMs: 'Unix timestamp (ms)',
  firstName: 'First name',
  lastName: 'Last name',
  fullName: 'Full name',
  email: 'Email',
  phone: 'Phone number',
  street: 'Street address',
  city: 'City',
  postcode: 'Postcode / ZIP',
  country: 'Country',
  address: 'Full address',
  company: 'Company name',
  integer: 'Random integer',
  boolean: 'Random boolean',
  word: 'Lorem word',
  sentence: 'Lorem sentence',
};

export const DEFAULT_INTEGER_RANGE = { min: 0, max: 1000 };

/** The Static / Generated / From response choice of a variable. */
export type VariableKind = 'static' | VariableSource['kind'];

export function generatorSummary(source: GeneratedSource): string {
  const label = GENERATOR_LABELS[source.generator];
  if (source.generator === 'datetime') {
    const offset = source.offset
      ? ` ${source.offset > 0 ? '+' : ''}${source.offset}${(source.offsetUnit ?? 'seconds')[0]}`
      : '';
    return `${label} · ${source.format === undefined || source.format === '' ? 'ISO 8601' : source.format}${source.utc === false ? ' local' : ''}${offset}`;
  }
  if (source.generator === 'integer') {
    const { min = DEFAULT_INTEGER_RANGE.min, max = DEFAULT_INTEGER_RANGE.max } = source;
    return `${label} · ${min}–${max}`;
  }
  return label;
}

/** e.g. "UUID" or "Create User → $.id · when expired 5m". */
export function sourceSummary(source: VariableSource, requestName: string | undefined): string {
  if (source.kind === 'generated') return generatorSummary(source);
  const from = source.from === 'header' ? `header ${source.path || '?'}` : source.path || '$';
  const policy =
    source.policy === 'expired'
      ? `when expired ${source.maxAge}${source.maxAgeUnit[0]}`
      : source.policy === 'always'
        ? 'always'
        : 'never';
  const name = requestName ?? (source.requestId ? 'Deleted request' : 'No request picked');
  return `${name} → ${from} · ${policy}`;
}

/** Shown for `{{name}}` in editors: "Generated: UUID" or "From response: Create User". */
export function sourceLabel(source: VariableSource, requestName: string | undefined): string {
  return source.kind === 'generated'
    ? `Generated: ${generatorSummary(source)}`
    : `From response: ${requestName ?? (source.requestId ? 'deleted request' : 'no request picked')}`;
}
