/**
 * Schema migrations for the JSON data files. Each file stores `schemaVersion`;
 * on load, `migrate` runs every step from the file's version up to CURRENT_SCHEMA_VERSION.
 *
 * To change the on-disk shape: bump CURRENT_SCHEMA_VERSION and add a step keyed by the
 * version it upgrades *from*, e.g. `1: (doc) => ({ ...doc, newField: [] })`.
 */
export const CURRENT_SCHEMA_VERSION = 1;

export type FileKind = 'project' | 'environments' | 'settings' | 'history' | 'cookies';
type MigrationStep = (doc: Record<string, unknown>, kind: FileKind) => Record<string, unknown>;

export const MIGRATIONS: Record<number, MigrationStep> = {};

export function migrate(
  doc: Record<string, unknown>,
  kind: FileKind,
  steps: Record<number, MigrationStep> = MIGRATIONS,
  target: number = CURRENT_SCHEMA_VERSION,
): Record<string, unknown> {
  const version = doc.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new Error(`Invalid schemaVersion in ${kind} file`);
  }
  if (version > target) {
    // Never downgrade: a newer app wrote this file.
    throw new Error(`${kind} file has schemaVersion ${version}, newer than supported ${target}`);
  }
  let current = doc;
  for (let v = version; v < target; v++) {
    const step = steps[v];
    if (!step) throw new Error(`No migration from schemaVersion ${v} for ${kind} file`);
    current = { ...step(current, kind), schemaVersion: v + 1 };
  }
  return current;
}
