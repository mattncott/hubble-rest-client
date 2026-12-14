/** Small builders for valid model objects; override only what a test cares about. */
import type {
  Environment,
  Folder,
  Project,
  RequestDefinition,
  TreeItem,
  Variable,
} from '../../src/shared/models';

let counter = 0;
const nextId = (prefix: string): string => `${prefix}-${++counter}`;

export function makeRequest(overrides: Partial<RequestDefinition> = {}): RequestDefinition {
  return {
    kind: 'request',
    id: nextId('req'),
    name: 'Request',
    method: 'GET',
    url: 'http://localhost/',
    params: [],
    headers: [],
    auth: { type: 'none' },
    body: { type: 'none' },
    ...overrides,
  };
}

export function makeFolder(items: TreeItem[] = [], overrides: Partial<Folder> = {}): Folder {
  return { kind: 'folder', id: nextId('folder'), name: 'Folder', items, ...overrides };
}

export function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: nextId('project'),
    name: 'Project',
    variables: [],
    items: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function makeEnvironment(overrides: Partial<Environment> = {}): Environment {
  return { id: nextId('env'), name: 'Environment', variables: [], ...overrides };
}

export function variable(key: string, value: string, extra: Partial<Variable> = {}): Variable {
  return { key, value, secret: false, enabled: true, ...extra };
}
