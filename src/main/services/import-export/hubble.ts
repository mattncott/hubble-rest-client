/** The `.hubble.json` export format (data-model.md §4). */
import { z } from 'zod';
import type { Environment, HubbleExport, Project } from '../../../shared/models';
import { environmentSchema, projectSchema } from '../../../shared/schemas';

export const HUBBLE_FORMAT = 'hubble-rest-client';

const hubbleExportSchema = z.object({
  format: z.literal(HUBBLE_FORMAT),
  formatVersion: z.literal(1),
  exportedAt: z.string(),
  appVersion: z.string(),
  projects: z.array(projectSchema),
  environments: z.array(environmentSchema),
});

export function isHubbleExport(doc: Record<string, unknown>): boolean {
  return doc.format === HUBBLE_FORMAT;
}

/** Validates a parsed `.hubble.json` file. Throws a readable error when it is malformed. */
export function parseHubbleExport(doc: unknown): HubbleExport {
  const parsed = hubbleExportSchema.safeParse(doc);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid Hubble file${issue ? ` at ${issue.path.join('.')}: ${issue.message}` : ''}`,
    );
  }
  return parsed.data;
}

export function buildHubbleExport(
  projects: Project[],
  environments: Environment[],
  appVersion: string,
  now = new Date().toISOString(),
): HubbleExport {
  return {
    format: HUBBLE_FORMAT,
    formatVersion: 1,
    exportedAt: now,
    appVersion,
    projects,
    environments,
  };
}
