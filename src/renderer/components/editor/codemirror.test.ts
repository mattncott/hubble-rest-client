import {
  acceptCompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete';
import { diagnosticCount, forceLinting } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { activateHover, EditorView, runScopeHandlers } from '@codemirror/view';
import { minimalSetup } from '@uiw/react-codemirror';
import { afterEach, describe, expect, it } from 'vitest';
import { variable } from '../../../../test/support/builders';
import { GENERATOR_TYPES } from '../../../shared/models';
import type { VariableScope } from '../../../shared/variables';
import {
  editedTag,
  editorTheme,
  editTag,
  highlighting,
  jsonLinter,
  setRequestNames,
  setVariableScopes,
  tagSource,
  updateEditedTag,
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
    expect(options.slice(0, 3).map((o) => [o.label, o.detail])).toEqual([
      ['base', 'Project'],
      ['id', 'Generated: UUID · Project · secret'],
      ['token', 'Dev · secret'],
    ]);
    // Then From response, then every generator.
    expect(options).toHaveLength(3 + 1 + GENERATOR_TYPES.length);
    expect(options[3]?.displayLabel).toBe('From response…');
    expect(options[4]?.detail).toBe('$city');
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

  it.each([
    ['{{first', 'First name', '{{$firstName}}'],
    ['{{first n', 'First name', '{{$firstName}}'],
    ['{{$fi', 'First name', '{{$firstName}}'],
    ['{{uuid', 'UUID', '{{$uuid}}'],
    ['{{resp', 'From response…', '{{$response}}'],
  ])('%s finds %s', async (doc, label, inserted) => {
    const v = open(doc);
    const options = await completeAt(v, doc.length);
    expect(options[0]?.displayLabel).toBe(label);
    await accept(v);
    expect(v.state.doc.toString()).toBe(inserted);
    expect(v.state.selection.main.head).toBe(inserted.length);
    // Only From response needs choices, so only it opens its settings.
    expect(v.state.field(editedTag)).toEqual(
      label === 'From response…' ? { from: 0, to: inserted.length } : null,
    );
  });

  it.each([
    // Picked inside a name: the rest of the old name goes too.
    ['a/{{', 'ba_url}}/b', 'a/{{$uuid}}/b'],
    ['{"a":{"b":{{', '}}}}', '{"a":{"b":{{$uuid}}}}'],
    // Nothing closed the tag: these braces close the two objects.
    ['{"a":{"b":{{', '}}', '{"a":{"b":{{$uuid}}}}'],
    ['{"a":{"b":{{', '1}}', '{"a":{"b":{{$uuid}}1}}'],
    ['{{', ', "c": "}}"', '{{$uuid}}, "c": "}}"'],
  ])('picks between %s and %s', async (before, after, expected) => {
    const v = open(`${before}$uuid${after}`);
    await completeAt(v, before.length + 5);
    await accept(v);
    expect(v.state.doc.toString()).toBe(expected);
  });

  it('finds every kind of name with {{name, and keeps a following } alone', async () => {
    const v = open('{"a":{{name}');
    const options = await completeAt(v, 11);
    expect(options.map((o) => o.displayLabel)).toEqual(
      expect.arrayContaining(['First name', 'Last name', 'Full name', 'Company name']),
    );
    await accept(v);
    expect(v.state.doc.toString()).toMatch(/^\{"a":\{\{\$\w+\}\}\}$/);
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

describe('inline tag chips', () => {
  const RESPONSE = '{{$response requestId:r1 path:%24.id}}';
  const chips = (v: EditorView) =>
    [...v.contentDOM.querySelectorAll('.cm-tag')].map((el) => [
      el.textContent,
      el.classList.contains('cm-var-missing'),
    ]);
  const press = (v: EditorView, key: string, init: KeyboardEventInit = {}) =>
    runScopeHandlers(v, new KeyboardEvent('keydown', { key, ...init }), 'editor');
  const openTags = (doc: string) => {
    const v = open(doc, [variableExtension, minimalSetup()]);
    v.dispatch({ effects: [setVariableScopes.of(scopes), setRequestNames.of({ r1: 'Create' })] });
    return v;
  };

  it('shows valid tags in friendly words, red when the source is missing', () => {
    const v = openTags(`{{$guid}} ${RESPONSE} {{$response}} {{$response requestId:constructor}}`);
    expect(chips(v)).toEqual([
      ['Generated ⇒ UUID', false],
      ['Response ⇒ Create → $.id', false],
      ['Response ⇒ choose a request → $', true],
      ['Response ⇒ deleted request → $', true],
    ]);
    v.dispatch({ effects: setRequestNames.of({ r1: 'Renamed' }) });
    expect(chips(v)[1]).toEqual(['Response ⇒ Renamed → $.id', false]);
  });

  it('leaves invalid tags as text, and lets a variable with the same name win', () => {
    const v = openTags('{{$uuid}} {{$nope}} {{$response path:%zz}}');
    v.dispatch({
      effects: setVariableScopes.of([{ name: 'Project', variables: [variable('$uuid', 'x')] }]),
    });
    expect(chips(v)).toEqual([]);
    expect(marks(v, 'cm-var')).toEqual(['{{$uuid}}']);
    expect(marks(v, 'cm-var-missing')).toEqual(['{{$nope}}', '{{$response path:%zz}}']);
  });

  it('is deleted as one unit with Backspace, and undo brings it back', () => {
    const v = openTags('a{{$uuid}}b');
    v.dispatch({ selection: { anchor: 10 } });
    expect(press(v, 'Backspace')).toBe(true);
    expect(v.state.doc.toString()).toBe('ab');
    expect(press(v, 'z', { ctrlKey: true })).toBe(true);
    expect(v.state.doc.toString()).toBe('a{{$uuid}}b');
  });

  it('shows the full summary on hover', () => {
    const v = openTags(`${RESPONSE}{{$uuid}}`);
    activateHover(v, RESPONSE.length, 1); // Between two chips: the one after.
    const text = () => v.dom.querySelector('[data-testid="variable-tooltip"]')?.textContent;
    expect(text()).toBe(
      'Generated: UUIDInline · a new value for every use · click or Alt+Enter for settings',
    );
    v.destroy();
    const w = openTags(RESPONSE);
    activateHover(w, 0, 1);
    expect(w.dom.querySelector('[data-testid="variable-tooltip"]')?.textContent).toBe(
      'From response: Create → $.id · when expired 5mInline · this request only · click or Alt+Enter for settings',
    );
  });

  it('undoes a settings change, and deletes only one of two adjacent tags', () => {
    const v = openTags('{{$uuid}}{{$city}}');
    v.dispatch({ effects: editTag.of({ from: 0, to: 9 }) });
    updateEditedTag(v, { kind: 'generated', generator: 'integer', max: 9 });
    expect(v.state.doc.toString()).toBe('{{$integer max:9}}{{$city}}');
    press(v, 'z', { ctrlKey: true });
    expect(v.state.doc.toString()).toBe('{{$uuid}}{{$city}}');
    expect(v.state.field(editedTag)).toEqual({ from: 0, to: 9 });
    v.dispatch({ selection: { anchor: 9 } });
    press(v, 'Delete');
    expect(v.state.doc.toString()).toBe('{{$uuid}}');
  });

  it('opens settings on click, or with Alt+Enter next to it', () => {
    const v = openTags('x {{$uuid}} {{base}}');
    v.contentDOM.querySelector<HTMLElement>('.cm-tag')?.click();
    expect(v.state.field(editedTag)).toEqual({ from: 2, to: 11 });
    v.dispatch({ effects: editTag.of(null) });
    for (const [pos, opened] of [
      [0, false],
      [2, true],
      [11, true],
      [14, false],
    ] as const) {
      v.dispatch({ selection: { anchor: pos }, effects: editTag.of(null) });
      press(v, 'Enter', { altKey: true });
      expect(v.state.field(editedTag) !== null).toBe(opened);
    }
  });

  it('writes settings into the same tag after other edits, and never into other text', () => {
    const v = openTags('{{$uuid}} {{$uuid}}');
    v.dispatch({ effects: editTag.of({ from: 10, to: 19 }) });
    v.dispatch({ changes: { from: 0, to: 9, insert: 'some longer text' } });
    v.dispatch({ changes: { from: 17, insert: '{{$city}}' } }); // Right before the tag.
    updateEditedTag(v, { kind: 'generated', generator: 'integer', max: 9 });
    updateEditedTag(v, { kind: 'generated', generator: 'integer', max: 95 });
    expect(v.state.doc.toString()).toBe('some longer text {{$city}}{{$integer max:95}}');
    const range = v.state.field(editedTag);
    expect(range && tagSource(v.state, range)).toMatchObject({ max: 95 });

    v.dispatch({ changes: { from: 20, to: v.state.doc.length } });
    expect(v.state.field(editedTag)).toBeNull();
    updateEditedTag(v, { kind: 'generated', generator: 'uuid' });
    expect(v.state.doc.toString()).toBe('some longer text {{$');
  });
});
