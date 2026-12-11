-- Migration: 003_production_hardening.sql
-- Description: Adds password authentication, configurable incident policies,
-- bounded monitor quotas, and replay audit metadata.

-- ---------------------------------------------------------------------------
-- 1. Password-based authentication
-- ---------------------------------------------------------------------------
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS password_hash TEXT;

-- Existing demo users have no password and must re-register. This is
-- intentional: email-only identity is not a valid production auth mechanism.

-- ---------------------------------------------------------------------------
-- 2. Configurable incident policy and consecutive counters
-- ---------------------------------------------------------------------------
ALTER TABLE monitors
    ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS consecutive_successes INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS failure_threshold INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS recovery_threshold INTEGER NOT NULL DEFAULT 1;

-- ---------------------------------------------------------------------------
-- 3. Replay audit metadata (no headers, cookies, or bodies are ever stored)
-- ---------------------------------------------------------------------------
ALTER TABLE replay_jobs
    ADD COLUMN IF NOT EXISTS execution_id TEXT,
    ADD COLUMN IF NOT EXISTS target_url_redacted TEXT,
    ADD COLUMN IF NOT EXISTS confirmed_environment BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS outcome TEXT,
    ADD COLUMN IF NOT EXISTS error_message TEXT,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS idx_replays_execution_id
    ON replay_jobs(execution_id)
    WHERE execution_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_replays_user_status_time
    ON replay_jobs(user_id, status, created_at DESC);

-- ---------------------------------------------------------------------------
-- 4. Data integrity constraints (idempotent)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitors_method_check') THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_method_check CHECK (method IN ('GET', 'HEAD'));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitors_interval_check') THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_interval_check CHECK (interval_seconds > 0);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitors_timeout_check') THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_timeout_check CHECK (timeout_ms > 0);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitors_expected_status_check') THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_expected_status_check CHECK (
                expected_status_min BETWEEN 100 AND 599
                AND expected_status_max BETWEEN 100 AND 599
                AND expected_status_min <= expected_status_max
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitors_incident_policy_check') THEN
        ALTER TABLE monitors
            ADD CONSTRAINT monitors_incident_policy_check CHECK (
                failure_threshold BETWEEN 1 AND 10
                AND recovery_threshold BETWEEN 1 AND 10
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitor_checks_outcome_check') THEN
        ALTER TABLE monitor_checks
            ADD CONSTRAINT monitor_checks_outcome_check CHECK (
                outcome IN ('success', 'http_error', 'timeout', 'network_error', 'invalid_response')
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'replay_jobs_method_check') THEN
        ALTER TABLE replay_jobs
            ADD CONSTRAINT replay_jobs_method_check CHECK (http_method IN ('GET', 'HEAD'));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'replay_jobs_status_check') THEN
        ALTER TABLE replay_jobs
            ADD CONSTRAINT replay_jobs_status_check CHECK (
                status IN ('queued', 'running', 'completed', 'failed', 'rejected')
            );
    END IF;
END $$;
