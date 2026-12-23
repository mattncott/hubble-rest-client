import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest, variable } from '../../../../test/support/builders';
import { editorView, setEditorText } from '../../../../test/support/codemirror';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import type { RequestDefinition } from '../../../shared/models';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { UrlBar } from './UrlBar';

let api: FakeApi;
let latest: RequestDefinition;

/** Holds the request in state like the store does, so edits re-render the bar. */
function Host({ initial }: { initial: RequestDefinition }) {
  const [request, setRequest] = useState(initial);
  useEffect(() => {
    latest = request;
  }, [request]);
  return (
    <UrlBar
      projectId="p1"
      request={request}
      onChange={(fn) => {
        setRequest((r) => fn(r));
      }}
    />
  );
}

const start = (patch: Partial<RequestDefinition> = {}) => {
  const request = makeRequest({ id: 'r1', url: 'http://api.test/items', ...patch });
  render(<Host initial={request} />);
  return editorView();
};

beforeEach(() => {
  api = installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        variables: [variable('base', 'http://api.test')],
        items: [makeRequest({ id: 'r1' })],
      }),
    ],
  });
  useTabs.getState().open('p1', 'r1', true);
});

describe('UrlBar: URL ↔ params sync', () => {
  it('shows the URL with the enabled params as its query', () => {
    const view = start({
      params: [
        { key: 'a', value: '1', enabled: true },
        { key: 'off', value: 'x', enabled: false },
      ],
    });
    expect(view.state.doc.toString()).toBe('http://api.test/items?a=1');
    expect(view.contentDOM.getAttribute('data-testid')).toBe('url-input');
  });

  it('typing a query updates params, keeping disabled rows and descriptions', () => {
    const view = start({
      params: [
        { key: 'a', value: '1', enabled: true, description: 'first' },
        { key: 'off', value: 'x', enabled: false },
      ],
    });
    setEditorText(view, '{{base}}/items?a=2&b=3');
    expect(latest.url).toBe('{{base}}/items');
    expect(latest.params).toEqual([
      { key: 'a', value: '2', enabled: true, description: 'first' },
      { key: 'off', value: 'x', enabled: false },
      { key: 'b', value: '3', enabled: true },
    ]);
  });

  it('keeps half-typed text that means the same request (e.g. a trailing "?")', () => {
    const view = start();
    setEditorText(view, 'http://api.test/items?');
    expect(view.state.doc.toString()).toBe('http://api.test/items?');
    expect(latest.params).toEqual([]);
  });

  it('follows changes made elsewhere (the params table)', () => {
    const request = makeRequest({ id: 'r1', url: 'http://x' });
    const { rerender } = render(<UrlBar projectId="p1" request={request} onChange={vi.fn()} />);
    rerender(
      <UrlBar
        projectId="p1"
        request={{ ...request, params: [{ key: 'q', value: '1', enabled: true }] }}
        onChange={vi.fn()}
      />,
    );
    expect(editorView().state.doc.toString()).toBe('http://x?q=1');
  });

  it('stays on one line: newlines are rejected and stripped from pastes', () => {
    const view = start({ url: 'http://a' });
    setEditorText(view, 'http://a\nb');
    expect(view.state.doc.toString()).toBe('http://a');

    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { getData: () => '  /path\r\n  ?x=1 ' } });
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.contentDOM.dispatchEvent(paste);
    });
    expect(view.state.doc.toString()).toBe('http://a  /path?x=1 ');
  });

  it('lets a paste without text through to the default handler', () => {
    const view = start({ url: 'http://a' });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    act(() => {
      view.contentDOM.dispatchEvent(paste);
    });
    expect(view.state.doc.toString()).toBe('http://a');
  });
});

describe('UrlBar: inline tags', () => {
  const chip = () => screen.getByTestId('tag-chip');

  it('edits a tag in the settings dialog and tests it as this request', async () => {
    start({ url: 'http://a/{{$response}}/x' });
    expect(chip().className).toContain('cm-var-missing');
    fireEvent.click(chip());
    fireEvent.change(screen.getByTestId('dynamic-request'), { target: { value: 'r1' } });
    fireEvent.change(screen.getByTestId('dynamic-path'), { target: { value: '$.a?b&c=d' } });
    expect(latest.url).toBe('http://a/{{$response requestId:r1 path:%24.a%3Fb%26c%3Dd}}/x');
    expect(latest.params).toEqual([]);
    expect(chip().textContent).toBe('Response ⇒ Request → $.a?b&c=d');
    fireEvent.click(screen.getByTestId('dynamic-test'));
    expect((await screen.findByTestId('dynamic-test-result')).textContent).toBe('tested');
    expect(api.vars.test.mock.lastCall?.[0]).toMatchObject({
      projectId: 'p1',
      variable: { key: '', source: { requestId: 'r1' } },
    });
    fireEvent.click(screen.getByTestId('dynamic-done'));
    expect(screen.queryByTestId('dynamic-editor')).toBeNull();
  });

  it('closes the dialog when the tag is gone, and says how inline values repeat', () => {
    const view = start({ url: 'http://a/{{$uuid}}' });
    fireEvent.click(chip());
    expect(screen.getByTestId('dynamic-editor').textContent).toContain(
      'A new value is generated for every use.',
    );
    setEditorText(view, 'http://a/');
    expect(screen.queryByTestId('dynamic-editor')).toBeNull();
  });
});

describe('UrlBar: method picker', () => {
  it('picks a standard method from the menu', () => {
    start();
    fireEvent.click(screen.getByTestId('method-button'));
    fireEvent.click(screen.getByTestId('method-option-PATCH'));
    expect(latest.method).toBe('PATCH');
    expect(screen.getByTestId('method-button').getAttribute('aria-label')).toBe('Method PATCH');
  });

  it('accepts a valid custom verb, upper-cased, on Enter or blur', () => {
    start();
    fireEvent.click(screen.getByTestId('method-button'));
    fireEvent.click(screen.getByTestId('method-option-custom'));
    fireEvent.change(screen.getByTestId('method-custom-input'), {
      target: { value: ' propfind ' },
    });
    fireEvent.keyDown(screen.getByTestId('method-custom-input'), { key: 'Enter' });
    expect(latest.method).toBe('PROPFIND');

    fireEvent.click(screen.getByTestId('method-button'));
    fireEvent.click(screen.getByTestId('method-option-custom'));
    fireEvent.change(screen.getByTestId('method-custom-input'), { target: { value: 'purge' } });
    fireEvent.blur(screen.getByTestId('method-custom-input'));
    expect(latest.method).toBe('PURGE');
  });

  it('ignores an invalid custom verb and Escape cancels', () => {
    start();
    fireEvent.click(screen.getByTestId('method-button'));
    fireEvent.click(screen.getByTestId('method-option-custom'));
    fireEvent.change(screen.getByTestId('method-custom-input'), { target: { value: 'NOT VALID' } });
    fireEvent.keyDown(screen.getByTestId('method-custom-input'), { key: 'Enter' });
    expect(latest.method).toBe('GET');

    fireEvent.click(screen.getByTestId('method-button'));
    fireEvent.click(screen.getByTestId('method-option-custom'));
    fireEvent.keyDown(screen.getByTestId('method-custom-input'), { key: 'Escape' });
    expect(screen.getByTestId('method-button')).toBeTruthy();
  });
});

describe('UrlBar: send and cancel', () => {
  it('Send sends the request; Enter in the URL sends the active tab', async () => {
    const view = start();
    fireEvent.click(screen.getByTestId('send-button'));
    await vi.waitFor(() => {
      expect(api.http.send).toHaveBeenCalledTimes(1);
    });
    fireEvent.keyDown(view.contentDOM, { key: 'Enter' });
    await vi.waitFor(() => {
      expect(api.http.send).toHaveBeenCalledTimes(2);
    });
  });

  it('Enter does nothing without an active tab', () => {
    const view = start();
    act(() => {
      useTabs.setState({ activeId: null });
    });
    fireEvent.keyDown(view.contentDOM, { key: 'Enter' });
    expect(api.http.send).not.toHaveBeenCalled();
  });

  it('shows Cancel while sending', () => {
    start();
    act(() => {
      useTabs.setState({ sending: { r1: 'sid' } });
    });
    fireEvent.click(screen.getByTestId('cancel-button'));
    expect(api.http.cancel).toHaveBeenCalledWith('sid');
  });

  it('takes focus when Ctrl+L asks for it', () => {
    const view = start();
    act(() => {
      useUi.getState().focusUrlBar();
    });
    expect(view.hasFocus).toBe(true);
  });
});

describe('UrlBar: send menu', () => {
  it('copies as cURL, or sends and copies', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    start();
    fireEvent.click(screen.getByTestId('send-menu-button'));
    // Bash quoting: the label says so on a Windows-first app.
    expect(screen.getByTestId('copy-curl').textContent).toBe('Copy as cURL (bash)');
    expect(screen.getByTestId('send-and-copy-curl').textContent).toBe(
      'Send and copy as cURL (bash)',
    );
    fireEvent.click(screen.getByTestId('copy-curl'));
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("curl 'http://x'");
    });
    expect(api.http.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('send-menu-button'));
    fireEvent.click(screen.getByTestId('send-and-copy-curl'));
    await vi.waitFor(() => {
      expect(api.http.send).toHaveBeenCalledOnce();
    });
    expect(api.http.send.mock.lastCall?.[0]).toMatchObject({ withCurl: true });
    expect(api.http.curl).toHaveBeenCalledOnce();
  });

  it('closes the menu with Escape', () => {
    start();
    fireEvent.click(screen.getByTestId('send-menu-button'));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
