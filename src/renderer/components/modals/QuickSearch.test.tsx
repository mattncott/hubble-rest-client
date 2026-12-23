import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeFolder, makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores } from '../../../../test/support/renderer';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { QuickSearch } from './QuickSearch';

beforeEach(() => {
  installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        name: 'Shop',
        items: [
          makeFolder([makeRequest({ id: 'r1', name: 'List orders', url: '{{base}}/orders' })], {
            name: 'Orders',
          }),
          makeRequest({ id: 'r2', name: 'Health', url: '/health', method: 'HEAD' }),
        ],
      }),
    ],
  });
  useUi.getState().openModal({ kind: 'quick-search' });
});

const search = (text: string) => {
  fireEvent.change(screen.getByTestId('quick-search-input'), { target: { value: text } });
};
const results = () => screen.queryAllByRole('option').map((o) => o.dataset.testid);

describe('QuickSearch', () => {
  it('lists every request with its folder path', () => {
    render(<QuickSearch />);
    expect(results()).toEqual(['quick-search-result-r1', 'quick-search-result-r2']);
    expect(screen.getByText('Shop / Orders')).toBeTruthy();
  });

  it('matches all terms against name, URL and path', () => {
    render(<QuickSearch />);
    search('shop ORDERS');
    expect(results()).toEqual(['quick-search-result-r1']);
    search('/health');
    expect(results()).toEqual(['quick-search-result-r2']);
    search('zzz');
    expect(results()).toEqual([]);
    expect(screen.getByText('No matching requests.')).toBeTruthy();
  });

  it('finds an inline tag by the words it shows, not by its encoded text', () => {
    const url = '/{{$response requestId:src path:%24.id}}';
    const items = [makeRequest({ id: 'src', name: 'Create' }), makeRequest({ id: 'use', url })];
    resetStores({ projects: [makeProject({ items })] });
    render(<QuickSearch />);
    search('response create $.id');
    expect(results()).toEqual(['quick-search-result-use']);
    search('requestId');
    expect(results()).toEqual([]);
  });

  it('moves the highlight with the arrows and opens the highlighted request with Enter', () => {
    render(<QuickSearch />);
    const input = screen.getByTestId('quick-search-input');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByTestId('quick-search-result-r2').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'a' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useTabs.getState().tabs).toEqual([{ projectId: 'p1', requestId: 'r1', preview: false }]);
    expect(useUi.getState()).toMatchObject({
      modal: null,
      selection: { projectId: 'p1', itemId: 'r1' },
    });
  });

  it('opens a result on click, highlighting it on hover', () => {
    render(<QuickSearch />);
    fireEvent.mouseEnter(screen.getByTestId('quick-search-result-r2'));
    expect(screen.getByTestId('quick-search-result-r2').className).toBe('active');
    fireEvent.click(screen.getByTestId('quick-search-result-r2'));
    expect(useTabs.getState().activeId).toBe('r2');
  });

  it('Enter with no results does nothing', () => {
    render(<QuickSearch />);
    search('zzz');
    fireEvent.keyDown(screen.getByTestId('quick-search-input'), { key: 'Enter' });
    expect(useUi.getState().modal).toEqual({ kind: 'quick-search' });
  });
});
