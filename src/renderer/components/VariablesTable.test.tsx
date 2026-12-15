import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Variable } from '../../shared/models';
import { VariablesTable } from './VariablesTable';

const rows: Variable[] = [
  { key: 'host', value: 'x.test', secret: false, enabled: true },
  { key: 'token', value: 's3cret', secret: true, enabled: false },
];

function setup() {
  const onChange = vi.fn<(rows: Variable[]) => void>();
  render(<VariablesTable rows={rows} onChange={onChange} testId="vars" />);
  return () => onChange.mock.lastCall?.[0];
}

describe('VariablesTable', () => {
  it('masks secret values until revealed, and hides them again', () => {
    setup();
    expect(screen.getByTestId('vars-row-0-value')).toHaveProperty('type', 'text');
    expect(screen.queryByTestId('vars-row-0-reveal')).toBeNull();
    const secret = screen.getByTestId('vars-row-1-value');
    expect(secret).toHaveProperty('type', 'password');

    fireEvent.click(screen.getByTestId('vars-row-1-reveal'));
    expect(secret).toHaveProperty('type', 'text');
    expect(screen.getByLabelText('Hide value')).toBeTruthy();
    fireEvent.click(screen.getByTestId('vars-row-1-reveal'));
    expect(secret).toHaveProperty('type', 'password');
  });

  it('edits name, value, secret and enabled flags', () => {
    const last = setup();
    fireEvent.change(screen.getByTestId('vars-row-0-key'), { target: { value: 'h' } });
    expect(last()?.[0]?.key).toBe('h');
    fireEvent.change(screen.getByTestId('vars-row-0-value'), { target: { value: 'y' } });
    expect(last()?.[0]?.value).toBe('y');
    fireEvent.click(screen.getByTestId('vars-row-0-secret'));
    expect(last()?.[0]?.secret).toBe(true);
    fireEvent.click(screen.getByTestId('vars-row-1-enabled'));
    expect(last()?.[1]?.enabled).toBe(true);
  });

  it('adds a row from the blank row and deletes rows', () => {
    const last = setup();
    expect(screen.getByTestId('vars-row-2-key')).toHaveProperty('placeholder', 'New variable');
    fireEvent.change(screen.getByTestId('vars-row-2-key'), { target: { value: 'new' } });
    expect(last()).toEqual([...rows, { key: 'new', value: '', secret: false, enabled: true }]);
    fireEvent.click(screen.getByTestId('vars-row-0-delete'));
    expect(last()).toEqual([rows[1]]);
  });

  it('reorders with the keyboard and masks every secret again', () => {
    const last = setup();
    fireEvent.click(screen.getByTestId('vars-row-1-reveal'));
    expect(screen.getByTestId('vars-row-1-value')).toHaveProperty('type', 'text');
    fireEvent.keyDown(screen.getByTestId('vars-row-1-key'), { key: 'ArrowUp', altKey: true });
    expect(last()?.map((v) => v.key)).toEqual(['token', 'host']);
    expect(screen.getByTestId('vars-row-1-value')).toHaveProperty('type', 'password');
    expect(screen.getByTestId('vars-row-0-drag')).toHaveProperty('draggable', true);
  });
});
