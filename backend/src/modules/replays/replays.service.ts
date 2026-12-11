import { randomUUID } from 'crypto';
import { Agent } from 'undici';
import { env } from '../../config/env';
import { AppError, NotFoundError, ValidationError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { emitReplayCompleted } from '../../lib/socket';
import { redactUrl, redactValue } from '../../utils/redact';
import * as ssrf from '../../utils/ssrf';
import { monitorsRepository } from '../monitors/monitors.repository';
import { enqueueReplayJob } from '../../queues/replay.queue';
import { replaysRepository, ReplaysRepository } from './replays.repository';
import {
  CreateReplayInput,
  ReplayJob,
  ReplayOutcome,
  ReplayResponse,
  toReplayResponse,
} from './replays.types';

const SAFE_REPLAY_METHODS = new Set(['GET', 'HEAD']);

export class ReplaysService {
  constructor(private readonly repo: ReplaysRepository = replaysRepository) {}

  async createReplay(userId: string, input: CreateReplayInput): Promise<ReplayResponse> {
    if (input.confirmEnvironment !== true) {
      throw new ValidationError('Explicit environment confirmation is required');
    }

    const monitor = await monitorsRepository.findByIdAndUserId(input.monitorId, userId);
    if (!monitor) {
      throw new NotFoundError(`Monitor with ID "${input.monitorId}" was not found`);
    }

    const configuredMethod = monitor.method as 'GET' | 'HEAD';
    const method = input.method || configuredMethod;
    if (!SAFE_REPLAY_METHODS.has(method) || !SAFE_REPLAY_METHODS.has(monitor.method)) {
      throw new ValidationError('Replay is restricted to GET and HEAD requests');
    }
    if (method !== configuredMethod) {
      throw new ValidationError('Replay method must match the configured monitor method');
    }

    const quotaSince = new Date(Date.now() - 60 * 60 * 1000);
    const recentCount = await this.repo.countRecentByUserId(userId, quotaSince);
    if (recentCount >= env.REPLAY_HOURLY_QUOTA) {
      throw new AppError(
        `Replay quota exceeded. Maximum ${env.REPLAY_HOURLY_QUOTA} replays per hour.`,
        429,
        'REPLAY_QUOTA_EXCEEDED'
      );
    }

    // Re-validate the configured destination, including a fresh DNS lookup.
    const validation = await ssrf.validateTargetUrlSecure(monitor.target_url);
    if (!validation.isValid) {
      throw new ValidationError(validation.error || 'Replay target is not allowed');
    }

    const executionId = randomUUID();
    const row = await this.repo.create(
      userId,
      { ...input, monitorId: monitor.id, method },
      executionId,
      redactUrl(monitor.target_url)
    );

    try {
      await enqueueReplayJob({
        replayId: row.id,
        userId,
        monitorId: monitor.id,
        executionId,
        targetEnvironment: input.targetEnvironment,
      });
    } catch (err) {
      logger.error({ err, replayId: row.id }, 'Failed to enqueue replay job');
      await this.repo.updateStatus(row.id, {
        status: 'failed',
        errorCode: 'QUEUE_UNAVAILABLE',
        errorMessage: 'Replay queue was unavailable',
        completedAt: new Date(),
      });
      throw new AppError('Replay queue is temporarily unavailable', 503, 'SERVICE_UNAVAILABLE');
    }

    logger.info(
      {
        replayId: row.id,
        userId,
        monitorId: monitor.id,
        targetEnvironment: input.targetEnvironment,
        method,
      },
      'Authorized replay queued'
    );

    return toReplayResponse(row);
  }

  async executeReplay(job: ReplayJob): Promise<void> {
    const replay = await this.repo.findById(job.replayId);
    if (!replay) {
      logger.warn({ replayId: job.replayId }, 'Replay job record no longer exists');
      return;
    }

    if (replay.status === 'completed' || replay.status === 'rejected') {
      return;
    }

    const monitor = await monitorsRepository.findByIdAndUserId(
      job.monitorId,
      replay.user_id
    );

    if (!monitor) {
      await this.failReplay(replay.id, 'MONITOR_NOT_FOUND', 'Monitor no longer exists', null);
      return;
    }

    if (!SAFE_REPLAY_METHODS.has(replay.http_method) || !SAFE_REPLAY_METHODS.has(monitor.method)) {
      await this.failReplay(
        replay.id,
        'UNSAFE_METHOD',
        'Only GET and HEAD replays are permitted',
        null
      );
      return;
    }

    // A fresh DNS check is mandatory before every replay request.
    const validation = await ssrf.validateTargetUrlSecure(monitor.target_url);
    if (!validation.isValid || !validation.normalizedUrl) {
      await this.failReplay(
        replay.id,
        'SSRF_PROHIBITED',
        validation.error || 'Replay target is not allowed',
        null
      );
      return;
    }

    await this.repo.updateStatus(replay.id, { status: 'running' });

    const targetUrl = validation.normalizedUrl;
    const timeoutMs = Math.min(monitor.timeout_ms || 5000, env.MONITOR_MAX_TIMEOUT_MS);
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    const pinnedLookup =
      validation.resolvedAddresses && validation.resolvedAddresses.length > 0
        ? ssrf.createPinnedLookup(validation.resolvedAddresses)
        : undefined;

    const agent = pinnedLookup
      ? new Agent({ connect: { lookup: pinnedLookup } })
      : undefined;

    const startHrTime = process.hrtime.bigint();

    try {
      const requestInit = {
        method: replay.http_method,
        signal: controller.signal,
        redirect: 'manual' as const,
        headers: {
          'User-Agent': 'APISentinel-Replay/1.0',
          Accept: '*/*',
        },
        ...(agent ? { dispatcher: agent } : {}),
      } as RequestInit;

      const response = await fetch(targetUrl, requestInit);

      const latencyMs = Math.round(Number(process.hrtime.bigint() - startHrTime) / 1_000_000);
      try {
        await response.body?.cancel();
      } catch {
        // Best effort; no response body is retained.
      }

      const expected =
        response.status >= monitor.expected_status_min &&
        response.status <= monitor.expected_status_max;

      const outcome: ReplayOutcome = expected ? 'success' : 'http_error';

      const updated = await this.repo.updateStatus(replay.id, {
        status: 'completed',
        statusCode: response.status,
        latencyMs,
        outcome,
        errorCode: expected ? null : `HTTP_${response.status}`,
        errorMessage: null,
        completedAt: new Date(),
      });

      logger.info(
        {
          replayId: replay.id,
          monitorId: monitor.id,
          targetUrl: redactUrl(targetUrl),
          statusCode: response.status,
          latencyMs,
        },
        'Authorized replay completed'
      );

      if (updated) {
        emitReplayCompleted(replay.user_id, {
          replayId: replay.id,
          monitorId: monitor.id,
          status: updated.status,
          statusCode: updated.status_code,
          latencyMs: updated.latency_ms,
          outcome: updated.outcome,
          completedAt: updated.completed_at ? updated.completed_at.toISOString() : null,
        });
      }
    } catch (err: unknown) {
      const latencyMs = Math.round(Number(process.hrtime.bigint() - startHrTime) / 1_000_000);
      const error = err as Error & { code?: string };
      const isTimeout =
        error.name === 'AbortError' ||
        error.message?.toLowerCase().includes('timeout') ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'UND_ERR_CONNECT_TIMEOUT';

      await this.failReplay(
        replay.id,
        isTimeout ? 'REQUEST_TIMEOUT' : error.code || 'CONNECTION_FAILED',
        error.message || 'Replay request failed',
        latencyMs,
        isTimeout ? 'timeout' : 'network_error',
        replay.user_id,
        monitor.id
      );
    } finally {
      clearTimeout(timeoutHandle);
      if (agent) {
        try {
          await agent.close();
        } catch {
          // Ignore cleanup errors.
        }
      }
    }
  }

  async getReplay(id: string, userId: string): Promise<ReplayResponse> {
    const row = await this.repo.findByIdAndUserId(id, userId);
    if (!row) {
      throw new NotFoundError(`Replay with ID "${id}" was not found`);
    }
    return toReplayResponse(row);
  }

  async listReplays(
    userId: string,
    limit = 50,
    offset = 0
  ): Promise<{ replays: ReplayResponse[]; pagination: { total: number; limit: number; offset: number } }> {
    const { replays, total } = await this.repo.findByUserId(userId, limit, offset);
    return {
      replays: replays.map(toReplayResponse),
      pagination: { total, limit, offset },
    };
  }

  private async failReplay(
    replayId: string,
    errorCode: string,
    errorMessage: string,
    latencyMs: number | null,
    outcome: ReplayOutcome = 'invalid_response',
    userId?: string,
    monitorId?: string
  ): Promise<void> {
    const safeMessage = String(redactValue('errorMessage', errorMessage) ?? 'Replay failed');
    const updated = await this.repo.updateStatus(replayId, {
      status: 'failed',
      errorCode,
      errorMessage: safeMessage,
      latencyMs,
      outcome,
      completedAt: new Date(),
    });

    logger.warn(
      { replayId, errorCode, latencyMs },
      'Authorized replay failed safely'
    );

    if (updated && userId && monitorId) {
      emitReplayCompleted(userId, {
        replayId,
        monitorId,
        status: updated.status,
        statusCode: updated.status_code,
        latencyMs: updated.latency_ms,
        outcome: updated.outcome,
        completedAt: updated.completed_at ? updated.completed_at.toISOString() : null,
      });
    }
  }
}

export const replaysService = new ReplaysService();
