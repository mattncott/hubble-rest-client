import { statusClass } from './format';

/** Status code pill coloured by class; network errors are grey and show the message. */
export function StatusPill({
  status,
  statusText,
  error,
}: {
  status: number;
  statusText: string;
  error?: string;
}) {
  const cls = statusClass(status, error);
  const label = error ?? `${status} ${statusText}`.trim();
  return (
    <span className={`status-pill status-${cls}`} data-testid="status-pill" title={label}>
      {error ? 'Error' : label}
    </span>
  );
}
