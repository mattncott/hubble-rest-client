/** Drives CodeMirror editors in jsdom, where typing into contenteditable does not work. */
import { EditorView } from '@codemirror/view';
import { act, screen } from '@testing-library/react';

export function editorView(container: ParentNode = document): EditorView {
  const dom = container.querySelector<HTMLElement>('.cm-editor');
  const view = dom && EditorView.findFromDOM(dom);
  if (!view) throw new Error('No CodeMirror editor found');
  return view;
}

/** Replaces the whole document, as if the user selected all and typed `text`. */
export function setEditorText(view: EditorView, text: string): void {
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  });
}

const fieldView = (testId: string): EditorView => {
  const view = EditorView.findFromDOM(screen.getByTestId(testId));
  if (!view) throw new Error(`${testId} is not a CodeMirror field`);
  return view;
};

/** Replaces the text of a single-line field found by test id. */
export function setField(testId: string, text: string): void {
  setEditorText(fieldView(testId), text);
}

export const fieldText = (testId: string): string => fieldView(testId).state.doc.toString();
