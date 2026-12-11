import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { authService } from '../src/modules/auth/auth.service';
import { monitorsRepository } from '../src/modules/monitors/monitors.repository';
import { replaysRepository } from '../src/modules/replays/replays.repository';
import { MonitorRow } from '../src/modules/monitors/monitors.types';
import { ReplayRow } from '../src/modules/replays/replays.types';
import * as replayQueue from '../src/queues/replay.queue';
import * as ssrf from '../src/utils/ssrf';
import { env } from '../src/config/env';

const owner = {
  id: '11111111-1111-4111-a111-111111111111',
  email: 'owner@example.com',
  name: 'Owner',
  created_at: new Date('2026-01-01T00:00:00Z'),
};

const other = {
  id: '22222222-2222-4222-a222-222222222222',
  email: 'other@example.com',
  name: 'Other',
  created_at: new Date('2026-01-01T00:00:00Z'),
};

const ownerToken = authService.generateToken(owner);
const otherToken = authService.generateToken(other);

const monitor: MonitorRow = {
  id: '99999999-9999-4999-a999-999999999999',
  user_id: owner.id,
  name: 'Replay Target',
  target_url: 'https://api.example.com/health',
  method: 'GET',
  interval_seconds: 60,
  timeout_ms: 5000,
  expected_status_min: 200,
  expected_status_max: 299,
  is_active: true,
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
};

const replayRow: ReplayRow = {
  id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  user_id: owner.id,
  monitor_id: monitor.id,
  target_environment: 'staging',
  http_method: 'GET',
  status: 'queued',
  status_code: null,
  latency_ms: null,
  error_code: null,
  error_message: null,
  outcome: null,
  execution_id: 'exec-replay-1',
  target_url_redacted: 'https://api.example.com/health',
  confirmed_environment: true,
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
  completed_at: null,
};

function baseBody(overrides: Record<string, unknown> = {}) {
  return {
    monitorId: monitor.id,
    targetEnvironment: 'staging',
    confirmEnvironment: true,
    ...overrides,
  };
}

describe('Authorized Replay Module', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('POST /api/v1/replays - safety gates', () => {
    it('requires explicit environment confirmation', async () => {
      const response = await request(app)
        .post('/api/v1/replays')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(baseBody({ confirmEnvironment: false }));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.message).toContain('Invalid replay request');
    });

    it('requires authentication', async () => {
      const response = await request(app).post('/api/v1/replays').send(baseBody());
      expect(response.status).toBe(401);
    });

    it('rejects non-GET/HEAD methods at validation time', async () => {
      const response = await request(app)
        .post('/api/v1/replays')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(baseBody({ method: 'POST' }));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 404 when replaying a monitor the user does not own', async () => {
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(null);

      const response = await request(app)
        .post('/api/v1/replays')
        .set('Authorization', `Bearer ${otherToken}`)
        .send(baseBody());

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    });

    it('rejects a replay method that differs from the monitor configuration', async () => {
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(monitor);

      const response = await request(app)
        .post('/api/v1/replays')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(baseBody({ method: 'HEAD' }));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.message).toContain('must match');
    });

    it('enforces the hourly replay quota', async () => {
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(monitor);
      vi.spyOn(replaysRepository, 'countRecentByUserId').mockResolvedValue(
        env.REPLAY_HOURLY_QUOTA
      );
      const createSpy = vi.spyOn(replaysRepository, 'create');

      const response = await request(app)
        .post('/api/v1/replays')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(baseBody());

      expect(response.status).toBe(429);
      expect(response.body.error.code).toBe('REPLAY_QUOTA_EXCEEDED');
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('queues a confirmed GET replay for an owned monitor and audits it', async () => {
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(monitor);
      vi.spyOn(replaysRepository, 'countRecentByUserId').mockResolvedValue(0);
      vi.spyOn(ssrf, 'validateTargetUrlSecure').mockResolvedValue({
        isValid: true,
        normalizedUrl: monitor.target_url,
        resolvedAddresses: [{ address: '93.184.216.34', family: 4 }],
      });
      const createSpy = vi.spyOn(replaysRepository, 'create').mockResolvedValue(replayRow);
      const enqueueSpy = vi
        .spyOn(replayQueue, 'enqueueReplayJob')
        .mockResolvedValue();

      const response = await request(app)
        .post('/api/v1/replays')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(baseBody());

      expect(response.status).toBe(202);
      expect(response.body.replay.id).toBe(replayRow.id);

      expect(createSpy).toHaveBeenCalledWith(
        owner.id,
        expect.objectContaining({
          monitorId: monitor.id,
          method: 'GET',
          targetEnvironment: 'staging',
          confirmEnvironment: true,
        }),
        expect.any(String),
        'https://api.example.com/health'
      );

      expect(enqueueSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          replayId: replayRow.id,
          userId: owner.id,
          monitorId: monitor.id,
          targetEnvironment: 'staging',
        })
      );

      // Never audit unredacted secrets or credentials.
      expect(createSpy.mock.calls[0][3]).not.toContain('token=');
    });
  });

  describe('GET /api/v1/replays', () => {
    it('lists replays scoped to the authenticated user', async () => {
      vi.spyOn(replaysRepository, 'findByUserId').mockResolvedValue({
        replays: [replayRow],
        total: 1,
      });

      const response = await request(app)
        .get('/api/v1/replays')
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(response.status).toBe(200);
      expect(response.body.replays).toHaveLength(1);
      expect(response.body.pagination.total).toBe(1);
    });

    it('returns 404 for another user\'s replay', async () => {
      vi.spyOn(replaysRepository, 'findByIdAndUserId').mockResolvedValue(null);

      const response = await request(app)
        .get(`/api/v1/replays/${replayRow.id}`)
        .set('Authorization', `Bearer ${otherToken}`);

      expect(response.status).toBe(404);
    });
  });

  describe('Replay execution safety', () => {
    it('executes a confirmed GET replay and records the completed result', async () => {
      vi.spyOn(replaysRepository, 'findById').mockResolvedValue(replayRow);
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(monitor);
      vi.spyOn(ssrf, 'validateTargetUrlSecure').mockResolvedValue({
        isValid: true,
        normalizedUrl: monitor.target_url,
        resolvedAddresses: [{ address: '93.184.216.34', family: 4 }],
      });
      const updateSpy = vi
        .spyOn(replaysRepository, 'updateStatus')
        .mockImplementation(async (id, patch) => ({
          ...replayRow,
          id,
          status: patch.status,
          status_code: patch.statusCode ?? null,
          latency_ms: patch.latencyMs ?? null,
          outcome: patch.outcome ?? null,
          error_code: patch.errorCode ?? null,
          completed_at: patch.completedAt ?? null,
        }));

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        status: 200,
        ok: true,
        body: { cancel: vi.fn() },
      } as any);

      const { replaysService } = await import('../src/modules/replays/replays.service');
      await replaysService.executeReplay({
        replayId: replayRow.id,
        userId: owner.id,
        monitorId: monitor.id,
        executionId: replayRow.execution_id!,
        targetEnvironment: 'staging',
      });

      expect(fetchSpy).toHaveBeenCalledWith(
        monitor.target_url,
        expect.objectContaining({
          method: 'GET',
          redirect: 'manual',
        })
      );

      expect(updateSpy).toHaveBeenCalledWith(
        replayRow.id,
        expect.objectContaining({
          status: 'completed',
          statusCode: 200,
          outcome: 'success',
        })
      );
    });

    it('refuses to execute a replay whose method is no longer safe', async () => {
      vi.spyOn(replaysRepository, 'findById').mockResolvedValue({
        ...replayRow,
        http_method: 'POST',
      });
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue({
        ...monitor,
        method: 'POST',
      });
      const updateSpy = vi
        .spyOn(replaysRepository, 'updateStatus')
        .mockResolvedValue(replayRow);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const { replaysService } = await import('../src/modules/replays/replays.service');
      await replaysService.executeReplay({
        replayId: replayRow.id,
        userId: owner.id,
        monitorId: monitor.id,
        executionId: replayRow.execution_id!,
        targetEnvironment: 'staging',
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(updateSpy).toHaveBeenCalledWith(
        replayRow.id,
        expect.objectContaining({
          status: 'failed',
          errorCode: 'UNSAFE_METHOD',
        })
      );
    });

    it('re-validates DNS and refuses private targets immediately before execution', async () => {
      vi.spyOn(replaysRepository, 'findById').mockResolvedValue(replayRow);
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(monitor);
      vi.spyOn(ssrf, 'validateTargetUrlSecure').mockResolvedValue({
        isValid: false,
        error: 'Target host resolves to a private address',
      });
      const updateSpy = vi
        .spyOn(replaysRepository, 'updateStatus')
        .mockResolvedValue(replayRow);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const { replaysService } = await import('../src/modules/replays/replays.service');
      await replaysService.executeReplay({
        replayId: replayRow.id,
        userId: owner.id,
        monitorId: monitor.id,
        executionId: replayRow.execution_id!,
        targetEnvironment: 'staging',
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(updateSpy).toHaveBeenCalledWith(
        replayRow.id,
        expect.objectContaining({
          status: 'failed',
          errorCode: 'SSRF_PROHIBITED',
        })
      );
    });

    it('records a timeout when the replayed request is aborted', async () => {
      vi.spyOn(replaysRepository, 'findById').mockResolvedValue(replayRow);
      vi.spyOn(monitorsRepository, 'findByIdAndUserId').mockResolvedValue(monitor);
      vi.spyOn(ssrf, 'validateTargetUrlSecure').mockResolvedValue({
        isValid: true,
        normalizedUrl: monitor.target_url,
        resolvedAddresses: [{ address: '93.184.216.34', family: 4 }],
      });
      const updateSpy = vi
        .spyOn(replaysRepository, 'updateStatus')
        .mockResolvedValue(replayRow);

      const abortError = new Error('The operation was aborted');
      abortError.name = 'AbortError';
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(abortError);

      const { replaysService } = await import('../src/modules/replays/replays.service');
      await replaysService.executeReplay({
        replayId: replayRow.id,
        userId: owner.id,
        monitorId: monitor.id,
        executionId: replayRow.execution_id!,
        targetEnvironment: 'staging',
      });

      expect(updateSpy).toHaveBeenCalledWith(
        replayRow.id,
        expect.objectContaining({
          status: 'failed',
          errorCode: 'REQUEST_TIMEOUT',
          outcome: 'timeout',
        })
      );
    });
  });
});
