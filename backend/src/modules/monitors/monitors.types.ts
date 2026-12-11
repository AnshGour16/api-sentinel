export type HttpMethod = 'GET' | 'HEAD';

export interface MonitorRow {
  id: string;
  user_id: string;
  name: string;
  target_url: string;
  method: string;
  interval_seconds: number;
  timeout_ms: number;
  expected_status_min: number;
  expected_status_max: number;
  is_active: boolean;
  last_checked_at?: Date | null;
  consecutive_failures?: number;
  consecutive_successes?: number;
  failure_threshold?: number;
  recovery_threshold?: number;
  created_at: Date;
  updated_at: Date;
}

export interface MonitorResponse {
  id: string;
  userId: string;
  name: string;
  targetUrl: string;
  method: HttpMethod;
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatusMin: number;
  expectedStatusMax: number;
  isActive: boolean;
  failureThreshold: number;
  recoveryThreshold: number;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMonitorInput {
  name: string;
  targetUrl: string;
  method?: HttpMethod;
  intervalSeconds?: number;
  timeoutMs?: number;
  expectedStatusMin?: number;
  expectedStatusMax?: number;
  failureThreshold?: number;
  recoveryThreshold?: number;
  isActive?: boolean;
}

export interface UpdateMonitorInput {
  name?: string;
  targetUrl?: string;
  method?: HttpMethod;
  intervalSeconds?: number;
  timeoutMs?: number;
  expectedStatusMin?: number;
  expectedStatusMax?: number;
  failureThreshold?: number;
  recoveryThreshold?: number;
  isActive?: boolean;
}

export interface ListMonitorsFilter {
  isActive?: boolean;
  limit?: number;
  offset?: number;
}

export function toMonitorResponse(row: MonitorRow): MonitorResponse {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    targetUrl: row.target_url,
    method: row.method as HttpMethod,
    intervalSeconds: row.interval_seconds,
    timeoutMs: row.timeout_ms,
    expectedStatusMin: row.expected_status_min,
    expectedStatusMax: row.expected_status_max,
    isActive: row.is_active,
    failureThreshold: row.failure_threshold ?? 1,
    recoveryThreshold: row.recovery_threshold ?? 1,
    consecutiveFailures: row.consecutive_failures ?? 0,
    consecutiveSuccesses: row.consecutive_successes ?? 0,
    lastCheckedAt: row.last_checked_at ? row.last_checked_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
