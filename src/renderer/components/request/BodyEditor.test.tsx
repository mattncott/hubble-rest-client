import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRequest } from '../../../../test/support/builders';
import { editorView, setEditorText } from '../../../../test/support/codemirror';
import { installFakeApi, resetStores } from '../../../../test/support/renderer';
import type { Body, RequestDefinition } from '../../../shared/models';
import { useUi } from '../../stores/ui-store';
import { BodyEditor, beautifyBody } from './BodyEditor';

type Updater = (r: RequestDefinition) => RequestDefinition;

let api: ReturnType<typeof installFakeApi>;
beforeEach(() => {
  api = installFakeApi();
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

  it('converts between the new body types, keeping text where it fits', () => {
    const apply = setup({ type: 'json', text: '{"a":1}' });
    const change = (value: string) => {
      fireEvent.change(screen.getByTestId('body-type'), { target: { value } });
    };
    change('raw');
    expect(apply()).toEqual({ type: 'raw', language: 'text', text: '{"a":1}' });
    change('graphql');
    expect(apply()).toEqual({ type: 'graphql', query: '', variables: '' });
    change('binary');
    expect(apply()).toEqual({ type: 'binary', filePath: '' });
    change('multipart');
    expect(
      apply(
        makeRequest({
          body: { type: 'form-urlencoded', fields: [{ key: 'a', value: '1', enabled: true }] },
        }),
      ),
    ).toEqual({
      type: 'multipart',
      fields: [{ key: 'a', value: '1', enabled: true, kind: 'text' }],
    });
    expect(apply(makeRequest())).toEqual({ type: 'multipart', fields: [] });
  });

  it('switching a GET to GraphQL makes it a POST', () => {
    const request = makeRequest({ method: 'GET' });
    const onChange = vi.fn<(fn: Updater) => void>();
    render(<BodyEditor projectId="p" request={request} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('body-type'), { target: { value: 'graphql' } });
    expect(onChange.mock.lastCall?.[0](request).method).toBe('POST');
    expect(onChange.mock.lastCall?.[0](makeRequest({ method: 'PUT' })).method).toBe('PUT');
  });

  it('edits raw text and its language', () => {
    const apply = setup({ type: 'raw', language: 'text', text: 'hi' });
    fireEvent.change(screen.getByTestId('body-raw-language'), { target: { value: 'xml' } });
    expect(apply()).toEqual({ type: 'raw', language: 'xml', text: 'hi' });
    setEditorText(editorView(), '<a/>');
    expect(apply()).toEqual({ type: 'raw', language: 'text', text: '<a/>' });
    expect(apply(makeRequest())).toEqual({ type: 'none' });
  });

  it('edits the GraphQL query and variables in separate editors', () => {
    const apply = setup({ type: 'graphql', query: 'q', variables: '' });
    setEditorText(
      editorView(screen.getByTestId('body-graphql-query').parentElement ?? document),
      '{ a }',
    );
    expect(apply()).toEqual({ type: 'graphql', query: '{ a }', variables: '' });
    setEditorText(
      editorView(screen.getByTestId('body-graphql-variables').parentElement ?? document),
      '{"x":1}',
    );
    expect(apply()).toEqual({ type: 'graphql', query: 'q', variables: '{"x":1}' });
    expect(apply(makeRequest())).toEqual({ type: 'none' });
  });

  it('edits multipart text fields and picks files through main', async () => {
    api.files.pick.mockResolvedValue('/home/me/a.png');
    const apply = setup({
      type: 'multipart',
      fields: [
        { key: 't', value: 'v', kind: 'text', enabled: true },
        { key: 'f', value: '', kind: 'file', enabled: true },
      ],
    });
    fireEvent.change(screen.getByTestId('multipart-row-0-value'), { target: { value: 'w' } });
    expect(apply()).toMatchObject({ fields: [{ value: 'w' }, {}] });
    fireEvent.change(screen.getByTestId('multipart-row-0-kind'), { target: { value: 'file' } });
    expect(apply()).toMatchObject({ fields: [{ kind: 'file', value: '' }, {}] });
    expect(screen.getByTestId('multipart-row-1-file').textContent).toBe('Choose file…');
    fireEvent.click(screen.getByTestId('multipart-row-1-file'));
    await waitFor(() => {
      expect(apply()).toMatchObject({ fields: [{}, { value: '/home/me/a.png' }] });
    });
    // The blank row is a text field.
    fireEvent.change(screen.getByTestId('multipart-row-2-key'), { target: { value: 'n' } });
    expect(apply()).toMatchObject({ fields: [{}, {}, { key: 'n', kind: 'text' }] });
  });

  it('shows the binary file path, and reports a failed pick', async () => {
    const apply = setup({ type: 'binary', filePath: '/data/x.bin' });
    expect(screen.getByTestId('body-binary-file').textContent).toBe('/data/x.bin');
    api.files.pick.mockResolvedValueOnce('/data/y.bin');
    fireEvent.click(screen.getByTestId('body-binary-file'));
    await waitFor(() => {
      expect(apply()).toEqual({ type: 'binary', filePath: '/data/y.bin' });
    });
    api.files.pick.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(screen.getByTestId('body-binary-file'));
    await waitFor(() => {
      expect(useUi.getState().toasts.at(-1)?.message).toBe('Could not choose a file: boom');
    });
  });
});
