import { PoolClient } from 'pg';
import { query } from '../../lib/db';
import { MonitorRow } from '../monitors/monitors.types';
import { CheckRecord, SaveCheckInput } from './checks.types';

export interface SaveCheckResult {
  record: CheckRecord;
  inserted: boolean;
}

export class ChecksRepository {
  async saveCheck(input: SaveCheckInput, client?: PoolClient): Promise<SaveCheckResult> {
    const text = `
      INSERT INTO monitor_checks (
        monitor_id,
        execution_id,
        status_code,
        latency_ms,
        outcome,
        error_code,
        checked_at,
        completed_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (execution_id) WHERE execution_id IS NOT NULL DO NOTHING
      RETURNING *
    `;

    const values = [
      input.monitorId,
      input.executionId,
      input.statusCode ?? null,
      input.latencyMs ?? null,
      input.outcome,
      input.errorCode ?? null,
      input.checkedAt || new Date(),
      input.completedAt || new Date(),
    ];

    const result = client
      ? await client.query<CheckRecord>(text, values)
      : await query<CheckRecord>(text, values);

    if (result.rows.length > 0) {
      return { record: result.rows[0], inserted: true };
    }

    // Duplicate delivery: return the original persisted result and ensure the
    // caller does not increment incident counters or emit duplicate events.
    const existing = await this.findByExecutionId(input.executionId, client);
    if (!existing) {
      throw new Error(
        `Check insert conflict occurred but original execution "${input.executionId}" was not found`
      );
    }

    return { record: existing, inserted: false };
  }

  async findByExecutionId(
    executionId: string,
    client?: PoolClient
  ): Promise<CheckRecord | null> {
    const text = 'SELECT * FROM monitor_checks WHERE execution_id = $1';
    const result = client
      ? await client.query<CheckRecord>(text, [executionId])
      : await query<CheckRecord>(text, [executionId]);
    return result.rows[0] || null;
  }

  async findDueMonitors(batchSize = 100): Promise<MonitorRow[]> {
    const text = `
      SELECT * FROM monitors
      WHERE is_active = true
        AND (last_checked_at IS NULL OR last_checked_at <= NOW() - (interval_seconds || ' seconds')::INTERVAL)
      ORDER BY last_checked_at ASC NULLS FIRST
      LIMIT $1
    `;
    const result = await query<MonitorRow>(text, [batchSize]);
    return result.rows;
  }

  async updateLastCheckedAt(
    monitorId: string,
    checkedAt: Date = new Date(),
    client?: PoolClient
  ): Promise<void> {
    const text = 'UPDATE monitors SET last_checked_at = $1 WHERE id = $2';
    if (client) {
      await client.query(text, [checkedAt, monitorId]);
      return;
    }
    await query(text, [checkedAt, monitorId]);
  }

  async findRecentChecks(monitorId: string, limit = 50): Promise<CheckRecord[]> {
    const result = await query<CheckRecord>(
      'SELECT * FROM monitor_checks WHERE monitor_id = $1 ORDER BY checked_at DESC LIMIT $2',
      [monitorId, limit]
    );
    return result.rows;
  }
}

export const checksRepository = new ChecksRepository();
