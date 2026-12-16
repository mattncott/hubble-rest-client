import { describe, expect, it } from 'vitest';
import { sourceLabel, sourceSummary } from './dynamic';
import type { ResponseSource } from './models';

const response: ResponseSource = {
  kind: 'response',
  requestId: 'r',
  from: 'body',
  path: '$.id',
  policy: 'expired',
  maxAge: 5,
  maxAgeUnit: 'minutes',
};

describe('sourceSummary', () => {
  it('describes generators', () => {
    expect(sourceSummary({ kind: 'generated', generator: 'uuid' }, undefined)).toBe('UUID');
    expect(
      sourceSummary({ kind: 'generated', generator: 'datetime', format: 'yyyy-MM-dd' }, undefined),
    ).toBe('Date-time · yyyy-MM-dd');
    expect(
      sourceSummary(
        { kind: 'generated', generator: 'datetime', utc: false, offset: -2, offsetUnit: 'hours' },
        undefined,
      ),
    ).toBe('Date-time · ISO 8601 local -2h');
    expect(sourceSummary({ kind: 'generated', generator: 'datetime', offset: 1 }, undefined)).toBe(
      'Date-time · ISO 8601 +1s',
    );
    expect(sourceSummary({ kind: 'generated', generator: 'integer', max: 6 }, undefined)).toBe(
      'Random integer · 0–6',
    );
  });

  it('describes response sources and their policy', () => {
    expect(sourceSummary(response, 'Create User')).toBe('Create User → $.id · when expired 5m');
    expect(sourceSummary({ ...response, policy: 'always', path: '' }, undefined)).toBe(
      'Deleted request → $ · always',
    );
    expect(sourceSummary({ ...response, requestId: '' }, undefined)).toBe(
      'No request picked → $.id · when expired 5m',
    );
    expect(
      sourceSummary({ ...response, policy: 'never', from: 'header', path: 'ETag' }, 'Get'),
    ).toBe('Get → header ETag · never');
    expect(sourceSummary({ ...response, from: 'header', path: '' }, 'Get')).toContain('header ?');
  });
});

describe('sourceLabel', () => {
  it('labels both kinds', () => {
    expect(sourceLabel({ kind: 'generated', generator: 'uuid' }, undefined)).toBe(
      'Generated: UUID',
    );
    expect(sourceLabel(response, 'Create User')).toBe('From response: Create User');
    expect(sourceLabel(response, undefined)).toBe('From response: deleted request');
    expect(sourceLabel({ ...response, requestId: '' }, undefined)).toBe(
      'From response: no request picked',
    );
  });
});
