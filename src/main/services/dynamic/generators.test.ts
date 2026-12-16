import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENERATOR_TYPES, type GeneratedSource } from '../../../shared/models';
import { formatDate, generate } from './generators';

const gen = (patch: Omit<GeneratedSource, 'kind'>, now?: Date) =>
  generate({ kind: 'generated', ...patch }, now);

describe('generate', () => {
  it('produces a non-empty value for every generator', () => {
    for (const generator of GENERATOR_TYPES) expect(gen({ generator })).not.toBe('');
  });

  it('makes UUID v4s, timestamps, emails and booleans in the expected shapes', () => {
    const now = new Date('2026-03-04T05:06:07.089Z');
    expect(gen({ generator: 'uuid' })).toMatch(/^[0-9a-f-]{36}$/);
    expect(gen({ generator: 'uuid' })).not.toBe(gen({ generator: 'uuid' }));
    expect(gen({ generator: 'timestamp' }, now)).toBe('1772600767');
    expect(gen({ generator: 'timestampMs' }, now)).toBe('1772600767089');
    expect(gen({ generator: 'email' })).toMatch(/^[a-z]+\.[a-z]+\d\d@example\.com$/);
    expect(['true', 'false']).toContain(gen({ generator: 'boolean' }));
    expect(gen({ generator: 'phone' })).toMatch(/^\+1-555-\d{3}-\d{4}$/);
    expect(gen({ generator: 'postcode' })).toMatch(/^\d{5}$/);
    expect(gen({ generator: 'fullName' })).toMatch(/^\S+ \S+$/);
    expect(gen({ generator: 'sentence' })).toMatch(/^[A-Z][a-z ]+\.$/);
  });

  it('keeps integers within inclusive bounds (swapped if reversed)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(gen({ generator: 'integer', min: 3, max: 1 }));
    expect([...seen].sort()).toEqual(['1', '2', '3']);
    expect(Number(gen({ generator: 'integer' }))).toBeLessThanOrEqual(1000);
  });

  it('formats date-times with an offset, in UTC by default', () => {
    const now = new Date('2026-03-04T05:06:07.089Z');
    expect(gen({ generator: 'datetime' }, now)).toBe('2026-03-04T05:06:07.089Z');
    expect(
      gen({ generator: 'datetime', format: 'yyyy-MM-dd', offset: 1, offsetUnit: 'days' }, now),
    ).toBe('2026-03-05');
    expect(
      gen({ generator: 'datetime', format: 'HH:mm', offset: -2 * 60, offsetUnit: 'minutes' }, now),
    ).toBe('03:06');
    expect(gen({ generator: 'datetime', format: 'ss', offset: 3 }, now)).toBe('10');
  });
});

describe('formatDate', () => {
  const date = new Date('2026-03-04T15:06:07.009Z');

  it('replaces every token and keeps literal text', () => {
    expect(formatDate(date, 'yyyy yy MM M dd d HH H hh mm ss SSS a', true)).toBe(
      '2026 26 03 3 04 4 15 15 03 06 07 009 PM',
    );
    expect(formatDate(date, "d/M 'at' HH 'and' a, T", true)).toBe('4/3 at 15 and PM, T');
    expect(formatDate(new Date('2026-01-01T00:00:00Z'), 'hh a', true)).toBe('12 AM');
  });

  it('uses local time when asked, with an ISO offset for the default format', () => {
    const local = formatDate(date, '', false);
    expect(local).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.009[+-]\d\d:\d\d$/);
    expect(new Date(local).getTime()).toBe(date.getTime());
    expect(formatDate(date, 'H', false)).toBe(String(date.getHours()));
  });
});

describe('generate edge cases', () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('makes RFC 4122 version 4 UUIDs', () => {
    for (let i = 0; i < 50; i++) expect(gen({ generator: 'uuid' })).toMatch(V4);
  });

  it('handles min == max, negative and extreme integer bounds', () => {
    expect(gen({ generator: 'integer', min: 5, max: 5 })).toBe('5');
    expect(gen({ generator: 'integer', min: -3, max: -3 })).toBe('-3');
    expect(gen({ generator: 'integer', min: 0 })).toMatch(/^\d+$/); // default max 1000
    for (let i = 0; i < 50; i++) {
      const n = Number(gen({ generator: 'integer', min: -1e12, max: 1e12 }));
      expect(Number.isSafeInteger(n) && Math.abs(n) <= 1e12).toBe(true);
    }
  });

  it('spreads integers and booleans roughly evenly', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 6000; i++) {
      const v = gen({ generator: 'integer', min: 1, max: 6 });
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual(['1', '2', '3', '4', '5', '6']);
    for (const c of counts.values()) expect(c).toBeGreaterThan(800); // expected 1000
    let trues = 0;
    for (let i = 0; i < 2000; i++) if (gen({ generator: 'boolean' }) === 'true') trues++;
    expect(trues).toBeGreaterThan(850);
    expect(trues).toBeLessThan(1150);
  });

  it('fails clearly on an offset outside the representable date range', () => {
    for (const utc of [true, false]) {
      for (const format of ['', 'yyyy']) {
        expect(() =>
          gen({ generator: 'datetime', format, utc, offset: 1e12, offsetUnit: 'days' }),
        ).toThrow('the date offset is out of range');
      }
    }
    expect(gen({ generator: 'datetime', offset: 0, offsetUnit: 'days' }, new Date(0))).toBe(
      '1970-01-01T00:00:00.000Z',
    );
  });

  it('crosses month and year ends with day offsets', () => {
    const at = (iso: string, offset: number) =>
      gen(
        { generator: 'datetime', format: 'yyyy-MM-dd', offset, offsetUnit: 'days' },
        new Date(iso),
      );
    expect(at('2026-01-31T12:00:00Z', 1)).toBe('2026-02-01');
    expect(at('2028-02-28T12:00:00Z', 1)).toBe('2028-02-29'); // leap year
    expect(at('2026-03-01T12:00:00Z', -1)).toBe('2026-02-28');
    expect(at('2026-12-31T23:59:59Z', 1)).toBe('2027-01-01');
  });

  describe('local time across a DST change (Europe/London)', () => {
    const saved = process.env.TZ;
    beforeAll(() => {
      process.env.TZ = 'Europe/London';
    });
    afterAll(() => {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    });

    it('keeps the wall-clock time for day offsets, but not for hour offsets', () => {
      // 2026-03-28 23:30 GMT; clocks go forward at 01:00 on 29 March.
      const now = new Date('2026-03-28T23:30:00Z');
      expect(now.getHours()).toBe(23); // The time zone really changed.
      const local = (offset: number, offsetUnit: 'days' | 'hours') =>
        gen(
          { generator: 'datetime', format: 'yyyy-MM-dd HH:mm', utc: false, offset, offsetUnit },
          now,
        );
      expect(local(1, 'days')).toBe('2026-03-29 23:30');
      expect(local(24, 'hours')).toBe('2026-03-30 00:30');
      expect(local(-1, 'days')).toBe('2026-03-27 23:30');
      // Autumn: 25 October 2026 has 25 hours.
      const autumn = new Date('2026-10-24T23:30:00+01:00');
      expect(
        gen(
          { generator: 'datetime', format: 'dd HH:mm', utc: false, offset: 1, offsetUnit: 'days' },
          autumn,
        ),
      ).toBe('25 23:30');
      expect(formatDate(new Date('2026-03-29T00:30:00Z'), '', false)).toBe(
        '2026-03-29T00:30:00.000+00:00',
      );
      expect(formatDate(new Date('2026-03-29T01:30:00Z'), '', false)).toBe(
        '2026-03-29T02:30:00.000+01:00',
      );
    });
  });
});

describe('formatDate edge cases', () => {
  it('uses 12 for midnight and noon on the 12-hour clock', () => {
    const at = (iso: string) => formatDate(new Date(iso), 'hh:mm a', true);
    expect(at('2026-01-01T00:00:00Z')).toBe('12:00 AM');
    expect(at('2026-01-01T00:59:00Z')).toBe('12:59 AM');
    expect(at('2026-01-01T11:59:00Z')).toBe('11:59 AM');
    expect(at('2026-01-01T12:00:00Z')).toBe('12:00 PM');
    expect(at('2026-01-01T23:00:00Z')).toBe('11:00 PM');
  });

  it('pads years, and only quoted letters are safe from being read as tokens', () => {
    expect(formatDate(new Date('0099-01-02T03:04:05.006Z'), 'yyyy yy', true)).toBe('0099 99');
    const date = new Date('2026-03-04T15:06:07.009Z');
    // Unquoted letters that are tokens are replaced ("a" and "d" here).
    expect(formatDate(date, 'today', true)).toBe('to4PMy');
    expect(formatDate(date, "'today' yyyy", true)).toBe('today 2026');
    // Single h, m, s and S are not tokens; neither is yyy (yy then a literal y).
    expect(formatDate(date, 'h m s S yyy', true)).toBe('h m s S 26y');
    // '' is an apostrophe; a lone ' is kept.
    expect(formatDate(date, "yyyy''MM", true)).toBe("2026'03");
    expect(formatDate(date, "O'Neil", true)).toBe("O'Neil");
  });
});
