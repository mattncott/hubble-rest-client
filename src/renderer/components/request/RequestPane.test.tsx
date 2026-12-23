import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldText, setField } from '../../../../test/support/codemirror';
import { makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores } from '../../../../test/support/renderer';
import { findRequest } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { useWorkspace } from '../../stores/workspace-store';
import { RequestPane } from './RequestPane';

const stored = (id: string) => {
  const project = useWorkspace.getState().projects[0];
  return project && findRequest(project.items, id);
};

beforeEach(() => {
  installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        items: [
          makeRequest({
            id: 'plain',
            name: 'Plain',
            params: [
              { key: 'a', value: '1', enabled: true },
              { key: '', value: 'x', enabled: true },
              { key: 'b', value: '2', enabled: false },
            ],
            headers: [{ key: 'X', value: 'y', enabled: true }],
          }),
          makeRequest({
            id: 'rich',
            name: 'Rich',
            method: 'POST',
            body: { type: 'json', text: '{}' },
            auth: { type: 'bearer', token: 't' },
            docs: 'Notes',
          }),
        ],
      }),
    ],
  });
});

const tab = (id: string) => screen.getByTestId(`request-tab-${id}`);

describe('RequestPane', () => {
  it('shows a hint when no request is open', () => {
    const onNew = vi.fn();
    render(<RequestPane onNewRequest={onNew} />);
    expect(screen.getByTestId('request-empty')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tab-new'));
    expect(onNew).toHaveBeenCalled();
  });

  it('starts on Params with counts of enabled, named rows', () => {
    useTabs.getState().open('p1', 'plain', false);
    render(<RequestPane onNewRequest={vi.fn()} />);
    expect(tab('params').getAttribute('aria-selected')).toBe('true');
    expect(tab('params').textContent).toBe('Params1');
    expect(tab('headers').textContent).toBe('Headers1');
    expect(tab('body').querySelector('.indicator')).toBeNull();
  });

  it('starts on Body when there is one, with dots for body, auth and docs', () => {
    useTabs.getState().open('p1', 'rich', false);
    render(<RequestPane onNewRequest={vi.fn()} />);
    expect(tab('body').getAttribute('aria-selected')).toBe('true');
    for (const id of ['body', 'auth', 'docs'])
      expect(tab(id).querySelector('.indicator')).not.toBeNull();
    expect(screen.getByTestId('body-type')).toBeTruthy();
  });

  it('edits go to the store and pin a preview tab', () => {
    useTabs.getState().open('p1', 'plain', false);
    render(<RequestPane onNewRequest={vi.fn()} />);
    setField('params-row-0-value', '9');
    expect(stored('plain')?.params[0]?.value).toBe('9');
    expect(useTabs.getState().tabs[0]?.preview).toBe(false);

    fireEvent.click(tab('headers'));
    setField('headers-row-0-key', 'X-New');
    expect(stored('plain')?.headers[0]?.key).toBe('X-New');

    fireEvent.click(tab('auth'));
    expect(screen.getByTestId('auth-type')).toBeTruthy();
  });

  it("switching tabs never brings one request's text into another's fields", () => {
    useTabs.getState().open('p1', 'plain', true);
    useTabs.getState().open('p1', 'rich', true);
    render(<RequestPane onNewRequest={vi.fn()} />);
    fireEvent.click(tab('headers'));
    setField('headers-row-0-value', 'rich only');
    act(() => {
      useTabs.getState().activate('plain');
    });
    fireEvent.click(tab('headers'));
    expect(fieldText('headers-row-0-value')).toBe('y');
    const undo = { key: 'z', ctrlKey: true };
    fireEvent.keyDown(screen.getByTestId('headers-row-0-value'), undo);
    fireEvent.keyDown(screen.getByTestId('url-input'), undo);
    expect(fieldText('headers-row-0-value')).toBe('y');
    expect(stored('plain')).toMatchObject({ url: 'http://localhost/', headers: [{ value: 'y' }] });
    expect(stored('rich')?.headers).toEqual([{ key: '', value: 'rich only', enabled: true }]);
  });

  it('edits and clears the docs', () => {
    useTabs.getState().open('p1', 'rich', true);
    render(<RequestPane onNewRequest={vi.fn()} />);
    fireEvent.click(tab('docs'));
    expect(screen.getByTestId('docs-editor')).toHaveProperty('value', 'Notes');
    fireEvent.change(screen.getByTestId('docs-editor'), { target: { value: 'More' } });
    expect(stored('rich')?.docs).toBe('More');
    fireEvent.change(screen.getByTestId('docs-editor'), { target: { value: '' } });
    expect(stored('rich')).toBeDefined();
    expect(stored('rich')).not.toHaveProperty('docs');
  });
});
