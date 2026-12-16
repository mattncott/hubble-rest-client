/** Shared CodeMirror setup: theme (via CSS variables) and `{{var}}` support. */
import {
  autocompletion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { linter, type Diagnostic } from '@codemirror/lint';
import {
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
  ViewPlugin,
  type ViewUpdate,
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
import { findJsonError } from './json';

/** Dispatch with the current scopes whenever they change (e.g. switching environment). */
export const setVariableScopes = StateEffect.define<VariableScope[]>();

const scopesField = StateField.define<VariableScope[]>({
  create: () => [],
  update: (scopes, tr) => tr.effects.find((e) => e.is(setVariableScopes))?.value ?? scopes,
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
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono)', fontSize: '12px' },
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

/**
 * `{{var}}` highlighting (red when unresolved), hover with the resolved value and scope,
 * and autocomplete after `{{`. Scopes arrive through the `setVariableScopes` effect.
 */
function variableSupport(): Extension {
  const decorate = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const scopes = scopesOf(view.state);
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      for (const match of text.matchAll(VARIABLE_PATTERN)) {
        const start = from + match.index;
        const name = match[1] ?? '';
        const found = lookupVariable(name, scopes) !== undefined;
        builder.add(
          start,
          start + match[0].length,
          Decoration.mark({ class: found ? 'cm-var' : 'cm-var-missing' }),
        );
      }
    }
    return builder.finish();
  };

  const marks = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorate(view);
      }
      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.startState.field(scopesField) !== update.state.field(scopesField)
        ) {
          this.decorations = decorate(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );

  const hover = hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    for (const match of line.text.matchAll(VARIABLE_PATTERN)) {
      const from = line.from + match.index;
      const to = from + match[0].length;
      if (pos < from || pos > to) continue;
      const name = match[1] ?? '';
      const scopes = scopesOf(view.state);
      const found = lookupVariable(name, scopes);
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
          if (found?.source) {
            // The scopes carry a dynamic variable's label as its value.
            value.textContent = found.value;
            scope.textContent = `${found.scope}${found.secret ? ' · secret' : ''}`;
          } else if (found) {
            value.textContent = found.secret
              ? SECRET_MASK
              : resolveTemplate(found.value, maskSecrets(scopes)) || '(empty)';
            scope.textContent = `${found.scope}${found.secret ? ' · secret' : ''}`;
          } else {
            value.textContent = `{{${name}}} is not defined`;
            scope.textContent = 'Unresolved';
          }
          dom.append(value, scope);
          return { dom };
        },
      };
    }
    return null;
  });

  const complete = (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(/\{\{\s*[^{}\s]*$/);
    if (!before) return null;
    const nameStart = before.from + before.text.search(/[^{\s]|$/);
    const after = context.state.sliceDoc(context.pos, context.pos + 2);
    return {
      from: nameStart,
      options: listVariables(scopesOf(context.state)).map((v) => ({
        label: v.key,
        detail: `${v.source ? `${v.value} · ` : ''}${v.scope}${v.secret ? ' · secret' : ''}`,
        type: 'variable',
        apply: after === '}}' ? v.key : `${v.key}}}`,
      })),
      validFor: /^[^{}\s]*$/,
    };
  };

  return [scopesField, marks, hover, autocompletion({ override: [complete], icons: false })];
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
