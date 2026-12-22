import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest } from '../../../../test/support/builders';
import { editorView } from '../../../../test/support/codemirror';
import {
  installFakeApi,
  okResponse,
  resetStores,
  type FakeApi,
} from '../../../../test/support/renderer';
import type { HistoryEntry, ResponseResult } from '../../../shared/models';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { ResponsePane } from './ResponsePane';

let api: FakeApi;
const toasts = () => useUi.getState().toasts.map((t) => `${t.kind}: ${t.message}`);

beforeEach(() => {
  api = installFakeApi();
  resetStores({ projects: [makeProject({ id: 'p1', items: [makeRequest({ id: 'r1' })] })] });
  useTabs.getState().open('p1', 'r1', true);
});

const show = (response: Partial<ResponseResult>) => {
  useTabs.setState({ responses: { r1: okResponse(response) } });
  render(<ResponsePane />);
};

describe('ResponsePane', () => {
  it('shows a hint before anything is sent, and a waiting state while sending', () => {
    render(<ResponsePane />);
    expect(screen.getByTestId('response-status').textContent).toBe('No response yet');
    act(() => {
      useTabs.setState({ sending: { r1: 's' } });
    });
    expect(screen.getByTestId('response-status').textContent).toBe('Sending…');
    expect(screen.getByText('Waiting for response…')).toBeTruthy();
  });

  it('shows status, time and size, and pretty-prints JSON', () => {
    show({ bodyText: '{"a":[1]}', timeMs: 1500, sizeBytes: 2048 });
    expect(screen.getByTestId('status-pill').textContent).toBe('200 OK');
    expect(screen.getByTestId('response-time').textContent).toBe('1.50 s');
    expect(screen.getByTestId('response-size').textContent).toBe('2.0 KB');
    expect(
      editorView(
        screen.getByTestId('response-preview').parentElement ?? document,
      ).state.doc.toString(),
    ).toBe('{\n  "a": [\n    1\n  ]\n}');
  });

  it('keeps big integers and decimals exactly in the preview', () => {
    show({ bodyText: '{"id":1977123456789012345,"price":1.50}' });
    const preview = editorView(screen.getByTestId('response-preview').parentElement ?? document);
    const text = preview.state.doc.toString();
    expect(text).toContain('1977123456789012345');
    expect(text).toContain('1.50');
  });

  it('shows text as-is, including text that only looks like JSON', () => {
    show({ contentType: 'text/plain', bodyText: '[not json' });
    expect(editorView().state.doc.toString()).toBe('[not json');
  });

  it('shows a network error instead of a body', () => {
    show({ status: 0, statusText: '', error: 'connect ECONNREFUSED' });
    expect(screen.getByTestId('status-pill').textContent).toBe('Error');
    expect(screen.getByTestId('response-error').textContent).toBe('connect ECONNREFUSED');
    expect(screen.queryByTestId('response-size')).toBeNull();
  });

  it('warns when the body was truncated', () => {
    show({ truncated: true });
    expect(screen.getByTestId('response-truncated')).toBeTruthy();
  });

  it('shows binary images inline', () => {
    show({ contentType: 'image/png', bodyText: '', bodyBase64: 'iVBORw==' });
    expect(screen.getByTestId('response-image').getAttribute('src')).toBe(
      'data:image/png;base64,iVBORw==',
    );
  });

  it('previews SVG sent as text', () => {
    show({ contentType: 'image/svg+xml; charset=utf-8', bodyText: '<svg/>' });
    expect(screen.getByTestId('response-image').getAttribute('src')).toBe(
      'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E',
    );
  });

  it('shows the headers table and copies headers', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    show({
      headers: [
        ['content-type', 'application/json'],
        ['x-id', '7'],
      ],
    });
    fireEvent.click(screen.getByTestId('response-tab-headers'));
    expect(screen.getByTestId('response-tab-headers').textContent).toBe('Headers2');
    expect(screen.getByTestId('response-headers').textContent).toContain('x-id7');
    fireEvent.click(screen.getByTestId('copy-headers'));
    await waitFor(() => {
      expect(toasts()).toEqual(['success: Headers copied']);
    });
    expect(writeText).toHaveBeenCalledWith('content-type: application/json\nx-id: 7');
  });

  it('reports a failed copy', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: () => Promise.reject(new Error('denied')) },
    });
    show({});
    fireEvent.click(screen.getByTestId('response-tab-headers'));
    fireEvent.click(screen.getByTestId('copy-headers'));
    await waitFor(() => {
      expect(toasts()).toEqual(['error: Could not copy: denied']);
    });
  });

  it('shows the raw body for text and a size note for binary', () => {
    show({ bodyText: 'raw text', contentType: 'text/plain' });
    fireEvent.click(screen.getByTestId('response-tab-raw'));
    expect(
      editorView(screen.getByTestId('response-raw').parentElement ?? document).state.doc.toString(),
    ).toBe('raw text');
  });

  describe('binary bodies', () => {
    const binary = {
      contentType: 'application/pdf',
      bodyText: '',
      bodyBase64: 'JVBERg==',
      sizeBytes: 4,
    };

    it('shows the type and size with a raw-tab note', () => {
      show(binary);
      expect(screen.getByTestId('response-binary').textContent).toContain('application/pdf · 4 B');
      fireEvent.click(screen.getByTestId('response-tab-raw'));
      expect(screen.getByText('Binary content (4 B).')).toBeTruthy();
    });

    it('saves to a file named after the type and reports where', async () => {
      api.http.saveBody.mockResolvedValue('C:/dl/response.pdf');
      show(binary);
      fireEvent.click(screen.getByTestId('save-body-button'));
      await waitFor(() => {
        expect(toasts()).toEqual(['success: Saved to C:/dl/response.pdf']);
      });
      expect(api.http.saveBody).toHaveBeenCalledWith({
        base64: 'JVBERg==',
        fileName: 'response.pdf',
      });
    });

    it('uses .bin for an unknown type, says nothing when cancelled and reports failures', async () => {
      show({ ...binary, contentType: '' });
      expect(screen.getByTestId('response-binary').textContent).toContain('unknown type');
      fireEvent.click(screen.getByTestId('save-body-button'));
      await waitFor(() => {
        expect(api.http.saveBody).toHaveBeenCalledWith({
          base64: 'JVBERg==',
          fileName: 'response.bin',
        });
      });
      expect(toasts()).toEqual([]);

      api.http.saveBody.mockRejectedValue(new Error('EACCES'));
      fireEvent.click(screen.getByTestId('save-body-button'));
      await waitFor(() => {
        expect(toasts()).toEqual(['error: Could not save: EACCES']);
      });
    });

    it('strips a structured suffix from the extension', async () => {
      show({ ...binary, contentType: 'application/vnd.api+zip' });
      fireEvent.click(screen.getByTestId('save-body-button'));
      await waitFor(() => {
        expect(api.http.saveBody).toHaveBeenCalledWith(
          expect.objectContaining({ fileName: 'response.vnd.api' }),
        );
      });
    });
  });
});

describe('ResponsePane history', () => {
  const entry = (id: string, patch: Partial<HistoryEntry> = {}): HistoryEntry => ({
    id,
    timestamp: '2026-03-04T05:06:07.000Z',
    method: 'GET',
    url: '{{base}}/items',
    ...okResponse({ bodyText: `{"from":"${id}"}` }),
    ...patch,
  });

  it('lists saved responses and shows one read-only with a banner, then the latest again', async () => {
    api.history.list.mockResolvedValue([entry('h1'), entry('h2', { error: 'down', status: 0 })]);
    api.history.get.mockImplementation((_requestId, id) => Promise.resolve(entry(id)));
    show({ bodyText: '{"latest":true}' });
    fireEvent.click(screen.getByTestId('response-history-button'));
    expect(await screen.findByTestId('history-entry-1')).toBeTruthy();
    expect(screen.getByTestId('history-entry-1').textContent).toContain('Error');
    expect(api.history.list).toHaveBeenCalledWith('r1');
    fireEvent.click(screen.getByTestId('history-entry-0'));
    expect(api.history.get).toHaveBeenCalledWith('r1', 'h1');

    const banner = await screen.findByTestId('history-banner');
    expect(banner.textContent).toContain('Viewing history from');
    expect(banner.textContent).toContain('GET {{base}}/items');
    const preview = () =>
      editorView(
        screen.getByTestId('response-preview').parentElement ?? document,
      ).state.doc.toString();
    expect(preview()).toContain('"from": "h1"');

    fireEvent.click(screen.getByTestId('response-history-button'));
    fireEvent.click(await screen.findByTestId('history-latest'));
    expect(screen.queryByTestId('history-banner')).toBeNull();
    expect(preview()).toContain('"latest": true');

    act(() => {
      useTabs.getState().viewHistory('r1', entry('h3', { truncated: true }));
    });
    expect(screen.getByTestId('response-truncated').textContent).toContain('1 MB');
    fireEvent.click(screen.getByTestId('history-back'));
    expect(useTabs.getState().viewing).toEqual({});
  });

  it('shows inline tags of a past URL in friendly words', () => {
    render(<ResponsePane />);
    act(() => {
      useTabs.getState().viewHistory('r1', entry('h1', { url: 'http://x/{{$firstName}}' }));
    });
    expect(screen.getByTestId('history-banner').textContent).toContain(
      'GET http://x/{{Generated ⇒ First name}}',
    );
  });

  it('renders again only when an edit changes the shown URL', () => {
    const onRender = vi.fn();
    const url = 'http://x/{{$response requestId:r2 path:%24.id}}';
    const rename = (name: string, other: string) => {
      const items = [makeRequest({ id: 'r1', url: other }), makeRequest({ id: 'r2', name })];
      useWorkspace.setState({ projects: [makeProject({ id: 'p1', items })] });
    };
    rename('Create', '');
    useTabs.getState().viewHistory('r1', entry('h1', { url, bodyText: '{"a":1}' }));
    render(
      <Profiler id="pane" onRender={onRender}>
        <ResponsePane />
      </Profiler>,
    );
    expect(screen.getByTestId('response-pane').textContent).toContain('Create');
    onRender.mockClear();
    act(() => {
      rename('Create', 'http://typed');
    });
    expect(onRender).not.toHaveBeenCalled();
    act(() => {
      rename('Renamed', 'http://typed');
    });
    expect(screen.getByTestId('response-pane').textContent).toContain('Renamed');
  });

  it('reports an entry that is gone or cannot be loaded', async () => {
    api.history.list.mockResolvedValue([entry('h1')]);
    render(<ResponsePane />);
    fireEvent.click(screen.getByTestId('response-history-button'));
    fireEvent.click(await screen.findByTestId('history-entry-0'));
    await waitFor(() => {
      expect(toasts()).toContain('error: That response is no longer in the history.');
    });
    api.history.get.mockRejectedValue(new Error('disk'));
    fireEvent.click(screen.getByTestId('response-history-button'));
    fireEvent.click(await screen.findByTestId('history-entry-0'));
    await waitFor(() => {
      expect(toasts()).toContain('error: Could not load the response: disk');
    });
    expect(screen.queryByTestId('history-banner')).toBeNull();
  });

  it('shows only the last pick, and never paints over a newer response', async () => {
    api.history.list.mockResolvedValue([entry('h1'), entry('h2')]);
    const pending = new Map<string, (e: HistoryEntry) => void>();
    api.history.get.mockImplementation(
      (_r, id) => new Promise((resolve) => pending.set(id, resolve)),
    );
    show({ bodyText: '{"latest":true}' });
    const pick = async (i: number) => {
      fireEvent.click(screen.getByTestId('response-history-button'));
      fireEvent.click(await screen.findByTestId(`history-entry-${String(i)}`));
    };
    await pick(0);
    await pick(1);
    await act(async () => {
      pending.get('h2')?.(entry('h2'));
      pending.get('h1')?.(entry('h1')); // The slower, older pick arrives last.
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(useTabs.getState().viewing.r1?.id).toBe('h2');
    });

    // A pick still loading when a new response arrives is dropped.
    await pick(0);
    act(() => {
      useTabs.setState({ responses: { r1: okResponse({ bodyText: '{"newer":true}' }) } });
    });
    await act(async () => {
      pending.get('h1')?.(entry('h1'));
      await Promise.resolve();
    });
    expect(useTabs.getState().viewing.r1?.id).toBe('h2');
  });

  it('says when there is no history, and reports a failed load', async () => {
    render(<ResponsePane />);
    fireEvent.click(screen.getByTestId('response-history-button'));
    fireEvent.click(await screen.findByTestId('history-empty'));
    api.history.list.mockRejectedValue(new Error('disk'));
    fireEvent.click(screen.getByTestId('response-history-button'));
    await waitFor(() => {
      expect(toasts()).toContain('error: Could not load history: disk');
    });
  });
});
