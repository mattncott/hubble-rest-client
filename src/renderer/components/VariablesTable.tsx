import { useState } from 'react';
import type { Variable } from '../../shared/models';
import { useRowReorder } from './row-reorder';

const BLANK: Variable = { key: '', value: '', secret: false, enabled: true };

/** Variables editor: drag / enable / key / value (masked when secret) / secret toggle / delete. */
export function VariablesTable({
  rows,
  onChange,
  testId,
}: {
  rows: Variable[];
  onChange: (rows: Variable[]) => void;
  testId: string;
}) {
  const [revealed, setRevealed] = useState<Set<number>>(new Set());
  const display = [...rows, BLANK];
  // Revealed state is per row index, so a reorder hides every value again.
  const { handleProps, rowProps } = useRowReorder(rows, onChange, () => {
    setRevealed(new Set());
  });

  const edit = (index: number, patch: Partial<Variable>): void => {
    const next = { ...(rows[index] ?? BLANK), ...patch };
    onChange(index < rows.length ? rows.with(index, next) : [...rows, next]);
  };

  return (
    <table className="kv-table" data-testid={`${testId}-table`}>
      <thead>
        <tr>
          <th className="kv-drag" aria-label="Reorder" />
          <th className="kv-check" aria-label="Enabled" />
          <th>Variable</th>
          <th>Value</th>
          <th className="kv-secret">Secret</th>
          <th className="kv-delete" aria-label="Delete" />
        </tr>
      </thead>
      <tbody>
        {display.map((row, i) => {
          const blank = i === rows.length;
          const id = `${testId}-row-${i}`;
          const masked = row.secret && !revealed.has(i);
          return (
            <tr key={i} className={row.enabled ? undefined : 'disabled'} {...rowProps(i)}>
              <td className="kv-drag">
                {!blank && (
                  <span
                    className="drag-handle"
                    title="Drag to reorder (or Alt+↑/↓)"
                    data-testid={`${id}-drag`}
                    {...handleProps(i)}
                  >
                    ⋮⋮
                  </span>
                )}
              </td>
              <td className="kv-check">
                {!blank && (
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    aria-label="Enabled"
                    data-testid={`${id}-enabled`}
                    onChange={(e) => {
                      edit(i, { enabled: e.target.checked });
                    }}
                  />
                )}
              </td>
              <td>
                <input
                  className="kv-input mono"
                  value={row.key}
                  placeholder={blank ? 'New variable' : 'Variable'}
                  aria-label="Variable name"
                  data-testid={`${id}-key`}
                  onChange={(e) => {
                    edit(i, { key: e.target.value });
                  }}
                />
              </td>
              <td className="kv-value-cell">
                <input
                  className="kv-input mono"
                  type={masked ? 'password' : 'text'}
                  value={row.value}
                  placeholder="Value"
                  aria-label="Variable value"
                  data-testid={`${id}-value`}
                  onChange={(e) => {
                    edit(i, { value: e.target.value });
                  }}
                />
                {row.secret && (
                  <button
                    className="icon-button reveal"
                    aria-label={masked ? 'Show value' : 'Hide value'}
                    data-testid={`${id}-reveal`}
                    onClick={() => {
                      setRevealed((s) => {
                        const next = new Set(s);
                        if (next.has(i)) next.delete(i);
                        else next.add(i);
                        return next;
                      });
                    }}
                  >
                    {masked ? '◉' : '○'}
                  </button>
                )}
              </td>
              <td className="kv-secret">
                {!blank && (
                  <input
                    type="checkbox"
                    checked={row.secret}
                    aria-label="Secret"
                    data-testid={`${id}-secret`}
                    onChange={(e) => {
                      edit(i, { secret: e.target.checked });
                    }}
                  />
                )}
              </td>
              <td className="kv-delete">
                {!blank && (
                  <button
                    className="icon-button"
                    aria-label="Delete variable"
                    data-testid={`${id}-delete`}
                    onClick={() => {
                      // Revealed state is per row index: shift it with the rows that move up.
                      setRevealed(
                        (prev) =>
                          new Set([...prev].filter((j) => j !== i).map((j) => (j > i ? j - 1 : j))),
                      );
                      onChange(rows.filter((_, j) => j !== i));
                    }}
                  >
                    ✕
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
