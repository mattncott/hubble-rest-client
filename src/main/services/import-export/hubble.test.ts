import { describe, expect, it } from 'vitest';
import { makeEnvironment, makeProject } from '../../../../test/support/builders';
import { buildHubbleExport, HUBBLE_FORMAT, isHubbleExport, parseHubbleExport } from './hubble';

describe('Hubble export format', () => {
  const file = buildHubbleExport(
    [makeProject()],
    [makeEnvironment()],
    '1.2.3',
    '2026-01-01T00:00:00Z',
  );

  it('builds the documented envelope', () => {
    expect(file).toMatchObject({
      format: HUBBLE_FORMAT,
      formatVersion: 1,
      exportedAt: '2026-01-01T00:00:00Z',
      appVersion: '1.2.3',
    });
    expect(buildHubbleExport([], [], '1').exportedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('detects and parses its own output', () => {
    expect(isHubbleExport(file as unknown as Record<string, unknown>)).toBe(true);
    expect(isHubbleExport({ format: 'other' })).toBe(false);
    expect(parseHubbleExport(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  it('reports where a malformed file is wrong', () => {
    expect(() => parseHubbleExport({ ...file, projects: [{ id: 'bad id' }] })).toThrow(
      /^Invalid Hubble file at projects\.0\./,
    );
    expect(() => parseHubbleExport({ ...file, formatVersion: 2 })).toThrow(
      'Invalid Hubble file at formatVersion',
    );
  });
});
