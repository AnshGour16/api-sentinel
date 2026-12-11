import { query } from '../../lib/db';
import {
  CreateReplayInput,
  ReplayRow,
  ReplayStatusPatch,
} from './replays.types';

export class ReplaysRepository {
  async create(
    userId: string,
    input: CreateReplayInput,
    executionId: string,
    targetUrlRedacted: string
  ): Promise<ReplayRow> {
    const result = await query<ReplayRow>(
      `INSERT INTO replay_jobs (
         user_id,
         monitor_id,
         target_environment,
         http_method,
         status,
         execution_id,
         target_url_redacted,
         confirmed_environment
       )
       VALUES ($1, $2, $3, $4, 'queued', $5, $6, TRUE)
       RETURNING *`,
      [
        userId,
        input.monitorId,
        input.targetEnvironment,
        input.method || 'GET',
        executionId,
        targetUrlRedacted,
      ]
    );
    return result.rows[0];
  }

  async findById(id: string): Promise<ReplayRow | null> {
    const result = await query<ReplayRow>('SELECT * FROM replay_jobs WHERE id = $1', [id]);
    return result.rows[0] || null;
  }

  async findByIdAndUserId(id: string, userId: string): Promise<ReplayRow | null> {
    const result = await query<ReplayRow>(
      'SELECT * FROM replay_jobs WHERE id = $1 AND user_id = $2',
      [id, userId]
    );
    return result.rows[0] || null;
  }

  async findByUserId(
    userId: string,
    limit = 50,
    offset = 0
  ): Promise<{ replays: ReplayRow[]; total: number }> {
    const countResult = await query<{ count: string }>(
      'SELECT COUNT(*)::text as count FROM replay_jobs WHERE user_id = $1',
      [userId]
    );
    const total = parseInt(countResult.rows[0]?.count || '0', 10);

    const result = await query<ReplayRow>(
      `SELECT * FROM replay_jobs
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );

    return {
      replays: result.rows,
      total,
    };
  }

  async countRecentByUserId(userId: string, since: Date): Promise<number> {
    const result = await query<{ count: string }>(
      'SELECT COUNT(*)::text as count FROM replay_jobs WHERE user_id = $1 AND created_at >= $2',
      [userId, since]
    );
    return parseInt(result.rows[0]?.count || '0', 10);
  }

  async updateStatus(id: string, patch: ReplayStatusPatch): Promise<ReplayRow | null> {
    const updates: string[] = ['status = $2', 'updated_at = NOW()'];
    const values: (string | number | boolean | Date | null)[] = [id, patch.status];

    if (patch.statusCode !== undefined) {
      values.push(patch.statusCode);
      updates.push(`status_code = $${values.length}`);
    }
    if (patch.latencyMs !== undefined) {
      values.push(patch.latencyMs);
      updates.push(`latency_ms = $${values.length}`);
    }
    if (patch.errorCode !== undefined) {
      values.push(patch.errorCode);
      updates.push(`error_code = $${values.length}`);
    }
    if (patch.errorMessage !== undefined) {
      values.push(patch.errorMessage);
      updates.push(`error_message = $${values.length}`);
    }
    if (patch.outcome !== undefined) {
      values.push(patch.outcome);
      updates.push(`outcome = $${values.length}`);
    }
    if (patch.completedAt !== undefined) {
      values.push(patch.completedAt);
      updates.push(`completed_at = $${values.length}`);
    }

    const result = await query<ReplayRow>(
      `UPDATE replay_jobs SET ${updates.join(', ')} WHERE id = $1 RETURNING *`,
      values
    );
    return result.rows[0] || null;
  }
}

export const replaysRepository = new ReplaysRepository();
