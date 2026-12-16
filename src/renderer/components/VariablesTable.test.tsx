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

describe('VariablesTable: dynamic variables', () => {
  const uuid: Variable = {
    key: 'id',
    value: 'kept',
    secret: true,
    enabled: true,
    source: { kind: 'generated', generator: 'uuid' },
  };

  function setupDynamic(initial: Variable[]) {
    let current = initial;
    const onChange = vi.fn((next: Variable[]) => {
      current = next;
      view.rerender(<VariablesTable rows={current} onChange={onChange} testId="vars" />);
    });
    const view = render(<VariablesTable rows={current} onChange={onChange} testId="vars" />);
    return () => current;
  }

  it('switches the kind, opening the editor, and back to static keeping the value', () => {
    const rowsNow = setupDynamic([{ key: 'host', value: 'x.test', secret: false, enabled: true }]);
    fireEvent.change(screen.getByTestId('vars-row-0-kind'), { target: { value: 'generated' } });
    expect(rowsNow()[0]?.source).toEqual({ kind: 'generated', generator: 'uuid' });
    expect(screen.getByTestId('dynamic-editor')).toBeTruthy();
    fireEvent.change(screen.getByTestId('dynamic-generator'), { target: { value: 'integer' } });
    expect(screen.getByTestId('vars-row-0-dynamic').textContent).toBe('Random integer · 0–1000');
    fireEvent.click(screen.getByTestId('dynamic-done'));
    expect(screen.queryByTestId('dynamic-editor')).toBeNull();

    fireEvent.change(screen.getByTestId('vars-row-0-kind'), { target: { value: 'static' } });
    expect(rowsNow()[0]).toEqual({ key: 'host', value: 'x.test', secret: false, enabled: true });

    fireEvent.change(screen.getByTestId('vars-row-0-kind'), { target: { value: 'response' } });
    const summary = screen.getByTestId('vars-row-0-dynamic');
    expect(summary.textContent).toBe('No request picked → $ · when expired 5m');
    expect(summary.getAttribute('title')).toBe(summary.textContent);
  });

  it('shows a summary instead of a (secret) value and opens the editor on click', () => {
    setupDynamic([uuid]);
    expect(screen.queryByTestId('vars-row-0-value')).toBeNull();
    expect(screen.queryByTestId('vars-row-0-reveal')).toBeNull();
    fireEvent.click(screen.getByTestId('vars-row-0-dynamic'));
    expect(screen.getByTestId('dynamic-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('vars-row-0-delete'));
    expect(screen.queryByTestId('dynamic-editor')).toBeNull();
  });

  it('adds a dynamic variable from the blank row', () => {
    const rowsNow = setupDynamic([]);
    fireEvent.change(screen.getByTestId('vars-row-0-kind'), { target: { value: 'generated' } });
    expect(rowsNow()).toEqual([
      {
        key: '',
        value: '',
        secret: false,
        enabled: true,
        source: { kind: 'generated', generator: 'uuid' },
      },
    ]);
  });
});

describe('VariablesTable: deleted source request', () => {
  it('says the source request was deleted', () => {
    render(
      <VariablesTable
        rows={[
          {
            key: 't',
            value: '',
            secret: false,
            enabled: true,
            source: {
              kind: 'response',
              requestId: 'gone',
              from: 'body',
              path: '$.id',
              policy: 'always',
              maxAge: 0,
              maxAgeUnit: 'seconds',
            },
          },
        ]}
        onChange={vi.fn()}
        testId="vars"
      />,
    );
    expect(screen.getByTestId('vars-row-0-dynamic').textContent).toBe(
      'Deleted request → $.id · always',
    );
  });
});
