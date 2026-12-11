export type ReplayStatus = 'queued' | 'running' | 'completed' | 'failed' | 'rejected';
export type ReplayOutcome = 'success' | 'http_error' | 'timeout' | 'network_error' | 'invalid_response';

export interface ReplayRow {
  id: string;
  user_id: string;
  monitor_id: string | null;
  target_environment: string;
  http_method: string;
  status: ReplayStatus;
  status_code: number | null;
  latency_ms: number | null;
  error_code: string | null;
  error_message: string | null;
  outcome: ReplayOutcome | null;
  execution_id: string | null;
  target_url_redacted: string | null;
  confirmed_environment: boolean;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

export interface ReplayResponse {
  id: string;
  userId: string;
  monitorId: string | null;
  targetEnvironment: string;
  method: string;
  status: ReplayStatus;
  statusCode: number | null;
  latencyMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  outcome: ReplayOutcome | null;
  targetUrlRedacted: string | null;
  confirmedEnvironment: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateReplayInput {
  monitorId: string;
  targetEnvironment: string;
  method?: 'GET' | 'HEAD';
  confirmEnvironment: true;
}

export interface ReplayJob {
  replayId: string;
  userId: string;
  monitorId: string;
  executionId: string;
  targetEnvironment: string;
}

export interface ReplayStatusPatch {
  status: ReplayStatus;
  statusCode?: number | null;
  latencyMs?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  outcome?: ReplayOutcome | null;
  completedAt?: Date | null;
}

export function toReplayResponse(row: ReplayRow): ReplayResponse {
  return {
    id: row.id,
    userId: row.user_id,
    monitorId: row.monitor_id,
    targetEnvironment: row.target_environment,
    method: row.http_method,
    status: row.status,
    statusCode: row.status_code,
    latencyMs: row.latency_ms,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    outcome: row.outcome,
    targetUrlRedacted: row.target_url_redacted,
    confirmedEnvironment: row.confirmed_environment,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
  };
}
