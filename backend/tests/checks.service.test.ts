import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checksService } from '../src/modules/checks/checks.service';
import { checksRepository } from '../src/modules/checks/checks.repository';
import { monitorsRepository } from '../src/modules/monitors/monitors.repository';
import { MonitorRow } from '../src/modules/monitors/monitors.types';
import { incidentsService } from '../src/modules/incidents/incidents.service';
import { SaveCheckInput } from '../src/modules/checks/checks.types';
import * as ssrf from '../src/utils/ssrf';
import { pool } from '../src/lib/db';

const mockTransactionClient = {
  query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
  release: vi.fn(),
};

function buildRecord(data: SaveCheckInput) {
  return {
    id: `check-${Math.random().toString(36).slice(2)}`,
    monitor_id: data.monitorId,
    execution_id: data.executionId,
    status_code: data.statusCode ?? null,
    latency_ms: data.latencyMs ?? null,
    outcome: data.outcome,
    error_code: data.errorCode ?? null,
    checked_at: data.checkedAt || new Date(),
    completed_at: data.completedAt || new Date(),
    created_at: new Date(),
  };
}

describe('ChecksService - Execution Engine', () => {
  const mockMonitor: MonitorRow = {
    id: '11111111-1111-4111-a111-111111111111',
    user_id: 'user-123',
    name: 'Production API',
    target_url: 'https://api.github.com/status',
    method: 'GET',
    interval_seconds: 60,
    timeout_ms: 2000,
    expected_status_min: 200,
    expected_status_max: 299,
    is_active: true,
    consecutive_failures: 0,
    consecutive_successes: 0,
    failure_threshold: 2,
    recovery_threshold: 2,
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
  };

  const baseJob = {
    monitorId: mockMonitor.id,
    scheduledAt: new Date().toISOString(),
    executionId: 'exec-test-12345',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    mockTransactionClient.query.mockClear();
    mockTransactionClient.release.mockClear();

    vi.spyOn(pool, 'connect').mockResolvedValue(mockTransactionClient as any);
    vi.spyOn(ssrf, 'validateTargetUrlSecure').mockResolvedValue({
      isValid: true,
      normalizedUrl: mockMonitor.target_url,
      resolvedAddresses: [{ address: '140.82.112.3', family: 4 }],
    });
    vi.spyOn(monitorsRepository, 'recordCheckOutcome').mockImplementation(
      async (_monitorId, outcome) => ({
        ...mockMonitor,
        consecutive_failures: outcome === 'failure' ? 1 : 0,
        consecutive_successes: outcome === 'success' ? 1 : 0,
      })
    );
    vi.spyOn(incidentsService, 'processCheckOutcome').mockResolvedValue({
      incident: null,
      transitionType: 'none',
    });
  });

  it('records outcome "success" when HTTP response falls within expected status range', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(mockMonitor);
    const saveSpy = vi
      .spyOn(checksRepository, 'saveCheck')
      .mockImplementation(async (data) => ({ record: buildRecord(data), inserted: true }));

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      ok: true,
      body: { cancel: vi.fn() },
    } as any);

    const result = await checksService.executeCheck(baseJob);

    expect(result).toBeDefined();
    expect(result?.outcome).toBe('success');
    expect(result?.status_code).toBe(200);
    expect(result?.error_code).toBeNull();
    expect(result?.latency_ms).toBeGreaterThanOrEqual(0);

    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        monitorId: mockMonitor.id,
        executionId: baseJob.executionId,
        outcome: 'success',
        statusCode: 200,
      }),
      mockTransactionClient
    );

    expect(monitorsRepository.recordCheckOutcome).toHaveBeenCalledWith(
      mockMonitor.id,
      'success',
      expect.any(Date),
      mockTransactionClient
    );

    expect(incidentsService.processCheckOutcome).toHaveBeenCalledWith(
      mockMonitor.id,
      'success',
      expect.any(Date),
      expect.objectContaining({
        client: mockTransactionClient,
        failureThreshold: 2,
        recoveryThreshold: 2,
        consecutiveSuccesses: 1,
      })
    );

    expect(fetchSpy).toHaveBeenCalledWith(
      mockMonitor.target_url,
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
      })
    );
  });

  it('records outcome "http_error" when status code is outside expected range (e.g. 500)', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(mockMonitor);
    const saveSpy = vi
      .spyOn(checksRepository, 'saveCheck')
      .mockImplementation(async (data) => ({ record: buildRecord(data), inserted: true }));

    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 500,
      ok: false,
      body: { cancel: vi.fn() },
    } as any);

    const result = await checksService.executeCheck(baseJob);

    expect(result?.outcome).toBe('http_error');
    expect(result?.status_code).toBe(500);
    expect(result?.error_code).toBe('HTTP_500');

    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'http_error',
        errorCode: 'HTTP_500',
      }),
      mockTransactionClient
    );
    expect(monitorsRepository.recordCheckOutcome).toHaveBeenCalledWith(
      mockMonitor.id,
      'failure',
      expect.any(Date),
      mockTransactionClient
    );
  });

  it('records outcome "timeout" when request execution exceeds configured timeout_ms', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(mockMonitor);
    vi.spyOn(checksRepository, 'saveCheck').mockImplementation(async (data) => ({
      record: buildRecord(data),
      inserted: true,
    }));

    const timeoutError = new Error('The operation was aborted');
    timeoutError.name = 'AbortError';
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(timeoutError);

    const result = await checksService.executeCheck(baseJob);

    expect(result?.outcome).toBe('timeout');
    expect(result?.status_code).toBeNull();
    expect(result?.error_code).toBe('REQUEST_TIMEOUT');
  });

  it('records outcome "network_error" on DNS failure or connection refused', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(mockMonitor);
    vi.spyOn(checksRepository, 'saveCheck').mockImplementation(async (data) => ({
      record: buildRecord(data),
      inserted: true,
    }));

    const networkErr = new Error('getaddrinfo ENOTFOUND api.bad-domain.xyz') as any;
    networkErr.code = 'ENOTFOUND';
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(networkErr);

    const result = await checksService.executeCheck(baseJob);

    expect(result?.outcome).toBe('network_error');
    expect(result?.status_code).toBeNull();
    expect(result?.error_code).toBe('ENOTFOUND');
  });

  it('rejects prohibited SSRF destinations at runtime without making network requests', async () => {
    const maliciousMonitor: MonitorRow = {
      ...mockMonitor,
      target_url: 'http://169.254.169.254/latest/meta-data',
    };
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(maliciousMonitor);
    vi.spyOn(ssrf, 'validateTargetUrlSecure').mockResolvedValue({
      isValid: false,
      error: 'Target IP "169.254.169.254" is in a private, loopback, or reserved range',
    });

    const saveSpy = vi
      .spyOn(checksRepository, 'saveCheck')
      .mockImplementation(async (data) => ({ record: buildRecord(data), inserted: true }));

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const result = await checksService.executeCheck(baseJob);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result?.outcome).toBe('invalid_response');
    expect(result?.error_code).toBe('SSRF_PROHIBITED');
    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'invalid_response',
        errorCode: 'SSRF_PROHIBITED',
      }),
      mockTransactionClient
    );
    // A prohibited target must not advance incident state either.
    expect(monitorsRepository.recordCheckOutcome).toHaveBeenCalledWith(
      maliciousMonitor.id,
      'failure',
      expect.any(Date),
      mockTransactionClient
    );
  });

  it('skips execution gracefully if the monitor is paused or deleted', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(null);
    const saveSpy = vi.spyOn(checksRepository, 'saveCheck');

    const res1 = await checksService.executeCheck(baseJob);
    expect(res1).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();

    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue({
      ...mockMonitor,
      is_active: false,
    });

    const res2 = await checksService.executeCheck(baseJob);
    expect(res2).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('does not double-count incident state when a job is delivered more than once', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(mockMonitor);

    const existingRecord = buildRecord({
      monitorId: mockMonitor.id,
      executionId: baseJob.executionId,
      statusCode: 200,
      latencyMs: 12,
      outcome: 'success',
    });

    vi.spyOn(checksRepository, 'saveCheck').mockResolvedValue({
      record: existingRecord,
      inserted: false,
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      ok: true,
      body: { cancel: vi.fn() },
    } as any);

    const result = await checksService.executeCheck(baseJob);

    expect(result?.id).toBe(existingRecord.id);
    expect(monitorsRepository.recordCheckOutcome).not.toHaveBeenCalled();
    expect(incidentsService.processCheckOutcome).not.toHaveBeenCalled();
  });

  it('rolls back the transaction when persisting the check fails', async () => {
    vi.spyOn(monitorsRepository, 'findById').mockResolvedValue(mockMonitor);
    vi.spyOn(checksRepository, 'saveCheck').mockRejectedValue(new Error('write failed'));

    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      ok: true,
      body: { cancel: vi.fn() },
    } as any);

    await expect(checksService.executeCheck(baseJob)).rejects.toThrow('write failed');

    expect(mockTransactionClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockTransactionClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockTransactionClient.release).toHaveBeenCalled();
    expect(monitorsRepository.recordCheckOutcome).not.toHaveBeenCalled();
  });
});
