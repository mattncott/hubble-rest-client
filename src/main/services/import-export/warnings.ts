/** Import warnings grouped by type, e.g. `{ "Scripts dropped": ["Login"] }`. */
export type Warnings = Record<string, string[]>;

export function addWarning(warnings: Warnings, type: string, subject: string): void {
  (warnings[type] ??= []).push(subject);
}
