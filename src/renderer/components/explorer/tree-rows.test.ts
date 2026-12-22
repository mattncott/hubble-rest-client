import { describe, expect, it } from 'vitest';
import { makeFolder, makeProject, makeRequest } from '../../../../test/support/builders';
import { buildTreeRows } from './tree-rows';

const projects = [
  makeProject({
    id: 'p1',
    name: 'Shop',
    items: [
      makeFolder(
        [
          makeRequest({ id: 'r1', name: 'List orders', method: 'GET', url: '{{base}}/orders' }),
          makeFolder([], { id: 'empty', name: 'Empty' }),
        ],
        { id: 'f1', name: 'Orders' },
      ),
      makeRequest({ id: 'r2', name: 'Health', url: '/health' }),
    ],
  }),
  makeProject({ id: 'p2', name: 'Admin', items: [] }),
];
const summary = (rows: ReturnType<typeof buildTreeRows>) =>
  rows.map((r) => `${'  '.repeat(r.depth)}${r.kind}:${r.id}${r.expanded ? '+' : ''}`);

describe('buildTreeRows', () => {
  it('shows only project rows when nothing is expanded', () => {
    expect(summary(buildTreeRows(projects, {}, ''))).toEqual(['project:p1', 'project:p2']);
  });

  it('walks into expanded projects and folders, with parents and depth', () => {
    const rows = buildTreeRows(projects, { p1: true, f1: true }, '');
    expect(summary(rows)).toEqual([
      'project:p1+',
      '  folder:f1+',
      '    request:r1',
      '    folder:empty',
      '  request:r2',
      'project:p2',
    ]);
    expect(rows[2]).toMatchObject({
      parentId: 'f1',
      projectId: 'p1',
      method: 'GET',
      hasChildren: false,
    });
    expect(rows[1]).toMatchObject({ parentId: null, hasChildren: true });
    expect(rows[3]?.hasChildren).toBe(false);
    expect(rows[5]?.hasChildren).toBe(false);
  });

  it('filters by request name or URL, showing ancestors expanded', () => {
    expect(summary(buildTreeRows(projects, {}, '  ORDERS '))).toEqual([
      'project:p1+',
      '  folder:f1+',
      '    request:r1',
    ]);
    expect(summary(buildTreeRows(projects, {}, 'nothing-matches'))).toEqual([]);
    expect(summary(buildTreeRows(projects, {}, 'list'))).toEqual([
      'project:p1+',
      '  folder:f1+',
      '    request:r1',
    ]);
    expect(summary(buildTreeRows(projects, {}, '/health'))).toEqual([
      'project:p1+',
      '  request:r2',
    ]);
  });

  it('matches folder and project names', () => {
    expect(summary(buildTreeRows(projects, {}, 'empty'))).toEqual([
      'project:p1+',
      '  folder:f1+',
      '    folder:empty+',
    ]);
    expect(summary(buildTreeRows(projects, {}, 'admin'))).toEqual(['project:p2+']);
  });

  it('finds a URL with an inline tag by the words the tag shows', () => {
    const items = [
      makeRequest({ id: 'src', name: 'Create' }),
      makeRequest({ id: 'use', name: 'Use', url: '/{{$response requestId:src path:%24.id}}' }),
    ];
    const tree = [makeProject({ id: 'p', items })];
    expect(summary(buildTreeRows(tree, {}, 'create → $.id'))).toEqual([
      'project:p+',
      '  request:use',
    ]);
    expect(buildTreeRows(tree, {}, 'requestId')).toEqual([]);
  });
});
