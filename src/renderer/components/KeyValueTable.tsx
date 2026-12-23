import type { ReactNode } from 'react';
import type { Id, KeyValue } from '../../shared/models';
import { SingleLineInput } from './editor/SingleLineInput';
import { useRowReorder } from './row-reorder';

/** What every row needs; multipart fields add a `kind`. */
interface KeyRow {
  key: string;
  value: string;
  enabled: boolean;
  description?: string;
}

interface KeyValueTableProps<T extends KeyRow> {
  /** Whose variables and requests keys and values can use. */
  projectId: Id | undefined;
  rows: T[];
  onChange: (rows: T[]) => void;
  /** Prefix for data-testid attributes, e.g. `params` → `params-row-0-key`. */
  testId: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  /** The trailing blank row; needed when rows have more fields than KeyValue. */
  blank?: T;
  /** Replaces the value input (multipart: text or file). */
  renderValue?: (row: T, edit: (patch: Partial<T>) => void, id: string) => ReactNode;
}

const BLANK: KeyValue = { key: '', value: '', enabled: true };

/**
 * Drag / enable / key / value / description / delete rows. Typing in the trailing blank row adds
 * one; rows reorder by dragging the handle or with Alt+ArrowUp/Down.
 */
export function KeyValueTable<T extends KeyRow = KeyValue>({
  projectId,
  rows,
  onChange,
  testId,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  blank = BLANK as T,
  renderValue,
}: KeyValueTableProps<T>) {
  const display = [...rows, blank];
  const { handleProps, rowProps } = useRowReorder(rows, onChange);

  const edit = (index: number, patch: Partial<T>): void => {
    const current = rows[index] ?? blank;
    const next = { ...current, ...patch };
    if (patch.description === '') delete next.description;
    onChange(index < rows.length ? rows.with(index, next) : [...rows, next]);
  };

  return (
    <table className="kv-table" data-testid={`${testId}-table`}>
      <thead>
        <tr>
          <th className="kv-drag" aria-label="Reorder" />
          <th className="kv-check" aria-label="Enabled" />
          <th className="kv-key">{keyPlaceholder}</th>
          <th className="kv-value">{valuePlaceholder}</th>
          <th className="kv-desc">Description</th>
          <th className="kv-delete" aria-label="Delete" />
        </tr>
      </thead>
      <tbody>
        {display.map((row, i) => {
          const isBlank = i === rows.length;
          const id = `${testId}-row-${i}`;
          return (
            <tr key={i} className={row.enabled ? undefined : 'disabled'} {...rowProps(i)}>
              <td className="kv-drag">
                {!isBlank && (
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
                {!isBlank && (
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    aria-label="Enabled"
                    data-testid={`${id}-enabled`}
                    onChange={(e) => {
                      edit(i, { enabled: e.target.checked } as Partial<T>);
                    }}
                  />
                )}
              </td>
              <td>
                {/* ponytail: two editors per row cost about 5 ms per row when the table opens;
                    mount them on focus if big tables matter. */}
                <SingleLineInput
                  projectId={projectId}
                  className="kv-input mono"
                  value={row.key}
                  placeholder={isBlank ? `New ${keyPlaceholder.toLowerCase()}` : keyPlaceholder}
                  label={keyPlaceholder}
                  testId={`${id}-key`}
                  onChange={(key) => {
                    edit(i, { key } as Partial<T>);
                  }}
                />
              </td>
              <td>
                {renderValue ? (
                  renderValue(
                    row,
                    (patch) => {
                      edit(i, patch);
                    },
                    id,
                  )
                ) : (
                  <SingleLineInput
                    projectId={projectId}
                    className="kv-input mono"
                    value={row.value}
                    placeholder={valuePlaceholder}
                    label={valuePlaceholder}
                    testId={`${id}-value`}
                    onChange={(value) => {
                      edit(i, { value } as Partial<T>);
                    }}
                  />
                )}
              </td>
              <td>
                <input
                  className="kv-input"
                  value={row.description ?? ''}
                  placeholder="Description"
                  aria-label="Description"
                  data-testid={`${id}-description`}
                  onChange={(e) => {
                    edit(i, { description: e.target.value } as Partial<T>);
                  }}
                />
              </td>
              <td className="kv-delete">
                {!isBlank && (
                  <button
                    className="icon-button"
                    aria-label="Delete row"
                    data-testid={`${id}-delete`}
                    onClick={() => {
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
