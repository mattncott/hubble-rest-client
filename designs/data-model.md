# Data Model

## 1. Entities (`src/shared/models.ts`)

```ts
type Id = string; // crypto.randomUUID()

interface Project {
  id: Id;
  name: string;
  variables: Variable[];          // project-level overrides (optional)
  items: TreeItem[];              // ordered children
  createdAt: string; updatedAt: string;
}

type TreeItem = Folder | RequestDefinition;

interface Folder {
  kind: 'folder';
  id: Id;
  name: string;
  items: TreeItem[];              // nested folders allowed, any depth
}

type HttpMethod = 'GET'|'POST'|'PUT'|'PATCH'|'DELETE'|'HEAD'|'OPTIONS';

interface RequestDefinition {
  kind: 'request';
  id: Id;
  name: string;
  method: HttpMethod | string;    // custom verbs allowed
  url: string;                    // may contain {{vars}}; query lives in params
  params: KeyValue[];             // query string, synced with URL bar
  headers: KeyValue[];
  auth: { type: 'none' } | { type: 'bearer'; token: string; prefix?: string };
  body:
    | { type: 'none' }
    | { type: 'json'; text: string }
    | { type: 'form-urlencoded'; fields: KeyValue[] }
    | { type: 'unsupported'; original: unknown }; // kept from imports, round-trips to Postman
  docs?: string;                  // markdown description
}

interface KeyValue { key: string; value: string; enabled: boolean; description?: string }

interface Variable { key: string; value: string; secret: boolean; enabled: boolean }

interface Environment {
  id: Id;
  name: string;
  color?: string;                 // dot shown in env picker
  variables: Variable[];
}

interface Settings {
  activeEnvironmentId: Id | null;   // global, applies to all projects
  themeId: string;                  // 'hubble-dark'
  requestTimeoutMs: number;         // default 30000
  autoUpdate: boolean;
  openTabs: { requestId: Id; projectId: Id }[];
  activeTabRequestId: Id | null;
  sidebarWidth: number; requestPaneRatio: number;
}
```

Responses are **not persisted** in v1. The last response per tab stays in memory only.
ponytail: add a response history store if users ask for it.

## 2. Environment model

- **Global environments** live in `environments.json`. Exactly one environment (or none) is active, chosen in the env picker. Switching it never changes the requests themselves, only what `{{vars}}` resolve to.
- **Project variables** are an optional table on each project. They are edited via *Project → Variables*.

## 3. Variable resolution

Syntax: `{{name}}`. Whitespace inside the braces is trimmed. Lookup order (first match wins):

1. Project variables (enabled)
2. Active global environment variables (enabled)
3. Not found: the text is left as `{{name}}`, highlighted red in the editor and listed as a warning on send

Variables can reference other variables, resolved recursively up to a depth of 10 (this guards against cycles).
Resolution applies to: URL, params, headers, bearer token, JSON body text and form field values.
In the editor, hovering a `{{var}}` shows its resolved value and which scope it came from.

> Project variables take priority over global ones. This mirrors Postman's *collection* vs *environment* split but makes the project the stronger override. Postman itself is the reverse: there, environment beats collection. **On import we keep values in their original scope.** Only the override order differs. Flag this if you'd rather match Postman.

## 4. Hubble export format (`.hubble.json`)

```json
{
  "format": "hubble-rest-client",
  "formatVersion": 1,
  "exportedAt": "2026-12-14T10:00:00Z",
  "appVersion": "1.0.0",
  "projects": [ /* Project[] */ ],
  "environments": [ /* Environment[] */ ]
}
```

- **Export everything** writes all projects and all environments. *Export project* writes one project and no environments.
- Secret values are **excluded by default** and written as `""`. A checkbox in the export dialog allows including them, with a warning.
- Import merges by `id`. If an ID already exists, the user chooses *Replace* or *Import as copy* (which assigns new IDs).

## 5. Postman mapping (Collection v2.1)

### Import

| Postman | Hubble |
|---|---|
| Collection | Project |
| `item` with `item[]` | Folder (recursive) |
| `item` with `request` | RequestDefinition |
| `request.url.raw` / object | `url` (raw without query) + `params` from `url.query` |
| `request.header[]` (`disabled`) | `headers` (`enabled = !disabled`) |
| `body.mode = raw`, `options.raw.language = json` | `json` |
| `body.mode = raw`, language not JSON | `unsupported` (original kept) |
| `body.mode = urlencoded` | `form-urlencoded` |
| `body.mode = formdata / file / graphql` | `unsupported` (original kept) |
| `auth.type = bearer` (on request, or inherited from a folder or the collection) | `bearer`, with the inherited token copied onto each request |
| `auth.type = noauth` | `none` |
| other auth types (basic, apikey, oauth2…) | `none` + import warning |
| `collection.variable[]` | Project variables |
| `event[]` (pre-request/test scripts) | dropped + import warning |
| `description` | `docs` |
| Postman **environment** file (`values[]`) | Global Environment (`type: secret` → `secret: true`) |

When the import finishes, a summary dialog lists the number of requests imported and every warning, grouped by type.
Postman's `{{var}}` syntax is the same as Hubble's, so no rewriting is needed. Postman dynamic variables (`{{$guid}}`) are left as-is and show as unresolved.

### Export

- **Export to Postman** asks for a target folder and writes one `<project>.postman_collection.json` per project. Each Hubble environment is written as a `<env>.postman_environment.json`.
- Mapping is the reverse of the import table. `unsupported` bodies are written back from `original`, so an import followed by an export loses nothing except scripts and non-bearer auth.

## 6. Converter tests

- Fixture collections in `test/fixtures/postman/`: nested folders, inherited bearer auth, urlencoded, raw JSON, formdata, disabled headers and collection variables.
- Assertions: import works, export → import round-trips to the same model, and the warnings list is correct.
