# UI Design

The main window has a three-pane layout: explorer, request and response. It uses Hubble's own identity: an indigo-to-cyan "nebula" accent and a deep-space neutral palette. The overall feel is a dense developer tool, with no decoration.

See [mockup.html](mockup.html) for the rendered look.

## 1. Window layout

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ TITLE BAR  ◉ Hubble        [ 🔍 Search…            Ctrl+P ]          ─ □ ✕   │ 40px
├──┬─────────────────────┬──────────────────────────────┬────────────────────────┤
│  │ EXPLORER HEADER     │ TAB STRIP  [POST Create…✕][GET List…✕][+]            │ 36px
│A │ ◐ Env: Production ▾ ├──────────────────────────────┬────────────────────────┤
│C │ [Filter…      ][+]  │ [POST▾][{{base_url}}/users ][Send▾]│ 201 Created 431ms 418B│ 48px
│T │                     ├──────────────────────────────┼────────────────────────┤
│I │ ▾ 📁 Payments API   │ Params Body● Auth● Headers 3 │ Preview Headers 35     │ 36px
│V │   ▾ 📁 Customers    ├──────────────────────────────┼────────────────────────┤
│I │      GET  List      │                              │                        │
│T │      POST Create  ◀ │  JSON ▾                      │  1 {                   │
│Y │   ▸ 📁 Invoices     │  1 {                         │  2   "id": "1977…",    │
│  │ ▸ 📁 Konnect        │  2   "name": "API Product",  │  3   "name": "…"       │
│B │                     │  …  (CodeMirror)             │  …  (read-only CM)     │
│A │                     │                              │                        │
│R │                     │                              │                        │
├──┴─────────────────────┴──────────────────────────────┴────────────────────────┤
│ STATUS BAR  ● Ready · v1.0.0 · Update available ↻                     Settings │ 24px
└───────────────────────────────────────────────────────────────────────────────┘
  48px      260px (resizable 200–480)   flex 1 (split ratio persisted)   flex 1
```

- **Activity bar (48px):** Home/workspace, Environments, Import/Export, with Settings pinned to the bottom. It's kept slim so more views can be added later, such as History.
- **Explorer:** the environment picker sits at the top, because the environment is global and interchangeable, so it belongs above the tree rather than inside a project. Below it are the filter box and a **+** menu (New Project / Folder / Request / Import).
- **Request pane:** a tab strip, then the URL bar row, then sub-tabs (Params, Body, Auth, Headers, Docs), then the editor.
- **Response pane:** a status row (status pill, time, size), then sub-tabs (Preview, Headers, Raw), then a read-only viewer.
- All splitters are draggable, and their sizes persist in `settings.json`.
- Below 1100px window width, the request and response panes stack vertically.

## 2. Components

| Component | Behaviour |
|---|---|
| **Method badge** | Bold monospace label in the method's colour (§4). The same badge appears in the tree, the tabs and the URL bar dropdown. |
| **URL bar** | Single-line CodeMirror with `{{var}}` highlighting and autocomplete (typing `{{` lists variables, showing their scope). Pasting a URL with a query string fills Params. **Enter** sends. |
| **Send button** | Accent gradient. Shows **Cancel** while a request is in flight. The split ▾ offers *Send and copy as cURL* (v1.1). |
| **Key-value table** | Columns: enable checkbox, key, value, description, delete. A blank trailing row adds a new entry. Rows can be dragged to reorder. Used for Params, Headers, form-urlencoded fields and variables. |
| **Body tab** | A type dropdown (None / JSON / Form URL Encoded) above either the editor or a key-value table. JSON gets linting and **Beautify** (Ctrl+Shift+F). An `unsupported` body shows a notice and is read-only. |
| **Auth tab** | A type dropdown (None / Bearer Token), then token and prefix inputs (prefix defaults to `Bearer`). The token can be shown or hidden. |
| **Tab indicators** | A green dot means the tab has content. A number badge shows how many headers are enabled. |
| **Status pill** | 2xx green, 3xx blue, 4xx amber, 5xx red, network error grey with the error message. |
| **Response preview** | JSON is pretty-printed with folding. Other text is shown raw. Images are shown inline. Binary content shows the size and a *Save to file* button. |
| **Response headers** | Two-column table that can be copied. |
| **Tree item** | Context menu: Rename (F2), Duplicate, Delete, New Request / Folder (on folders), Export (on projects). Items can be dragged between folders and projects. Double-click opens a pinned tab, single-click opens a preview tab. |
| **Environment manager** | A modal. The left side lists environments (plus "Project variables" for the current project). The right side is a variables table with a *secret* toggle that masks values. |
| **Import dialog** | Drop zone or file picker. It auto-detects Hubble, Postman collection or Postman environment files, then shows a summary and warnings. |
| **Toasts** | Bottom-right corner, auto-dismiss after 5 seconds. Used for updates, import results and errors. |

## 3. Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+Enter | Send request |
| Ctrl+S | Save request (changes also autosave after 500 ms) |
| Ctrl+N | New request in the current folder |
| Ctrl+W | Close tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Cycle tabs |
| Ctrl+P | Quick search across requests |
| Ctrl+E | Open the environment picker |
| Ctrl+L | Focus the URL bar |
| Ctrl+Shift+F | Beautify JSON body |
| F2 | Rename selected tree item |

## 4. Theming system

A theme is a flat JSON map of **semantic tokens**. At startup the renderer writes each token as a CSS custom property on `:root`. Components only ever use `var(--token)`, never a raw hex value. To add a light theme later, drop in another JSON file and add it to the Settings picker. No component code changes.

```ts
// src/renderer/themes/tokens.ts  (the contract — every theme must define all keys)
export const TOKENS = [
  'bg-app','bg-surface','bg-surface-2','bg-elevated','bg-input','bg-hover','bg-selected',
  'border','border-strong','focus-ring',
  'text','text-muted','text-faint','text-on-accent',
  'accent','accent-2','accent-hover',
  'method-get','method-post','method-put','method-patch','method-delete','method-head','method-options',
  'status-2xx','status-3xx','status-4xx','status-5xx','status-error',
  'syntax-key','syntax-string','syntax-number','syntax-bool','syntax-null','syntax-punct','syntax-var','syntax-var-missing',
  'font-ui','font-mono','radius','radius-sm',
] as const;
```

### Hubble Dark (`hubble-dark.json`)

| Token | Value | Use |
|---|---|---|
| bg-app | `#0E1018` | Title bar, activity bar |
| bg-surface | `#151823` | Explorer, panes |
| bg-surface-2 | `#1B1F2D` | Tab strip, toolbar rows |
| bg-elevated | `#222738` | Menus, modals, autocomplete |
| bg-input | `#11141D` | Inputs, editors |
| bg-hover | `#252A3C` | Row hover |
| bg-selected | `#2C3250` | Selected tree row / active tab |
| border | `#262B3B` | Dividers |
| border-strong | `#363D54` | Input borders |
| focus-ring | `#7C83FF` | Focus outline |
| text | `#E4E7F2` | Primary text |
| text-muted | `#9AA1B9` | Secondary text |
| text-faint | `#626A85` | Line numbers, placeholders |
| text-on-accent | `#FFFFFF` | |
| accent | `#6E6BFF` | Send button, active indicators |
| accent-2 | `#3EC6E0` | Gradient end, links |
| accent-hover | `#8582FF` | |
| method-get | `#7C83FF` | |
| method-post | `#3DD68C` | |
| method-put | `#F2A33A` | |
| method-patch | `#C9B458` | |
| method-delete | `#F2555A` | |
| method-head / options | `#9AA1B9` / `#C77DFF` | |
| status-2xx / 3xx / 4xx / 5xx / error | `#2FB872` / `#4C9AFF` / `#E8A53A` / `#E5484D` / `#6B7280` | |
| syntax-key / string / number | `#8FB7FF` / `#E6D58A` / `#F29E6B` | |
| syntax-bool / null / punct | `#C792EA` / `#C792EA` / `#9AA1B9` | |
| syntax-var / var-missing | `#3EC6E0` (pill bg 15%) / `#F2555A` | |
| font-ui | `"Inter", "Segoe UI", system-ui, sans-serif` | 13px base |
| font-mono | `"JetBrains Mono", "Cascadia Code", Consolas, monospace` | 12.5px |
| radius / radius-sm | `6px` / `4px` | |

Fonts (Inter and JetBrains Mono, both under the SIL OFL licence) are bundled with the app, so they don't depend on what's installed.

Contrast: `text` on `bg-surface` is about 13:1 and `text-muted` on `bg-surface` is about 6.5:1, both above WCAG AA. Every method and status colour reaches at least 4.5:1 on `bg-surface`.

## 5. Accessibility basics

- Every control can be reached by keyboard, with a visible `focus-ring`.
- The tree uses the ARIA `tree` / `treeitem` pattern (arrow keys expand and collapse).
- The status is announced through `aria-live="polite"` when a response arrives.
- Colour is never the only signal: method badges have text and status pills include the code.

## 6. Branding

- Name: **Hubble Rest Client**. Logo: a ringed orb (an indigo-to-cyan gradient circle with an orbit ellipse), drawn as SVG in the mockup.
- No Insomnia or Kong logos, names or assets. Only the layout idea is shared.
