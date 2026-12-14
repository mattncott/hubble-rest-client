import type { KeyValue } from '../../shared/models';

interface KeyValueTableProps {
  rows: KeyValue[];
  onChange: (rows: KeyValue[]) => void;
  /** Prefix for data-testid attributes, e.g. `params` → `params-row-0-key`. */
  testId: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}

const BLANK: KeyValue = { key: '', value: '', enabled: true };

/** Enable / key / value / description / delete rows. Typing in the trailing blank row adds one. */
export function KeyValueTable({
  rows,
  onChange,
  testId,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
}: KeyValueTableProps) {
  const display = [...rows, BLANK];

  const edit = (index: number, patch: Partial<KeyValue>): void => {
    const current = rows[index] ?? BLANK;
    const next = { ...current, ...patch };
    if (patch.description === '') delete next.description;
    onChange(index < rows.length ? rows.with(index, next) : [...rows, next]);
  };

  return (
    <table className="kv-table" data-testid={`${testId}-table`}>
      <thead>
        <tr>
          <th className="kv-check" aria-label="Enabled" />
          <th>{keyPlaceholder}</th>
          <th>{valuePlaceholder}</th>
          <th>Description</th>
          <th className="kv-delete" aria-label="Delete" />
        </tr>
      </thead>
      <tbody>
        {display.map((row, i) => {
          const blank = i === rows.length;
          const id = `${testId}-row-${i}`;
          return (
            <tr key={i} className={row.enabled ? undefined : 'disabled'}>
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
                  placeholder={blank ? `New ${keyPlaceholder.toLowerCase()}` : keyPlaceholder}
                  aria-label={keyPlaceholder}
                  data-testid={`${id}-key`}
                  onChange={(e) => {
                    edit(i, { key: e.target.value });
                  }}
                />
              </td>
              <td>
                <input
                  className="kv-input mono"
                  value={row.value}
                  placeholder={valuePlaceholder}
                  aria-label={valuePlaceholder}
                  data-testid={`${id}-value`}
                  onChange={(e) => {
                    edit(i, { value: e.target.value });
                  }}
                />
              </td>
              <td>
                <input
                  className="kv-input"
                  value={row.description ?? ''}
                  placeholder="Description"
                  aria-label="Description"
                  data-testid={`${id}-description`}
                  onChange={(e) => {
                    edit(i, { description: e.target.value });
                  }}
                />
              </td>
              <td className="kv-delete">
                {!blank && (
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
