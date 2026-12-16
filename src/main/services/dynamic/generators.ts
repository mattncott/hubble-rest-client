/** Random values for generated variables. Crypto randomness only; small built-in word lists. */
import { randomInt, randomUUID } from 'node:crypto';
import { DEFAULT_INTEGER_RANGE } from '../../../shared/dynamic';
import type { GeneratedSource, OffsetUnit } from '../../../shared/models';

const FIRST_NAMES = [
  'Ada',
  'Alan',
  'Amara',
  'Ben',
  'Chloe',
  'Daniel',
  'Elena',
  'Farah',
  'George',
  'Hana',
  'Isaac',
  'Jade',
  'Kenji',
  'Leila',
  'Marco',
  'Nina',
  'Omar',
  'Priya',
  'Quinn',
  'Rosa',
  'Sam',
  'Tara',
  'Umar',
  'Vera',
  'Will',
  'Yara',
  'Zoe',
];
const LAST_NAMES = [
  'Adams',
  'Baker',
  'Chen',
  'Diaz',
  'Evans',
  'Fischer',
  'Garcia',
  'Hughes',
  'Ito',
  'Jones',
  'Khan',
  'Lopez',
  'Martin',
  'Novak',
  'Okafor',
  'Patel',
  'Quiroga',
  'Rossi',
  'Smith',
  'Taylor',
  'Ueda',
  'Valdez',
  'Walker',
  'Young',
  'Zhang',
];
const STREETS = [
  'High Street',
  'Station Road',
  'Main Street',
  'Church Lane',
  'Park Avenue',
  'Mill Road',
  'Oak Drive',
  'Elm Street',
  'Victoria Road',
  'Maple Avenue',
  'King Street',
  'Bridge Road',
];
const CITIES = [
  'Springfield',
  'Riverton',
  'Lakeside',
  'Fairview',
  'Kingsport',
  'Ashford',
  'Millbrook',
  'Brookfield',
  'Westport',
  'Oakham',
  'Northwood',
  'Greenville',
];
const COUNTRIES = [
  'United Kingdom',
  'United States',
  'Canada',
  'Australia',
  'Germany',
  'France',
  'Spain',
  'Italy',
  'Japan',
  'Brazil',
  'India',
  'Netherlands',
  'Sweden',
  'Ireland',
  'New Zealand',
];
const COMPANY_WORDS = [
  'Acme',
  'Globex',
  'Initech',
  'Umbrella',
  'Stark',
  'Wayne',
  'Hooli',
  'Vandelay',
  'Soylent',
  'Cyberdyne',
  'Tyrell',
  'Wonka',
  'Aperture',
  'Massive',
  'Pied Piper',
];
const COMPANY_SUFFIXES = ['Ltd', 'Inc', 'LLC', 'Group', 'Holdings', 'Labs', 'Systems'];
const LOREM = (
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut ' +
  'labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris ' +
  'nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse'
).split(' ');

const pick = <T>(list: readonly T[]): T => list[randomInt(list.length)] as T;
const digits = (n: number): string => String(randomInt(10 ** n)).padStart(n, '0');

const UNIT_MS: Record<OffsetUnit, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};

/** A fresh value for a generated variable. `now` is injectable for tests. */
export function generate(source: GeneratedSource, now = new Date()): string {
  switch (source.generator) {
    case 'uuid':
      return randomUUID();
    case 'datetime': {
      const utc = source.utc ?? true;
      const unit = source.offsetUnit ?? 'seconds';
      const offset = source.offset ?? 0;
      const at = new Date(now.getTime() + offset * UNIT_MS[unit]);
      // Local days are calendar days: the same wall-clock time even across a DST change.
      if (!utc && unit === 'days') at.setTime(new Date(now).setDate(now.getDate() + offset));
      if (Number.isNaN(at.getTime())) throw new Error('the date offset is out of range');
      return formatDate(at, source.format ?? '', utc);
    }
    case 'timestamp':
      return String(Math.floor(now.getTime() / 1000));
    case 'timestampMs':
      return String(now.getTime());
    case 'firstName':
      return pick(FIRST_NAMES);
    case 'lastName':
      return pick(LAST_NAMES);
    case 'fullName':
      return `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`;
    case 'email':
      return `${pick(FIRST_NAMES)}.${pick(LAST_NAMES)}${digits(2)}@example.com`.toLowerCase();
    case 'phone':
      return `+1-555-${digits(3)}-${digits(4)}`;
    case 'street':
      return `${randomInt(1, 1000)} ${pick(STREETS)}`;
    case 'city':
      return pick(CITIES);
    case 'postcode':
      return digits(5);
    case 'country':
      return pick(COUNTRIES);
    case 'address':
      return `${randomInt(1, 1000)} ${pick(STREETS)}, ${pick(CITIES)} ${digits(5)}, ${pick(COUNTRIES)}`;
    case 'company':
      return `${pick(COMPANY_WORDS)} ${pick(COMPANY_SUFFIXES)}`;
    case 'integer': {
      const { min = DEFAULT_INTEGER_RANGE.min, max = DEFAULT_INTEGER_RANGE.max } = source;
      const [lo, hi] = min <= max ? [min, max] : [max, min];
      return String(randomInt(lo, hi + 1));
    }
    case 'boolean':
      return String(randomInt(2) === 1);
    case 'word':
      return pick(LOREM);
    case 'sentence': {
      const words = Array.from({ length: randomInt(6, 13) }, () => pick(LOREM)).join(' ');
      return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
    }
  }
}

const TOKENS = /yyyy|yy|MM|M|dd|d|HH|H|hh|mm|ss|SSS|a|'[^']*'/g;

/**
 * Formats with simple tokens: yyyy yy MM M dd d HH H hh mm ss SSS a; anything else is literal
 * ('quoted' text too, for letters that are tokens; '' for a quote). An empty format gives ISO 8601.
 */
export function formatDate(date: Date, format: string, utc: boolean): string {
  const get = utc
    ? {
        y: date.getUTCFullYear(),
        M: date.getUTCMonth() + 1,
        d: date.getUTCDate(),
        H: date.getUTCHours(),
        m: date.getUTCMinutes(),
        s: date.getUTCSeconds(),
        S: date.getUTCMilliseconds(),
      }
    : {
        y: date.getFullYear(),
        M: date.getMonth() + 1,
        d: date.getDate(),
        H: date.getHours(),
        m: date.getMinutes(),
        s: date.getSeconds(),
        S: date.getMilliseconds(),
      };
  if (format === '') {
    if (utc) return date.toISOString();
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const abs = Math.abs(offset);
    const zone = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
    return `${formatDate(date, "yyyy-MM-dd'T'HH:mm:ss.SSS", false)}${zone}`;
  }
  return format.replace(TOKENS, (token) => {
    switch (token) {
      case 'yyyy':
        return String(get.y).padStart(4, '0');
      case 'yy':
        return pad(get.y % 100);
      case 'MM':
        return pad(get.M);
      case 'M':
        return String(get.M);
      case 'dd':
        return pad(get.d);
      case 'd':
        return String(get.d);
      case 'HH':
        return pad(get.H);
      case 'H':
        return String(get.H);
      case 'hh':
        return pad(get.H % 12 || 12);
      case 'mm':
        return pad(get.m);
      case 'ss':
        return pad(get.s);
      case 'SSS':
        return String(get.S).padStart(3, '0');
      case 'a':
        return get.H < 12 ? 'AM' : 'PM';
      default:
        return token === "''" ? "'" : token.slice(1, -1); // 'quoted literal'; '' is a quote
    }
  });
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
