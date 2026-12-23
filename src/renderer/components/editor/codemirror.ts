/** Shared CodeMirror setup: theme (via CSS variables) and `{{var}}` support. */
import {
  autocompletion,
  completionStatus,
  currentCompletions,
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { linter, type Diagnostic } from '@codemirror/lint';
import {
  Prec,
  Facet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  hoverTooltip,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import {
  listVariables,
  lookupVariable,
  resolveTemplate,
  VARIABLE_PATTERN,
  type VariableScope,
} from '../../../shared/variables';
import { SECRET_MASK } from '../../../shared/constants';
import { GENERATOR_LABELS, sourceSummary } from '../../../shared/dynamic';
import { DEFAULT_RESPONSE_SOURCE, formatTag, parseTag, tagLabel } from '../../../shared/inline';
import { GENERATOR_TYPES, type Id, type VariableSource } from '../../../shared/models';
import { findJsonError } from './json';

/** Dispatch with the current scopes whenever they change (e.g. switching environment). */
export const setVariableScopes = StateEffect.define<VariableScope[]>();

const scopesField = StateField.define<VariableScope[]>({
  create: () => [],
  update: (scopes, tr) => tr.effects.find((e) => e.is(setVariableScopes))?.value ?? scopes,
});

/** Dispatch with the names of the project's requests (by id), which tags show. */
export const setRequestNames = StateEffect.define<Record<Id, string>>();

const namesField = StateField.define<Record<Id, string>>({
  create: () => ({}),
  update: (names, tr) => tr.effects.find((e) => e.is(setRequestNames))?.value ?? names,
});

interface TagRange {
  from: number;
  to: number;
}

/** Opens the settings of the tag at a range (braces included), or closes them with null. */
export const editTag = StateEffect.define<TagRange | null>();

/** The tag whose settings are open. It follows edits around it, and is null once it is gone. */
export const editedTag = StateField.define<TagRange | null>({
  create: () => null,
  update(range, tr) {
    let next = range;
    if (range && tr.docChanged) {
      next = { from: tr.changes.mapPos(range.from, 1), to: tr.changes.mapPos(range.to, -1) };
    }
    next = tr.effects.reduce((r, e) => (e.is(editTag) ? e.value : r), next);
    return next && tagSource(tr.state, next) ? next : null;
  },
});

/** The source of the tag that is exactly the text of `range`, if it is one. */
export function tagSource(state: EditorState, range: TagRange): VariableSource | undefined {
  const text = state.sliceDoc(range.from, range.to);
  const name = /^\{\{([^{}]*)\}\}$/.exec(text)?.[1];
  return name === undefined ? undefined : parseTag(name);
}

/** Writes new settings into the tag being edited; does nothing when that tag is gone. */
export function updateEditedTag(view: EditorView, source: VariableSource): void {
  const range = view.state.field(editedTag);
  if (!range) return;
  const { from, to } = range;
  view.dispatch({
    changes: { from: from + 2, to: to - 2, insert: formatTag(source) },
    userEvent: 'input',
  });
}

/** Set on a field that hides its text (a secret): hovering it shows nothing. */
export const maskedField = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});

const scopesOf = (state: EditorState): VariableScope[] => state.field(scopesField);

/** Hides secrets that a non-secret value references, so hovering never reveals them. */
const maskSecrets = (scopes: VariableScope[]): VariableScope[] =>
  scopes.map((s) => ({
    ...s,
    variables: s.variables.map((v) => (v.secret ? { ...v, value: SECRET_MASK } : v)),
  }));

export const editorTheme = EditorView.theme(
  {
    '&': {
      color: 'var(--text)',
      backgroundColor: 'var(--bg-input)',
      fontSize: '12.5px',
      height: '100%',
    },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
    '.cm-content': { caretColor: 'var(--text)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--bg-selected) !important',
    },
    '.cm-activeLine': { backgroundColor: 'transparent' },
    '.cm-gutters': {
      backgroundColor: 'var(--bg-input)',
      color: 'var(--text-faint)',
      border: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': { minWidth: '32px', paddingRight: '12px' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-muted)' },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--bg-elevated)',
      border: 'none',
      color: 'var(--text-muted)',
    },
    '.cm-tooltip': {
      backgroundColor: 'var(--bg-elevated)',
      border: '1px solid var(--border-strong)',
      borderRadius: 'var(--radius)',
      color: 'var(--text)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      fontFamily: 'var(--font-mono)',
      fontSize: '12px',
      maxHeight: '260px',
    },
    '.cm-tooltip-autocomplete > ul > li': { padding: '4px 8px !important' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--bg-selected)',
      color: 'var(--text)',
    },
    '.cm-completionDetail': { color: 'var(--text-faint)', fontStyle: 'normal', marginLeft: '12px' },
    '.cm-var': {
      color: 'var(--syntax-var)',
      backgroundColor: 'color-mix(in srgb, var(--syntax-var) 15%, transparent)',
      borderRadius: '3px',
    },
    '.cm-var-missing': {
      color: 'var(--syntax-var-missing)',
      backgroundColor: 'color-mix(in srgb, var(--syntax-var-missing) 15%, transparent)',
      borderRadius: '3px',
    },
    '.cm-tag': { padding: '1px 6px', cursor: 'pointer', whiteSpace: 'nowrap' },
    '.cm-tag:hover': { filter: 'brightness(1.2)' },
    // Nested syntax spans (e.g. a JSON string) must not override the variable colour.
    '.cm-var *, .cm-var-missing *': { color: 'inherit' },
    '.cm-var-tooltip': { padding: '6px 10px', fontSize: '12px', maxWidth: '420px' },
    '.cm-var-tooltip small': { display: 'block', color: 'var(--text-faint)', marginTop: '2px' },
    '.cm-diagnostic-error': { borderLeftColor: 'var(--status-5xx)' },
    '.cm-lintRange-error': {
      backgroundImage: 'none',
      textDecoration: 'underline wavy var(--status-5xx)',
    },
  },
  { dark: true },
);

export const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.propertyName, color: 'var(--syntax-key)' },
    { tag: t.string, color: 'var(--syntax-string)' },
    { tag: t.number, color: 'var(--syntax-number)' },
    { tag: t.bool, color: 'var(--syntax-bool)' },
    { tag: t.null, color: 'var(--syntax-null)' },
    { tag: [t.punctuation, t.separator, t.brace, t.squareBracket], color: 'var(--syntax-punct)' },
  ]),
);

/** A tag shown in friendly words, e.g. `Generated ⇒ First name`. */
class TagChip extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly missing: boolean,
  ) {
    super();
  }
  override eq(other: TagChip): boolean {
    return other.label === this.label && other.missing === this.missing;
  }
  override toDOM(): HTMLElement {
    const dom = document.createElement('span');
    dom.className = `cm-tag ${this.missing ? 'cm-var-missing' : 'cm-var'}`;
    dom.textContent = this.label;
    dom.dataset.testid = 'tag-chip';
    return dom;
  }
  override ignoreEvent(): boolean {
    return false; // The editor handles clicks: they place the cursor and open the settings.
  }
}

interface Reference extends TagRange {
  name: string;
  found: ReturnType<typeof lookupVariable>;
  /** Set for a valid inline tag (a variable with exactly the same name wins). */
  tag?: VariableSource;
}

/** Every `{{…}}` between two positions. */
function references(state: EditorState, start: number, end: number): Reference[] {
  const scopes = scopesOf(state);
  return [...state.sliceDoc(start, end).matchAll(VARIABLE_PATTERN)].map((match) => {
    const name = match[1] ?? '';
    const from = start + match.index;
    const found = lookupVariable(name, scopes);
    const tag = found || !name.startsWith('$') ? undefined : parseTag(name);
    return { from, to: from + match[0].length, name, found, ...(tag ? { tag } : {}) };
  });
}

/** The `{{…}}` at a position; between two adjacent ones, `side` picks (after when positive). */
function referenceAt(state: EditorState, pos: number, side = 1): Reference | undefined {
  const line = state.doc.lineAt(pos);
  const touching = references(state, line.from, line.to).filter(
    (r) => r.from <= pos && r.to >= pos,
  );
  return touching.at(side > 0 ? -1 : 0);
}

function openTag(view: EditorView, ref: Reference | undefined): boolean {
  // A masked chip cannot be seen, and its settings would show what it hides.
  if (!ref?.tag || view.state.facet(maskedField)) return false;
  view.dispatch({ effects: editTag.of({ from: ref.from, to: ref.to }) });
  return true;
}

/** The tag the cursor touches, on either side. */
function tagAtCursor(state: EditorState): Reference | undefined {
  const { head } = state.selection.main;
  const after = referenceAt(state, head, 1);
  return after?.tag ? after : referenceAt(state, head, -1);
}

const VARIABLES_SECTION = { name: 'Variables', rank: 0 };
const GENERATED_SECTION = { name: 'Generated (a new value for every use)', rank: 2 };
const RESPONSE_SECTION = { name: 'Request chaining', rank: 1 };

/** The start of a `{{…` that is still open at the cursor. */
const OPEN_REFERENCE = /\{\{[^{}\n]*$/;

/** Whether the dropdown is open or about to open, so Enter is meant for it. */
export function isPickingReference(state: EditorState): boolean {
  if (!OPEN_REFERENCE.test(state.sliceDoc(0, state.selection.main.head))) return false;
  return completionStatus(state) === 'pending' || currentCompletions(state).length > 0;
}

/**
 * How much after the cursor belongs to the `{{…` being completed: the rest of its name and its
 * closing braces. Without those braces the text would lack two, they close JSON objects instead.
 *
 * ponytail: counts braces over the whole text, so unbalanced ones elsewhere (say, inside a JSON
 * string) can keep or drop two braces wrongly; use the JSON syntax tree if that comes up.
 */
function closingLength(state: EditorState, to: number): number {
  const rest = state.sliceDoc(to, state.doc.lineAt(to).to);
  const closing = /^[\w$.-]*\s*\}\}/.exec(rest)?.[0].length ?? 0;
  const count = (brace: string): number => state.doc.toString().split(brace).length - 1;
  return closing > 0 && count('{') - count('}') < 2 ? closing : 0;
}

/** Completes to `{{name}}`, replacing the rest of a reference that is already there. */
function insertReference(name: string, openSettings = false): NonNullable<Completion['apply']> {
  return (view, completion, from, to) => {
    const { state } = view;
    const line = state.doc.lineAt(from);
    const insert = `${name}}}`;
    const end = from + insert.length;
    const start = line.from + state.sliceDoc(line.from, from).lastIndexOf('{{');
    view.dispatch({
      changes: { from, to: to + closingLength(state, to), insert },
      selection: { anchor: end },
      scrollIntoView: true,
      userEvent: 'input.complete',
      annotations: pickedCompletion.of(completion),
      ...(openSettings ? { effects: editTag.of({ from: start, to: end }) } : {}),
    });
  };
}

/** Labels hold the friendly words and the tag's name, so typing either finds the option. */
const TAG_COMPLETIONS: Completion[] = [
  ...GENERATOR_TYPES.map((generator) => ({
    label: `${GENERATOR_LABELS[generator]} $${generator}`,
    displayLabel: GENERATOR_LABELS[generator],
    detail: `$${generator}`,
    section: GENERATED_SECTION,
    apply: insertReference(formatTag({ kind: 'generated', generator })),
  })),
  {
    label: 'From response $response',
    displayLabel: 'From response…',
    detail: 'a value from another request',
    section: RESPONSE_SECTION,
    apply: insertReference(formatTag(DEFAULT_RESPONSE_SOURCE), true),
  },
];

/**
 * `{{var}}` highlighting (red when unresolved), hover with the resolved value and scope,
 * and autocomplete after `{{`. Inline tags show as chips; clicking one, or Alt+Enter next to it,
 * sets `editedTag`. Scopes arrive through `setVariableScopes`, request names `setRequestNames`.
 */
function variableSupport(): Extension {
  const nameOf = (state: EditorState) => (id: Id) => {
    const names = state.field(namesField);
    return Object.hasOwn(names, id) ? names[id] : undefined;
  };
  const decorate = (view: EditorView): { marks: DecorationSet; tags: DecorationSet } => {
    const marks = new RangeSetBuilder<Decoration>();
    const tags = new RangeSetBuilder<Decoration>();
    const { state } = view;
    for (const visible of view.visibleRanges) {
      for (const { from, to, found, tag } of references(state, visible.from, visible.to)) {
        // A chip cannot span lines; a tag that does keeps its text.
        if (tag && state.doc.lineAt(from).to >= to) {
          const missing = tag.kind === 'response' && nameOf(state)(tag.requestId) === undefined;
          const widget = new TagChip(tagLabel(tag, nameOf(state)), missing);
          tags.add(from, to, Decoration.replace({ widget }));
        } else {
          marks.add(from, to, Decoration.mark({ class: found ? 'cm-var' : 'cm-var-missing' }));
        }
      }
    }
    return { marks: marks.finish(), tags: tags.finish() };
  };

  const plugin = ViewPlugin.fromClass(
    class {
      marks: DecorationSet;
      tags: DecorationSet;
      constructor(view: EditorView) {
        ({ marks: this.marks, tags: this.tags } = decorate(view));
      }
      update({ docChanged, viewportChanged, startState, state, view }: ViewUpdate): void {
        if (
          docChanged ||
          viewportChanged ||
          startState.field(scopesField) !== state.field(scopesField) ||
          startState.field(namesField) !== state.field(namesField)
        ) {
          ({ marks: this.marks, tags: this.tags } = decorate(view));
        }
      }
    },
    {
      provide: (p) => [
        EditorView.decorations.of((view) => view.plugin(p)?.marks ?? Decoration.none),
        EditorView.decorations.of((view) => view.plugin(p)?.tags ?? Decoration.none),
        // The cursor, Backspace and Delete take a chip as one unit.
        EditorView.atomicRanges.of((view) => view.plugin(p)?.tags ?? Decoration.none),
      ],
    },
  );

  const hover = hoverTooltip((view, pos, side) => {
    const ref = referenceAt(view.state, pos, side);
    if (!ref || view.state.facet(maskedField)) return null;
    const { from, to, name, found, tag } = ref;
    const scopes = scopesOf(view.state);
    const lines = (): [string, string] => {
      if (tag) {
        const label = tag.kind === 'generated' ? 'Generated' : 'From response';
        const requestName = tag.kind === 'response' ? nameOf(view.state)(tag.requestId) : undefined;
        const use = tag.kind === 'generated' ? 'a new value for every use' : 'this request only';
        return [
          `${label}: ${sourceSummary(tag, requestName)}`,
          `Inline · ${use} · click or Alt+Enter for settings`,
        ];
      }
      if (!found) return [`{{${name}}} is not defined`, 'Unresolved'];
      const scope = `${found.scope}${found.secret ? ' · secret' : ''}`;
      // The scopes carry a dynamic variable's label as its value.
      if (found.source) return [found.value, scope];
      if (found.secret) return [SECRET_MASK, scope];
      return [resolveTemplate(found.value, maskSecrets(scopes)) || '(empty)', scope];
    };
    return {
      pos: from,
      end: to,
      above: true,
      create: () => {
        const dom = document.createElement('div');
        dom.className = 'cm-var-tooltip';
        dom.dataset.testid = 'variable-tooltip';
        const value = document.createElement('div');
        const scope = document.createElement('small');
        [value.textContent, scope.textContent] = lines();
        dom.append(value, scope);
        return { dom };
      },
    };
  });

  const complete = (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(OPEN_REFERENCE);
    if (!before) return null;
    return {
      from: before.from + before.text.search(/[^{\s]|$/),
      options: [
        ...listVariables(scopesOf(context.state)).map((v) => ({
          label: v.key,
          detail: `${v.source ? `${v.value} · ` : ''}${v.scope}${v.secret ? ' · secret' : ''}`,
          type: 'variable',
          section: VARIABLES_SECTION,
          apply: insertReference(v.key),
        })),
        ...TAG_COMPLETIONS,
      ],
      validFor: /^[^{}\n]*$/,
    };
  };

  return [
    scopesField,
    namesField,
    editedTag,
    plugin,
    hover,
    autocompletion({ override: [complete], icons: false }),
    Prec.highest(
      keymap.of([
        {
          key: 'Alt-Enter',
          run: (view) => openTag(view, tagAtCursor(view.state)),
        },
      ]),
    ),
    EditorView.domEventHandlers({
      click: (event, view) => {
        const chip = event.target instanceof Element && event.target.closest('.cm-tag');
        return chip ? openTag(view, referenceAt(view.state, view.posAtDOM(chip))) : false;
      },
    }),
  ];
}

export const variableExtension = variableSupport();

/** JSON lint that tolerates `{{var}}` placeholders. */
export const jsonLinter = linter((view): Diagnostic[] => {
  const text = view.state.doc.toString();
  const error = findJsonError(text);
  if (!error) return [];
  const from = Math.min(error.from, text.length);
  return [{ from, to: Math.min(from + 1, text.length), severity: 'error', message: error.message }];
});
