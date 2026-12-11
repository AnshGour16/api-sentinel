import { Agent } from 'undici';
import { env } from '../../config/env';
import { withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import * as ssrf from '../../utils/ssrf';
import { redactUrl } from '../../utils/redact';
import { monitorsRepository } from '../monitors/monitors.repository';
import { MonitorRow } from '../monitors/monitors.types';
import { checksRepository, ChecksRepository } from './checks.repository';
import { CheckRecord, MonitorCheckJob, SaveCheckInput } from './checks.types';
import { incidentsService } from '../incidents/incidents.service';
import { IncidentTransitionResult } from '../incidents/incidents.types';
import {
  emitCheckCompleted,
  emitIncidentOpened,
  emitIncidentResolved,
  emitIncidentUpdated,
  emitMonitorStatusChanged,
} from '../../lib/socket';

export class ChecksService {
  constructor(private readonly repo: ChecksRepository = checksRepository) {}

  async executeCheck(job: MonitorCheckJob): Promise<CheckRecord | null> {
    const checkedAt = new Date(job.scheduledAt || Date.now());

    const monitor = await monitorsRepository.findById(job.monitorId);
    if (!monitor) {
      logger.warn(
        { monitorId: job.monitorId, executionId: job.executionId },
        'Monitor no longer exists, skipping check'
      );
      return null;
    }

    if (!monitor.is_active) {
      logger.info(
        { monitorId: job.monitorId, executionId: job.executionId },
        'Monitor is paused, skipping check'
      );
      return null;
    }

    // Resolve and validate DNS immediately before the outbound request. The
    // resolved addresses are pinned into the connection to prevent rebinding.
    const urlValidation = await ssrf.validateTargetUrlSecure(monitor.target_url);
    if (!urlValidation.isValid || !urlValidation.normalizedUrl) {
      logger.warn(
        {
          monitorId: monitor.id,
          targetUrl: redactUrl(monitor.target_url),
          error: urlValidation.error,
        },
        'Target URL failed SSRF validation during check execution'
      );

      return this.persistAndProcess(monitor, {
        monitorId: monitor.id,
        executionId: job.executionId,
        statusCode: null,
        latencyMs: 0,
        outcome: 'invalid_response',
        errorCode: 'SSRF_PROHIBITED',
        checkedAt,
        completedAt: new Date(),
      });
    }

    const targetUrl = urlValidation.normalizedUrl;
    const timeoutMs = Math.min(monitor.timeout_ms || 5000, env.MONITOR_MAX_TIMEOUT_MS);
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    const pinnedLookup =
      urlValidation.resolvedAddresses && urlValidation.resolvedAddresses.length > 0
        ? ssrf.createPinnedLookup(urlValidation.resolvedAddresses)
        : undefined;

    const agent = pinnedLookup
      ? new Agent({
          connect: {
            lookup: pinnedLookup,
          },
        })
      : undefined;

    const startHrTime = process.hrtime.bigint();
    let checkData: SaveCheckInput;

    try {
      const requestInit = {
        method: monitor.method || 'GET',
        signal: controller.signal,
        redirect: 'manual' as const,
        headers: {
          'User-Agent': 'APISentinel-Monitor/1.0',
          Accept: '*/*',
        },
        ...(agent ? { dispatcher: agent } : {}),
      } as RequestInit;

      const response = await fetch(targetUrl, requestInit);

      const elapsedNs = process.hrtime.bigint() - startHrTime;
      const latencyMs = Math.round(Number(elapsedNs) / 1_000_000);
      const completedAt = new Date();

      // Never retain response bodies; cancel the stream after capturing status.
      try {
        await response.body?.cancel();
      } catch {
        // Best effort; the connection is discarded below.
      }

      const isStatusExpected =
        response.status >= monitor.expected_status_min &&
        response.status <= monitor.expected_status_max;

      checkData = {
        monitorId: monitor.id,
        executionId: job.executionId,
        statusCode: response.status,
        latencyMs,
        outcome: isStatusExpected ? 'success' : 'http_error',
        errorCode: isStatusExpected ? null : `HTTP_${response.status}`,
        checkedAt,
        completedAt,
      };
    } catch (err: unknown) {
      const elapsedNs = process.hrtime.bigint() - startHrTime;
      const latencyMs = Math.round(Number(elapsedNs) / 1_000_000);
      const completedAt = new Date();

      const error = err as Error & { code?: string };
      const isTimeout =
        error.name === 'AbortError' ||
        error.message?.toLowerCase().includes('timeout') ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'UND_ERR_CONNECT_TIMEOUT';

      checkData = {
        monitorId: monitor.id,
        executionId: job.executionId,
        statusCode: null,
        latencyMs,
        outcome: isTimeout ? 'timeout' : 'network_error',
        errorCode: isTimeout ? 'REQUEST_TIMEOUT' : error.code || 'CONNECTION_FAILED',
        checkedAt,
        completedAt,
      };
    } finally {
      clearTimeout(timeoutHandle);
      if (agent) {
        try {
          await agent.close();
        } catch {
          // Ignore connection cleanup errors.
        }
      }
    }

    const savedRecord = await this.persistAndProcess(monitor, checkData);

    logger.info(
      {
        monitorId: monitor.id,
        executionId: job.executionId,
        outcome: savedRecord.outcome,
        statusCode: savedRecord.status_code,
        latencyMs: savedRecord.latency_ms,
      },
      'Monitor health check executed and recorded'
    );

    return savedRecord;
  }

  /**
   * Persists the check, updates consecutive counters, and evaluates the
   * incident policy in one transaction. Events are emitted only after commit.
   */
  private async persistAndProcess(
    monitor: MonitorRow,
    checkData: SaveCheckInput
  ): Promise<CheckRecord> {
    const checkedAt = checkData.checkedAt || new Date();
    const counterOutcome = checkData.outcome === 'success' ? 'success' : 'failure';

    const result = await withTransaction(async (client) => {
      const saveResult = await this.repo.saveCheck(checkData, client);

      if (!saveResult.inserted) {
        // At-least-once delivery: the original execution already persisted and
        // processed this check. Do not double-count failures or re-emit events.
        return {
          record: saveResult.record,
          incidentResult: {
            incident: null,
            transitionType: 'none',
          } as IncidentTransitionResult,
          isNew: false,
        };
      }

      const updatedMonitor = await monitorsRepository.recordCheckOutcome(
        monitor.id,
        counterOutcome,
        checkedAt,
        client
      );

      const incidentResult = await incidentsService.processCheckOutcome(
        monitor.id,
        checkData.outcome,
        checkedAt,
        {
          client,
          failureThreshold: updatedMonitor?.failure_threshold ?? monitor.failure_threshold ?? 1,
          recoveryThreshold:
            updatedMonitor?.recovery_threshold ?? monitor.recovery_threshold ?? 1,
          consecutiveFailures:
            updatedMonitor?.consecutive_failures ??
            (counterOutcome === 'failure' ? 1 : 0),
          consecutiveSuccesses:
            updatedMonitor?.consecutive_successes ??
            (counterOutcome === 'success' ? 1 : 0),
        }
      );

      return {
        record: saveResult.record,
        incidentResult,
        isNew: true,
      };
    });

    if (result.isNew) {
      this.dispatchRealtimeEvents(
        monitor.user_id,
        monitor.id,
        result.record,
        result.incidentResult,
        checkedAt
      );
    }

    return result.record;
  }

  private dispatchRealtimeEvents(
    userId: string,
    monitorId: string,
    check: CheckRecord,
    incidentResult: IncidentTransitionResult,
    checkedAt: Date
  ): void {
    emitCheckCompleted(userId, {
      monitorId,
      checkId: check.id,
      statusCode: check.status_code,
      latencyMs: check.latency_ms,
      outcome: check.outcome,
      errorCode: check.error_code,
      checkedAt: check.checked_at.toISOString(),
    });

    const { incident, transitionType } = incidentResult;

    if (transitionType === 'opened' && incident) {
      emitIncidentOpened(userId, {
        incidentId: incident.id,
        monitorId,
        status: incident.status,
        failureCount: incident.failure_count,
        startedAt: incident.started_at.toISOString(),
        resolvedAt: null,
      });

      emitMonitorStatusChanged(userId, {
        monitorId,
        status: 'unhealthy',
        timestamp: checkedAt.toISOString(),
      });
    } else if (transitionType === 'updated' && incident) {
      emitIncidentUpdated(userId, {
        incidentId: incident.id,
        monitorId,
        status: incident.status,
        failureCount: incident.failure_count,
        startedAt: incident.started_at.toISOString(),
        resolvedAt: null,
      });
    } else if (transitionType === 'resolved' && incident) {
      emitIncidentResolved(userId, {
        incidentId: incident.id,
        monitorId,
        status: incident.status,
        failureCount: incident.failure_count,
        startedAt: incident.started_at.toISOString(),
        resolvedAt: incident.resolved_at ? incident.resolved_at.toISOString() : null,
      });

      emitMonitorStatusChanged(userId, {
        monitorId,
        status: 'healthy',
        timestamp: checkedAt.toISOString(),
      });
    }
  }
}

export const checksService = new ChecksService();
