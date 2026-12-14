import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS, migrate } from './migrations';

describe('migrate', () => {
  it('has a step for every version below the current one', () => {
    for (let v = 1; v < CURRENT_SCHEMA_VERSION; v++) expect(MIGRATIONS[v]).toBeTypeOf('function');
  });

  it('returns a current-version document unchanged', () => {
    const doc = { schemaVersion: CURRENT_SCHEMA_VERSION, project: { id: 'p' } };
    expect(migrate(doc, 'project')).toBe(doc);
  });

  it('runs each step in order and stamps the new version after each one', () => {
    const seen: string[] = [];
    const steps = {
      1: (doc: Record<string, unknown>, kind: string) => {
        seen.push(`1:${kind}:${String(doc.schemaVersion)}`);
        return { ...doc, a: true };
      },
      2: (doc: Record<string, unknown>) => {
        seen.push(`2:${String(doc.schemaVersion)}`);
        return { ...doc, b: doc.a };
      },
    };
    expect(migrate({ schemaVersion: 1 }, 'settings', steps, 3)).toEqual({
      schemaVersion: 3,
      a: true,
      b: true,
    });
    expect(seen).toEqual(['1:settings:1', '2:2']);
  });

  it('fails when a step is missing', () => {
    expect(() => migrate({ schemaVersion: 1 }, 'project', {}, 2)).toThrow(
      'No migration from schemaVersion 1 for project file',
    );
  });

  it('refuses files written by a newer app', () => {
    expect(() => migrate({ schemaVersion: 99 }, 'environments')).toThrow(/newer than supported/);
  });

  it.each([undefined, '1', 0, 1.5])('rejects schemaVersion %s', (schemaVersion) => {
    expect(() => migrate({ schemaVersion }, 'project')).toThrow('Invalid schemaVersion');
  });
});
