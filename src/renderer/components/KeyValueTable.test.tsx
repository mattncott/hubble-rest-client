import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fieldText, setField } from '../../../test/support/codemirror';
import type { KeyValue } from '../../shared/models';
import { KeyValueTable } from './KeyValueTable';

const rows: KeyValue[] = [
  { key: 'a', value: '1', enabled: true, description: 'first' },
  { key: 'b', value: '2', enabled: false },
];

function setup(initial = rows) {
  const onChange = vi.fn<(rows: KeyValue[]) => void>();
  render(
    <KeyValueTable
      projectId="p"
      rows={initial}
      onChange={onChange}
      testId="kv"
      keyPlaceholder="Header"
    />,
  );
  const last = () => onChange.mock.lastCall?.[0];
  return { onChange, last };
}
const type = (testId: string, value: string) => {
  if (testId.endsWith('-description')) {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  } else setField(testId, value);
};

describe('KeyValueTable', () => {
  it('renders every row plus a trailing blank row without checkbox or delete', () => {
    setup();
    expect(fieldText('kv-row-0-key')).toBe('a');
    expect(screen.getByTestId('kv-row-0-description')).toHaveProperty('value', 'first');
    expect(screen.getByTestId('kv-row-1-enabled')).toHaveProperty('checked', false);
    expect(screen.getByTestId('kv-row-2-key').getAttribute('aria-placeholder')).toBe('New header');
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
      return <KeyValueTable projectId="p" rows={state} onChange={setState} testId="kv" />;
    }
    render(<Host />);
    type('kv-row-0-key', 'x');
    type('kv-row-1-key', 'y');
    expect(fieldText('kv-row-0-key')).toBe('x');
    expect(fieldText('kv-row-1-key')).toBe('y');
    expect(fieldText('kv-row-2-key')).toBe('');
  });
});

describe('KeyValueTable reordering', () => {
  const three: KeyValue[] = [
    { key: 'a', value: '1', enabled: true },
    { key: 'b', value: '2', enabled: true },
    { key: 'c', value: '3', enabled: true },
  ];
  const dataTransfer = () => ({ setData: vi.fn(), effectAllowed: '' });

  it('drags a row by its handle onto another row', () => {
    const { last } = setup(three);
    expect(screen.queryByTestId('kv-row-3-drag')).toBeNull(); // The blank row has no handle.
    const dt = dataTransfer();
    fireEvent.dragStart(screen.getByTestId('kv-row-0-drag'), { dataTransfer: dt });
    // A private type, so the index is never dropped into a text field as text.
    expect(dt.setData).toHaveBeenCalledExactlyOnceWith('application/x-hubble-row', '0');
    const target = screen.getByTestId('kv-row-2-key').closest('tr') as HTMLElement;
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    expect(last()?.map((r) => r.key)).toEqual(['b', 'c', 'a']);
  });

  it('ignores drops without a drag, and onto the blank row', () => {
    const { onChange } = setup(three);
    const blank = screen.getByTestId('kv-row-3-key').closest('tr') as HTMLElement;
    fireEvent.drop(blank);
    fireEvent.dragStart(screen.getByTestId('kv-row-0-drag'), { dataTransfer: dataTransfer() });
    fireEvent.dragOver(blank);
    fireEvent.drop(blank);
    fireEvent.dragEnd(screen.getByTestId('kv-row-0-drag'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('moves the focused row with Alt+ArrowUp/Down, and focus follows it', async () => {
    function Stateful() {
      const [state, setState] = useState(three);
      return <KeyValueTable projectId="p" rows={state} onChange={setState} testId="kv" />;
    }
    render(<Stateful />);
    const key = screen.getByTestId('kv-row-0-key');
    key.focus();
    fireEvent.keyDown(key, { key: 'ArrowDown', altKey: true });
    expect(fieldText('kv-row-1-key')).toBe('a');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId('kv-row-1-key'));
    });
    fireEvent.keyDown(screen.getByTestId('kv-row-1-key'), { key: 'ArrowUp', altKey: true });
    expect(fieldText('kv-row-0-key')).toBe('a');
    // No move past the ends, and plain arrows do nothing.
    fireEvent.keyDown(screen.getByTestId('kv-row-0-key'), { key: 'ArrowUp', altKey: true });
    fireEvent.keyDown(screen.getByTestId('kv-row-0-key'), { key: 'ArrowDown' });
    expect(fieldText('kv-row-0-key')).toBe('a');
  });

  it('ignores Alt+arrows pressed in the settings dialog of a tag in the row', () => {
    const rows = [
      { key: 'a', value: '{{$response}}', enabled: true },
      { key: 'b', value: '', enabled: true },
    ];
    const { onChange } = setup(rows);
    fireEvent.click(screen.getByTestId('tag-chip'));
    fireEvent.keyDown(screen.getByTestId('dynamic-request'), { key: 'ArrowDown', altKey: true });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId('kv-row-0-value'), { key: 'ArrowDown', altKey: true });
    expect(onChange).toHaveBeenCalledOnce();
  });
});
