import { useState } from 'react';
import { sourceSummary, type VariableKind } from '../../shared/dynamic';
import type { Id, Variable, VariableSource } from '../../shared/models';
import { requestName } from '../hooks/useVariables';
import { useWorkspace } from '../stores/workspace-store';
import { DynamicVariableEditor } from './modals/DynamicVariableEditor';
import { useRowReorder } from './row-reorder';

const BLANK: Variable = { key: '', value: '', secret: false, enabled: true };

/** The source a variable gets when its kind is switched (none for static). */
function newSource(kind: VariableKind): VariableSource | undefined {
  if (kind === 'generated') return { kind: 'generated', generator: 'uuid' };
  if (kind === 'response') {
    return {
      kind: 'response',
      requestId: '',
      from: 'body',
      path: '$',
      policy: 'expired',
      maxAge: 5,
      maxAgeUnit: 'minutes',
    };
  }
  return undefined;
}

/** The variable with another source (or none), keeping its static value. */
function withSource(row: Variable, source: VariableSource | undefined): Variable {
  const { key, value, secret, enabled } = row;
  return source ? { key, value, secret, enabled, source } : { key, value, secret, enabled };
}

/**
 * Variables editor: drag / enable / key / kind and value (masked when secret) / secret / delete.
 * A generated or from-response variable shows a summary; clicking it opens its editor.
 * `projectId`: these are that project's variables (their source requests are its requests).
 */
export function VariablesTable({
  rows,
  onChange,
  testId,
  projectId = null,
}: {
  rows: Variable[];
  onChange: (rows: Variable[]) => void;
  testId: string;
  projectId?: Id | null;
}) {
  const [revealed, setRevealed] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<number | null>(null);
  const projects = useWorkspace((s) => s.projects);
  const editingRow = editing === null ? undefined : rows[editing];
  const display = [...rows, BLANK];
  // Revealed state is per row index, so a reorder hides every value again.
  const { handleProps, rowProps } = useRowReorder(rows, onChange, () => {
    setRevealed(new Set());
    setEditing(null);
  });

  const put = (index: number, next: Variable): void => {
    onChange(index < rows.length ? rows.with(index, next) : [...rows, next]);
  };
  const edit = (index: number, patch: Partial<Variable>): void => {
    put(index, { ...(rows[index] ?? BLANK), ...patch });
  };

  return (
    <>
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
            const summary =
              row.source &&
              sourceSummary(
                row.source,
                row.source.kind === 'response'
                  ? requestName(projects, row.source.requestId)
                  : undefined,
              );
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
                  <div className="kv-file-cell">
                    <select
                      className="kv-kind"
                      aria-label="Variable kind"
                      data-testid={`${id}-kind`}
                      value={row.source?.kind ?? 'static'}
                      onChange={(e) => {
                        const kind = e.target.value as VariableKind;
                        put(i, withSource(row, newSource(kind)));
                        if (kind !== 'static') setEditing(i);
                      }}
                    >
                      <option value="static">Static</option>
                      <option value="generated">Generated</option>
                      <option value="response">From response</option>
                    </select>
                    {row.source ? (
                      <button
                        className="kv-input mono file-pick"
                        title={summary}
                        data-testid={`${id}-dynamic`}
                        onClick={() => {
                          setEditing(i);
                        }}
                      >
                        {summary}
                      </button>
                    ) : (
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
                    )}
                  </div>
                  {row.secret && !row.source && (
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
                            new Set(
                              [...prev].filter((j) => j !== i).map((j) => (j > i ? j - 1 : j)),
                            ),
                        );
                        setEditing(null);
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
      {editing !== null && editingRow?.source && (
        <DynamicVariableEditor
          variable={{ ...editingRow, source: editingRow.source }}
          projectId={projectId}
          onChange={(source) => {
            put(editing, withSource(editingRow, source));
          }}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </>
  );
}
