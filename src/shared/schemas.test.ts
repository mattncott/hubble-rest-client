import { describe, expect, it } from 'vitest';
import { makeEnvironment, makeProject, makeRequest } from '../../test/support/builders';
import { MAX_EXPANDED_IDS } from './constants';
import { CHANNELS } from './ipc-contract';
import { DEFAULT_SETTINGS } from './models';
import {
  environmentSchema,
  ipcArgSchemas,
  projectSchema,
  requestSchema,
  settingsPatchSchema,
  settingsSchema,
} from './schemas';

describe('entity schemas', () => {
  it('accept valid entities unchanged', () => {
    const request = makeRequest({
      method: 'PROPFIND',
      auth: { type: 'bearer', token: 't', prefix: 'Token' },
      body: { type: 'unsupported', original: { mode: 'formdata', formdata: [] } },
      docs: 'notes',
    });
    expect(requestSchema.parse(request)).toEqual(request);
    const project = makeProject({ items: [request] });
    expect(projectSchema.parse(project)).toEqual(project);
    expect(environmentSchema.parse(makeEnvironment({ color: '#a1B2c3' }))).toBeTruthy();
    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it.each([
    ['an id outside the safe alphabet', { id: '../etc/passwd' }],
    ['an empty method', { method: '' }],
    ['a method with spaces', { method: 'GET X' }],
    ['an unknown body type', { body: { type: 'xml' } }],
  ])('rejects a request with %s', (_label, patch) => {
    expect(requestSchema.safeParse({ ...makeRequest(), ...patch }).success).toBe(false);
  });

  it('rejects an environment colour that is not #rrggbb', () => {
    expect(environmentSchema.safeParse(makeEnvironment({ color: 'red' })).success).toBe(false);
  });
});

describe('settingsPatchSchema', () => {
  it('accepts a partial patch', () => {
    expect(settingsPatchSchema.parse({ requestTimeoutMs: 1000 })).toEqual({
      requestTimeoutMs: 1000,
    });
  });

  it('rejects explicit undefined, out-of-range values and main-owned fields', () => {
    expect(settingsPatchSchema.safeParse({ themeId: undefined }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ requestTimeoutMs: -1 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ requestPaneRatio: 1.5 }).success).toBe(false);
    // Unknown keys are stripped, so the renderer cannot set `secretsEncrypted`.
    expect(settingsPatchSchema.parse({ secretsEncrypted: false })).toEqual({});
  });

  it('drops window bounds: main is their only writer', () => {
    const windowBounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
    expect(settingsPatchSchema.parse({ windowBounds, sidebarWidth: 300 })).toEqual({
      sidebarWidth: 300,
    });
  });

  it(`accepts up to ${String(MAX_EXPANDED_IDS)} valid expanded ids, or null`, () => {
    const ids = Array.from({ length: MAX_EXPANDED_IDS + 1 }, (_, i) => `id-${String(i)}`);
    expect(settingsPatchSchema.safeParse({ expandedIds: ids.slice(1) }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ expandedIds: ids }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ expandedIds: null }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ expandedIds: ['ok', '../etc'] }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ expandedIds: [''] }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ expandedIds: 'p1' }).success).toBe(false);
  });
});

describe('ipcArgSchemas', () => {
  it('has a schema for every channel and nothing else', () => {
    expect(Object.keys(ipcArgSchemas).sort()).toEqual([...CHANNELS].sort());
  });

  it('rejects extra arguments on no-argument channels', () => {
    expect(ipcArgSchemas['workspace:list'].safeParse([]).success).toBe(true);
    expect(ipcArgSchemas['workspace:list'].safeParse(['x']).success).toBe(false);
  });

  it('validates saveBody payloads as base64', () => {
    const schema = ipcArgSchemas['http:saveBody'];
    expect(schema.safeParse([{ base64: 'aGk=', fileName: 'a.bin' }]).success).toBe(true);
    expect(schema.safeParse([{ base64: 'not base64!', fileName: 'a.bin' }]).success).toBe(false);
    expect(schema.safeParse([{ base64: 'aGk=', fileName: '' }]).success).toBe(false);
  });

  it('only allows the two import conflict modes', () => {
    const schema = ipcArgSchemas['io:import'];
    expect(schema.safeParse([{ text: '{}', onConflict: 'copy' }]).success).toBe(true);
    expect(schema.safeParse([{ text: '{}', onConflict: 'merge' }]).success).toBe(false);
  });
});
