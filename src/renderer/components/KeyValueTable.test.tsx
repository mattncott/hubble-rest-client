import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { KeyValue } from '../../shared/models';
import { KeyValueTable } from './KeyValueTable';

const rows: KeyValue[] = [
  { key: 'a', value: '1', enabled: true, description: 'first' },
  { key: 'b', value: '2', enabled: false },
];

function setup(initial = rows) {
  const onChange = vi.fn<(rows: KeyValue[]) => void>();
  render(<KeyValueTable rows={initial} onChange={onChange} testId="kv" keyPlaceholder="Header" />);
  const last = () => onChange.mock.lastCall?.[0];
  return { onChange, last };
}
const type = (testId: string, value: string) => {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
};

describe('KeyValueTable', () => {
  it('renders every row plus a trailing blank row without checkbox or delete', () => {
    setup();
    expect(screen.getByTestId('kv-row-0-key')).toHaveProperty('value', 'a');
    expect(screen.getByTestId('kv-row-0-description')).toHaveProperty('value', 'first');
    expect(screen.getByTestId('kv-row-1-enabled')).toHaveProperty('checked', false);
    expect(screen.getByTestId('kv-row-2-key')).toHaveProperty('placeholder', 'New header');
    expect(screen.queryByTestId('kv-row-2-enabled')).toBeNull();
    expect(screen.queryByTestId('kv-row-2-delete')).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Header' })).toBeTruthy();
  });

  it('typing in the blank row appends a new enabled row', () => {
    const { last } = setup();
    type('kv-row-2-key', 'c');
    expect(last()).toEqual([...rows, { key: 'c', value: '', enabled: true }]);
    type('kv-row-2-value', 'v');
    expect(last()?.[2]).toEqual({ key: '', value: 'v', enabled: true });
  });

  it('edits keys, values, descriptions and the enabled flag in place', () => {
    const { last } = setup();
    type('kv-row-0-value', '9');
    expect(last()?.[0]).toEqual({ ...rows[0], value: '9' });
    type('kv-row-1-key', 'bb');
    expect(last()?.[1]).toEqual({ ...rows[1], key: 'bb' });
    fireEvent.click(screen.getByTestId('kv-row-1-enabled'));
    expect(last()?.[1]).toEqual({ ...rows[1], enabled: true });
    type('kv-row-1-description', 'note');
    expect(last()?.[1]).toEqual({ ...rows[1], description: 'note' });
  });

  it('removes the description key when it is cleared', () => {
    const { last } = setup();
    type('kv-row-0-description', '');
    expect(last()?.[0]).toEqual({ key: 'a', value: '1', enabled: true });
  });

  it('deletes a row', () => {
    const { last } = setup();
    fireEvent.click(screen.getByTestId('kv-row-0-delete'));
    expect(last()).toEqual([rows[1]]);
  });

  it('works as a controlled component', () => {
    function Host() {
      const [state, setState] = useState<KeyValue[]>([]);
      return <KeyValueTable rows={state} onChange={setState} testId="kv" />;
    }
    render(<Host />);
    type('kv-row-0-key', 'x');
    type('kv-row-1-key', 'y');
    expect(screen.getByTestId('kv-row-0-key')).toHaveProperty('value', 'x');
    expect(screen.getByTestId('kv-row-1-key')).toHaveProperty('value', 'y');
    expect(screen.getByTestId('kv-row-2-key')).toHaveProperty('value', '');
  });
});
