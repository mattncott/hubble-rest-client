import { describe, expect, it } from 'vitest';
import { variable } from '../../test/support/builders';
import { MAX_VARIABLE_DEPTH } from './constants';
import {
  collectDynamic,
  listVariables,
  lookupVariable,
  resolveTemplate,
  type VariableScope,
} from './variables';

const project: VariableScope = {
  name: 'Project',
  variables: [variable('host', 'project.example'), variable('off', 'x', { enabled: false })],
};
const env: VariableScope = {
  name: 'Dev',
  variables: [
    variable('host', 'env.example'),
    variable('token', 'abc', { secret: true }),
    variable('off', 'from-env'),
  ],
};

describe('lookupVariable', () => {
  it('gives project variables priority over the environment', () => {
    expect(lookupVariable('host', [project, env])).toEqual({
      value: 'project.example',
      scope: 'Project',
      secret: false,
    });
  });

  it('skips disabled variables and falls through to the next scope', () => {
    expect(lookupVariable('off', [project, env])?.value).toBe('from-env');
  });

  it('reports the scope and the secret flag', () => {
    expect(lookupVariable('token', [project, env])).toEqual({
      value: 'abc',
      scope: 'Dev',
      secret: true,
    });
  });

  it('returns undefined when no scope has the name', () => {
    expect(lookupVariable('missing', [project, env])).toBeUndefined();
  });
});

describe('resolveTemplate', () => {
  it('substitutes every occurrence and trims whitespace inside the braces', () => {
    expect(resolveTemplate('https://{{host}}/a/{{ host }}', [project])).toBe(
      'https://project.example/a/project.example',
    );
  });

  it('resolves variables that reference other variables', () => {
    const scopes = [
      { name: 'P', variables: [variable('url', '{{scheme}}://{{host}}')] },
      { name: 'E', variables: [variable('scheme', 'https'), variable('host', 'nested.example')] },
    ];
    expect(resolveTemplate('{{url}}/x', scopes)).toBe('https://nested.example/x');
  });

  it('leaves unknown variables as-is and reports them', () => {
    const unresolved = new Set<string>();
    expect(resolveTemplate('{{host}}/{{nope}}/{{$guid}}', [project], unresolved)).toBe(
      'project.example/{{nope}}/{{$guid}}',
    );
    expect([...unresolved]).toEqual(['nope', '$guid']);
  });

  it('stops a reference cycle at the depth limit and reports it as unresolved', () => {
    const scopes = [{ name: 'P', variables: [variable('a', '{{b}}'), variable('b', '{{a}}')] }];
    const unresolved = new Set<string>();
    const result = resolveTemplate('{{a}}', scopes, unresolved);
    expect(result).toMatch(/^\{\{[ab]\}\}$/);
    expect(unresolved.size).toBeGreaterThan(0);
  });

  it('resolves a chain exactly as deep as the limit but not one deeper', () => {
    const chain = (length: number): VariableScope[] => [
      {
        name: 'P',
        variables: Array.from({ length }, (_, i) =>
          variable(`v${i}`, i === length - 1 ? 'end' : `{{v${i + 1}}}`),
        ),
      },
    ];
    expect(resolveTemplate('{{v0}}', chain(MAX_VARIABLE_DEPTH))).toBe('end');
    expect(resolveTemplate('{{v0}}', chain(MAX_VARIABLE_DEPTH + 1))).toBe(
      `{{v${MAX_VARIABLE_DEPTH}}}`,
    );
  });

  it('ignores text that is not a variable', () => {
    expect(resolveTemplate('{{}} {{ }} {single} {{a{b}}', [project])).toBe(
      '{{}} {{ }} {single} {{a{b}}',
    );
  });
});

describe('listVariables', () => {
  it('lists each enabled name once, with the first scope winning', () => {
    expect(listVariables([project, env])).toEqual([
      { key: 'host', value: 'project.example', scope: 'Project', secret: false },
      { key: 'token', value: 'abc', scope: 'Dev', secret: true },
      { key: 'off', value: 'from-env', scope: 'Dev', secret: false },
    ]);
  });

  it('skips variables with an empty name', () => {
    expect(listVariables([{ name: 'P', variables: [variable('', 'x')] }])).toEqual([]);
  });
});

describe('dynamic variables', () => {
  const uuid = { kind: 'generated', generator: 'uuid' } as const;
  const scopes: VariableScope[] = [
    {
      name: 'Project',
      variables: [
        variable('id', 'unused', { source: uuid }),
        variable('auth', 'Bearer {{id}}-{{plain}}'),
        variable('plain', 'p'),
        variable('loop', '{{loop}}'),
      ],
    },
    { name: 'Dev', variables: [variable('id', 'env'), variable('when', '', { source: uuid })] },
  ];

  it('uses the given values as-is, and leaves dynamic variables without one unresolved', () => {
    const unresolved = new Set<string>();
    const values = new Map([['id', '{{plain}}']]);
    expect(resolveTemplate('{{auth}} {{when}}', scopes, unresolved, values)).toBe(
      'Bearer {{plain}}-p {{when}}',
    );
    expect([...unresolved]).toEqual(['when']);
  });

  it('collects the dynamic variables used directly or through static ones', () => {
    const used = collectDynamic(['{{auth}}', '{{auth}} {{loop}} {{nope}}'], scopes);
    expect([...used.keys()]).toEqual(['id']);
    expect(used.get('id')?.scope.name).toBe('Project');
  });

  it('reports the source in lookups and listings', () => {
    expect(lookupVariable('id', scopes)).toEqual({
      value: 'unused',
      scope: 'Project',
      secret: false,
      source: uuid,
    });
    expect(listVariables(scopes).find((v) => v.key === 'when')?.source).toEqual(uuid);
  });

  it('collects dynamic variables exactly as deep as resolveTemplate resolves them', () => {
    const chain = (length: number): VariableScope[] => [
      {
        name: 'P',
        variables: Array.from({ length }, (_, i) =>
          i === length - 1
            ? variable(`v${i}`, '', { source: uuid })
            : variable(`v${i}`, `{{v${i + 1}}}`),
        ),
      },
    ];
    expect([...collectDynamic(['{{v0}}'], chain(MAX_VARIABLE_DEPTH)).keys()]).toEqual([
      `v${MAX_VARIABLE_DEPTH - 1}`,
    ]);
    expect(collectDynamic(['{{v0}}'], chain(MAX_VARIABLE_DEPTH + 1)).size).toBe(0);
  });
});
