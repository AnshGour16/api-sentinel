import { env } from '../config/env';
import { query } from '../lib/db';
import { logger } from '../lib/logger';

const BATCH_SIZE = 5000;
const MAX_BATCHES = 100;

export interface RetentionResult {
  deletedChecks: number;
  deletedIncidents: number;
}

/**
 * Bounded, batched retention cleanup. High-volume check history is deleted in
 * small chunks to avoid long table locks or unbounded memory usage.
 */
export async function runRetentionCleanup(
  checkRetentionDays = env.CHECK_RETENTION_DAYS,
  incidentRetentionDays = env.INCIDENT_RETENTION_DAYS
): Promise<RetentionResult> {
  let deletedChecks = 0;
  let deletedIncidents = 0;

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const result = await query<{ id: string }>(
      `WITH doomed AS (
         SELECT id FROM monitor_checks
         WHERE checked_at < NOW() - make_interval(days => $1)
         LIMIT $2
       )
       DELETE FROM monitor_checks
       WHERE id IN (SELECT id FROM doomed)
       RETURNING id`,
      [checkRetentionDays, BATCH_SIZE]
    );

    deletedChecks += result.rowCount ?? 0;
    if ((result.rowCount ?? 0) < BATCH_SIZE) break;
  }

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const result = await query<{ id: string }>(
      `WITH doomed AS (
         SELECT id FROM incidents
         WHERE status = 'resolved'
           AND resolved_at IS NOT NULL
           AND resolved_at < NOW() - make_interval(days => $1)
         LIMIT $2
       )
       DELETE FROM incidents
       WHERE id IN (SELECT id FROM doomed)
       RETURNING id`,
      [incidentRetentionDays, BATCH_SIZE]
    );

    deletedIncidents += result.rowCount ?? 0;
    if ((result.rowCount ?? 0) < BATCH_SIZE) break;
  }

  logger.info({ deletedChecks, deletedIncidents }, 'Retention cleanup completed');
  return { deletedChecks, deletedIncidents };
}
