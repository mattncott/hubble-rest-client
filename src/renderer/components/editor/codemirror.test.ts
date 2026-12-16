import {
  acceptCompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete';
import { diagnosticCount, forceLinting } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { activateHover, EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { variable } from '../../../../test/support/builders';
import type { VariableScope } from '../../../shared/variables';
import {
  editorTheme,
  highlighting,
  jsonLinter,
  setVariableScopes,
  variableExtension,
} from './codemirror';

const scopes: VariableScope[] = [
  {
    name: 'Project',
    variables: [
      variable('base', 'http://x'),
      // useVariableScopes puts a dynamic variable's label in its value.
      variable('id', 'Generated: UUID', {
        secret: true,
        source: { kind: 'generated', generator: 'uuid' },
      }),
    ],
  },
  { name: 'Dev', variables: [variable('token', 't', { secret: true })] },
];

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
});

function open(doc: string, extensions = [variableExtension]) {
  view = new EditorView({
    state: EditorState.create({ doc, extensions: [editorTheme, highlighting, ...extensions] }),
    parent: document.body,
  });
  return view;
}
const marks = (v: EditorView, cls: string) =>
  [...v.contentDOM.querySelectorAll(`.${cls}`)].map((el) => el.textContent);

describe('variable highlighting', () => {
  it('marks every {{var}} red until scopes arrive, then by whether it resolves', () => {
    const v = open('{{base}}/a/{{ missing }}');
    expect(marks(v, 'cm-var-missing')).toEqual(['{{base}}', '{{ missing }}']);

    v.dispatch({ effects: setVariableScopes.of(scopes) });
    expect(marks(v, 'cm-var')).toEqual(['{{base}}']);
    expect(marks(v, 'cm-var-missing')).toEqual(['{{ missing }}']);
  });

  it('re-marks after an edit and ignores unrelated transactions', () => {
    const v = open('x');
    v.dispatch({ effects: setVariableScopes.of(scopes) });
    v.dispatch({ changes: { from: 1, insert: ' {{token}}' } });
    expect(marks(v, 'cm-var')).toEqual(['{{token}}']);
    v.dispatch({ selection: { anchor: 0 } });
    expect(marks(v, 'cm-var')).toEqual(['{{token}}']);
  });
});

describe('variable hover', () => {
  /** Opens the hover tooltip at `pos` and returns its text, or null if none opens. */
  const hoverAt = (v: EditorView, pos: number) => {
    v.dispatch({ effects: setVariableScopes.of(scopes) });
    activateHover(v, pos, 1);
    return v.dom.querySelector('[data-testid="variable-tooltip"]')?.textContent ?? null;
  };

  it('shows the resolved value and its scope', () => {
    expect(hoverAt(open('x {{base}}'), 4)).toBe('http://xProject');
  });

  it('masks secrets', () => {
    expect(hoverAt(open('{{token}}'), 9)).toBe('••••••••Dev · secret');
  });

  it('says when a variable is unresolved or empty', () => {
    expect(hoverAt(open('{{nope}}'), 0)).toBe('{{nope}} is not defined' + 'Unresolved');
    const empty: VariableScope[] = [{ name: 'Project', variables: [variable('blank', '')] }];
    const v = open('{{blank}}');
    v.dispatch({ effects: setVariableScopes.of(empty) });
    activateHover(v, 3, 1);
    expect(v.dom.querySelector('[data-testid="variable-tooltip"]')?.textContent).toBe(
      '(empty)Project',
    );
  });

  it("shows a dynamic variable's kind and summary instead of a value", () => {
    expect(hoverAt(open('{{id}}'), 3)).toBe('Generated: UUIDProject · secret');
  });

  it('shows nothing away from a variable', () => {
    expect(hoverAt(open('{{base}} plain'), 11)).toBeNull();
  });
});

describe('variable autocomplete', () => {
  /** Opens completion with the cursor at `pos` and waits for the options to appear. */
  const completeAt = async (v: EditorView, pos: number) => {
    v.dispatch({ selection: { anchor: pos }, effects: setVariableScopes.of(scopes) });
    startCompletion(v);
    await expect.poll(() => currentCompletions(v.state).length).toBeGreaterThan(0);
    return currentCompletions(v.state);
  };

  /** CodeMirror ignores Enter for a moment after the list opens, so retry until it takes. */
  const accept = (v: EditorView) => expect.poll(() => acceptCompletion(v)).toBe(true);

  it('offers every variable with its scope after {{', async () => {
    const v = open('{{');
    const options = await completeAt(v, 2);
    expect(options.map((o) => [o.label, o.detail])).toEqual([
      ['base', 'Project'],
      ['id', 'Generated: UUID · Project · secret'],
      ['token', 'Dev · secret'],
    ]);
  });

  it('closes the braces when accepted, unless they are already there', async () => {
    const v = open('{{ ba');
    await completeAt(v, 5);
    await accept(v);
    expect(v.state.doc.toString()).toBe('{{ base}}');

    const closed = open('{{}}');
    await completeAt(closed, 2);
    await accept(closed);
    expect(closed.state.doc.toString()).toBe('{{base}}');
  });

  it('offers nothing outside {{', async () => {
    const v = open('plain');
    v.dispatch({ selection: { anchor: 5 }, effects: setVariableScopes.of(scopes) });
    startCompletion(v);
    expect(completionStatus(v.state)).toBe('pending');
    await expect.poll(() => completionStatus(v.state)).toBeNull();
    expect(currentCompletions(v.state)).toEqual([]);
  });
});

describe('JSON lint', () => {
  it('reports invalid JSON and accepts JSON with placeholders', async () => {
    const v = open('{"a": }', [jsonLinter]);
    forceLinting(v);
    await expect.poll(() => diagnosticCount(v.state)).toBe(1);

    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: '{"a": {{x}}}' } });
    forceLinting(v);
    await expect.poll(() => diagnosticCount(v.state)).toBe(0);
  });
});
