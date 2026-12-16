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
  variableSchema,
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

describe('variableSchema', () => {
  const response = {
    kind: 'response',
    requestId: 'req-1',
    from: 'body',
    path: '$.id',
    policy: 'expired',
    maxAge: 5,
    maxAgeUnit: 'minutes',
  } as const;
  const base = { key: 'k', value: '', secret: false, enabled: true };

  it('accepts static, generated and from-response variables unchanged', () => {
    for (const v of [
      base,
      { ...base, source: { kind: 'generated', generator: 'uuid' } },
      {
        ...base,
        source: {
          kind: 'generated',
          generator: 'datetime',
          format: 'yyyy',
          utc: false,
          offset: -2,
          offsetUnit: 'hours',
        },
      },
      { ...base, source: response },
      { ...base, source: { ...response, requestId: '' } },
    ]) {
      expect(variableSchema.parse(v)).toEqual(v);
    }
  });

  it.each([
    ['an unknown kind', { kind: 'script' }],
    ['an unknown generator', { kind: 'generated', generator: 'faker' }],
    ['a fractional bound', { kind: 'generated', generator: 'integer', min: 1.5 }],
    ['a huge bound', { kind: 'generated', generator: 'integer', max: 1e15 }],
    ['a source id outside the id pattern', { ...response, requestId: '../x' }],
    ['an unknown policy', { ...response, policy: 'sometimes' }],
    ['a negative max age', { ...response, maxAge: -1 }],
  ])('rejects %s', (_label, source) => {
    expect(variableSchema.safeParse({ ...base, source }).success).toBe(false);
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

  it('validates vars:test: project id, variable and source; strips extra fields', () => {
    const schema = ipcArgSchemas['vars:test'];
    const response = {
      kind: 'response',
      requestId: 'req-1',
      from: 'body',
      path: '$',
      policy: 'always',
      maxAge: 0,
      maxAgeUnit: 'seconds',
    };
    const v = { key: 'k', value: '', secret: true, enabled: true };
    const generated = { ...v, source: { kind: 'generated', generator: 'uuid' } };
    expect(schema.parse([{ projectId: null, variable: generated }])).toEqual([
      { projectId: null, variable: generated },
    ]);
    expect(schema.safeParse([{ projectId: 'p1', variable: v }]).success).toBe(true);
    for (const bad of [
      { projectId: '../p', variable: v },
      { projectId: undefined, variable: v },
      { projectId: null, variable: { ...v, source: { ...response, requestId: 'a/b' } } },
      { projectId: null, variable: { ...v, source: { ...response, requestId: 'x'.repeat(101) } } },
      { projectId: null, variable: { ...v, source: { kind: 'generated', generator: 'eval' } } },
      { projectId: null, variable: { ...v, source: { ...response, from: 'cookie' } } },
      { projectId: null, variable: { ...v, source: { ...response, maxAge: 1.5 } } },
      { projectId: null, variable: { ...v, source: { ...response, path: 'x'.repeat(1001) } } },
      { projectId: null, variable: { ...v, source: { kind: 'generated' } } },
      { projectId: null, variable: { ...v, source: null } },
    ]) {
      expect(schema.safeParse([bad]).success).toBe(false);
    }
    expect(schema.safeParse([{ projectId: null, variable: v }, 'extra']).success).toBe(false);
    // Unknown fields (including another kind's) are dropped, not passed to main.
    const [parsed] = schema.parse([
      {
        projectId: null,
        variable: {
          ...v,
          evil: 1,
          source: { kind: 'generated', generator: 'uuid', requestId: 'r', script: 'x' },
        },
        extra: true,
      },
    ]);
    expect(parsed).toEqual({ projectId: null, variable: generated });
  });

  it('only allows the two import conflict modes', () => {
    const schema = ipcArgSchemas['io:import'];
    expect(schema.safeParse([{ text: '{}', onConflict: 'copy' }]).success).toBe(true);
    expect(schema.safeParse([{ text: '{}', onConflict: 'merge' }]).success).toBe(false);
  });
});
