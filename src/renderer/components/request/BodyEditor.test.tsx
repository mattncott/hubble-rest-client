import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRequest } from '../../../../test/support/builders';
import { editorView, setEditorText } from '../../../../test/support/codemirror';
import { installFakeApi, resetStores } from '../../../../test/support/renderer';
import type { Body, RequestDefinition } from '../../../shared/models';
import { useUi } from '../../stores/ui-store';
import { BodyEditor, beautifyBody } from './BodyEditor';

type Updater = (r: RequestDefinition) => RequestDefinition;

beforeEach(() => {
  installFakeApi();
  resetStores();
});

function setup(body: Body) {
  const request = makeRequest({ method: 'POST', body });
  const onChange = vi.fn<(fn: Updater) => void>();
  render(<BodyEditor projectId="p" request={request} onChange={onChange} />);
  return (target: RequestDefinition = request) => onChange.mock.lastCall?.[0](target).body;
}

describe('beautifyBody', () => {
  it('re-indents valid JSON and ignores other body types', () => {
    expect(beautifyBody({ type: 'json', text: '{"a":1}' })).toEqual({
      type: 'json',
      text: '{\n  "a": 1\n}',
    });
    expect(beautifyBody({ type: 'none' })).toBeNull();
  });

  it('shows a toast instead of changing invalid JSON', () => {
    expect(beautifyBody({ type: 'json', text: '{"a":' })).toBeNull();
    expect(useUi.getState().toasts[0]?.message).toMatch(/^Cannot beautify: /);
  });
});

describe('BodyEditor', () => {
  it('shows a read-only notice for imported unsupported bodies', () => {
    setup({ type: 'unsupported', original: {} });
    expect(screen.getByTestId('body-unsupported')).toBeTruthy();
    expect(screen.queryByTestId('body-type')).toBeNull();
  });

  it('switches body types, keeping content of the same type', () => {
    const apply = setup({ type: 'none' });
    expect(screen.getByText('This request has no body.')).toBeTruthy();
    fireEvent.change(screen.getByTestId('body-type'), { target: { value: 'json' } });
    expect(apply()).toEqual({ type: 'json', text: '' });
    expect(apply(makeRequest({ body: { type: 'json', text: 'kept' } }))).toEqual({
      type: 'json',
      text: 'kept',
    });

    fireEvent.change(screen.getByTestId('body-type'), { target: { value: 'form-urlencoded' } });
    expect(apply()).toEqual({ type: 'form-urlencoded', fields: [] });
    const fields = [{ key: 'a', value: '1', enabled: true }];
    expect(apply(makeRequest({ body: { type: 'form-urlencoded', fields } }))).toEqual({
      type: 'form-urlencoded',
      fields,
    });

    fireEvent.change(screen.getByTestId('body-type'), { target: { value: 'none' } });
    expect(apply()).toEqual({ type: 'none' });
  });

  it('edits JSON in CodeMirror and beautifies it', () => {
    const apply = setup({ type: 'json', text: '{"a":1}' });
    const view = editorView();
    expect(view.state.doc.toString()).toBe('{"a":1}');
    setEditorText(view, '{"b":2}');
    expect(apply()).toEqual({ type: 'json', text: '{"b":2}' });

    fireEvent.click(screen.getByTestId('beautify-button'));
    expect(apply()).toEqual({ type: 'json', text: '{\n  "a": 1\n}' });
  });

  it('does not beautify invalid JSON', () => {
    const apply = setup({ type: 'json', text: '{' });
    fireEvent.click(screen.getByTestId('beautify-button'));
    expect(apply()).toBeUndefined();
  });

  it('edits form fields', () => {
    const apply = setup({ type: 'form-urlencoded', fields: [] });
    fireEvent.change(screen.getByTestId('form-row-0-key'), { target: { value: 'user' } });
    expect(apply()).toEqual({
      type: 'form-urlencoded',
      fields: [{ key: 'user', value: '', enabled: true }],
    });
  });
});
