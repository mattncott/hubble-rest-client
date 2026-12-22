import { Annotation, Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';
import { minimalSetup } from '@uiw/react-codemirror';
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { Id } from '../../../shared/models';
import { useVariableExtension } from '../../hooks/useVariables';
import { editorTheme, isPickingReference, maskedField } from './codemirror';

/** Marks a change that came from the `value` prop, not from the user. */
const External = Annotation.define<boolean>();

const NO_EXTRAS = { drawSelection: false, highlightSpecialChars: false, syntaxHighlighting: false };
/** The standard key bindings, which take a chip as one unit. */
const KEYS = minimalSetup({ ...NO_EXTRAS, history: false });
const HISTORY = minimalSetup({ ...NO_EXTRAS, defaultKeymap: false, historyKeymap: false });

/** As a native text input shows a value: without its line breaks. */
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, '');
/** For a wrapped URL: the line breaks go with the indentation around them. */
const unwrap = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, '');

/** The smallest single replacement that turns `from` into `to`. */
export function minimalChange(
  from: string,
  to: string,
): { from: number; to: number; insert: string } {
  const max = Math.min(from.length, to.length);
  let start = 0;
  while (start < max && from[start] === to[start]) start++;
  let end = 0;
  while (end < max - start && from.at(-1 - end) === to.at(-1 - end)) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

/** Copying or cutting nothing would take the whole line; a masked value is never handed out. */
const blockCopy = (event: Event, view: EditorView): boolean => {
  if (!view.state.facet(maskedField) && !view.state.selection.main.empty) return false;
  event.preventDefault();
  return true;
};

const SINGLE_LINE: Extension = [
  editorTheme,
  KEYS,
  EditorState.transactionFilter.of((tr) => (tr.newDoc.lines > 1 ? [] : tr)),
  Prec.highest(
    EditorView.domEventHandlers({
      copy: blockCopy,
      cut: blockCopy,
      dragstart: (event, view) => view.state.facet(maskedField) && blockCopy(event, view),
      // Like a native input, show the start of the text again.
      blur: (_event, view) => {
        view.scrollDOM.scrollLeft = 0;
      },
    }),
  ),
];

interface SingleLineInputProps {
  projectId: Id | undefined;
  value: string;
  onChange: (value: string) => void;
  /** Set on the editable element, with the id and the accessible name. */
  testId: string;
  id?: string;
  label?: string;
  /** The id of the element that labels it (a `<label for>` cannot name an editable div). */
  labelledBy?: string;
  placeholder?: string;
  className?: string;
  /** Shows dots and blocks copying, like a password input. */
  masked?: boolean;
  onEnter?: () => void;
  /** Pasted lines are joined without the spaces around the breaks, for a wrapped URL. */
  unwrapPaste?: boolean;
}

/** A one-line text field with `{{var}}` support, the `{{` dropdown and inline tag chips. */
export function SingleLineInput(props: SingleLineInputProps) {
  const { projectId, value, testId, id, label, labelledBy, placeholder = '' } = props;
  const { className = '', masked = false, unwrapPaste = false } = props;
  const { extension, onCreateEditor, dialog } = useVariableExtension(projectId);
  const parentRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [parts] = useState(() => ({ look: new Compartment(), history: new Compartment() }));

  /** What depends on props that can change while the field is shown. */
  const look = (): Extension => [
    placeholder === '' ? [] : placeholderText(placeholder),
    maskedField.of(masked),
    EditorView.contentAttributes.of({
      'data-testid': testId,
      'aria-multiline': 'false',
      ...(id === undefined ? {} : { id }),
      ...(label === undefined ? {} : { 'aria-label': label }),
      ...(labelledBy === undefined ? {} : { 'aria-labelledby': labelledBy }),
    }),
  ];
  const onChange = useEffectEvent((text: string) => {
    props.onChange(text);
  });
  const onEnter = useEffectEvent(() => props.onEnter?.());
  const createState = useEffectEvent(() =>
    EditorState.create({
      doc: oneLine(value),
      extensions: [
        SINGLE_LINE,
        EditorView.clipboardInputFilter.of(unwrapPaste ? unwrap : oneLine),
        // Before the default keymap's newline, after the dropdown's Enter.
        Prec.high(
          keymap.of([
            {
              key: 'Enter',
              run: ({ state }) => {
                // The dropdown ignores Enter just after it opens: that must not send.
                if (!isPickingReference(state)) onEnter();
                return true;
              },
            },
          ]),
        ),
        extension,
        parts.look.of(look()),
        parts.history.of(HISTORY),
        EditorView.updateListener.of(({ docChanged, state, transactions }) => {
          if (docChanged && !transactions.some((tr) => tr.annotation(External))) {
            onChange(state.doc.toString());
          }
        }),
      ],
    }),
  );
  const created = useEffectEvent(onCreateEditor);
  const currentLook = useEffectEvent(look);

  useLayoutEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;
    const view = new EditorView({ state: createState(), parent });
    viewRef.current = view;
    created(view);
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: parts.look.reconfigure(currentLook()) });
  }, [parts, testId, id, label, labelledBy, placeholder, masked]);

  // An outside change keeps the cursor (and an open tag dialog). It ends the undo history, as in
  // a native input: the field may now show another row, whose text must not come back here.
  useLayoutEffect(() => {
    const view = viewRef.current;
    const before = view?.state.doc.toString();
    const after = oneLine(value);
    if (!view || before === undefined || before === after) return;
    view.dispatch({
      changes: minimalChange(before, after),
      annotations: External.of(true),
      effects: parts.history.reconfigure([]),
    });
    view.dispatch({ effects: parts.history.reconfigure(HISTORY) });
  }, [parts, value]);

  return (
    <>
      <div ref={parentRef} className={`single-line ${className}${masked ? ' masked' : ''}`} />
      {dialog}
    </>
  );
}
