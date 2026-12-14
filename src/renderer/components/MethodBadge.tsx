import { STANDARD_METHODS } from '../../shared/models';

const SHORT: Record<string, string> = { PATCH: 'PTCH', DELETE: 'DEL', OPTIONS: 'OPT' };

/** Bold monospace method label in the method's colour (ui-design.md §2). */
export function MethodBadge({ method, short = false }: { method: string; short?: boolean }) {
  const upper = method.toUpperCase();
  const known = (STANDARD_METHODS as readonly string[]).includes(upper);
  const label = short ? (SHORT[upper] ?? upper.slice(0, 4)) : upper;
  return (
    <span
      className={`method ${known ? `method-${upper.toLowerCase()}` : 'method-custom'}`}
      title={upper}
    >
      {label}
    </span>
  );
}
