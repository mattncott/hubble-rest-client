/** Drives CodeMirror editors in jsdom, where typing into contenteditable does not work. */
import { EditorView } from '@codemirror/view';
import { act } from '@testing-library/react';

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
