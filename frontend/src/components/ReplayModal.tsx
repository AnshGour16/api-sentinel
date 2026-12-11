import React, { useEffect, useState } from 'react';
import { AlertTriangle, Play, ShieldAlert, X } from 'lucide-react';
import { api } from '../services/api';
import { Monitor, Replay } from '../types';

interface ReplayModalProps {
  monitor: Monitor | null;
  isOpen: boolean;
  onClose: () => void;
  onSubmitted: (replay: Replay) => void;
}

const ENVIRONMENTS = ['staging', 'qa', 'sandbox', 'production'] as const;

export const ReplayModal: React.FC<ReplayModalProps> = ({
  monitor,
  isOpen,
  onClose,
  onSubmitted,
}) => {
  const [targetEnvironment, setTargetEnvironment] = useState<string>('staging');
  const [confirmed, setConfirmed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setConfirmed(false);
      setError(null);
      setTargetEnvironment('staging');
    }
  }, [isOpen, monitor?.id]);

  if (!isOpen || !monitor) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!monitor.isActive) {
      setError('Resume the monitor before replaying its request.');
      return;
    }

    if (!confirmed) {
      setError('You must explicitly confirm the target environment before replaying.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await api.replays.create({
        monitorId: monitor.id,
        targetEnvironment,
        method: monitor.method,
        confirmEnvironment: true,
      });
      onSubmitted(res.replay);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to queue replay');
    } finally {
      setIsSubmitting(false);
    }
  };

  const isProduction = targetEnvironment === 'production';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '10px',
                background: 'rgba(245, 158, 11, 0.15)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent-amber)',
              }}
            >
              <Play size={20} />
            </div>
            <div>
              <h2 className="modal-title">Authorized Request Replay</h2>
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Re-send this monitor's configured request
              </p>
            </div>
          </div>
          <button className="btn btn-secondary" onClick={onClose} style={{ padding: '0.4rem 0.6rem' }}>
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            padding: '0.9rem 1rem',
            borderRadius: '8px',
            background: 'rgba(245, 158, 11, 0.08)',
            border: '1px solid rgba(245, 158, 11, 0.25)',
            color: 'var(--text-secondary)',
            fontSize: '0.82rem',
            lineHeight: 1.5,
            marginBottom: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem', color: 'var(--accent-amber)' }}>
            <AlertTriangle size={15} />
            <strong>Safety boundaries</strong>
          </div>
          Replays are limited to <strong>{monitor.method}</strong> requests against the monitor's
          existing target URL. Cookies, credentials, and request bodies are never replayed or
          stored. Every replay is audited and rate-limited.
        </div>

        <div style={{ marginBottom: '1rem' }}>
          <div className="form-label">Target URL</div>
          <div
            style={{
              padding: '0.65rem 0.85rem',
              borderRadius: '8px',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-surface)',
              fontFamily: 'monospace',
              fontSize: '0.82rem',
              wordBreak: 'break-all',
            }}
          >
            {monitor.targetUrl}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              padding: '12px 14px',
              borderRadius: '8px',
              background: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              color: '#f87171',
              fontSize: '0.8125rem',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              marginBottom: '16px',
            }}
          >
            <ShieldAlert size={16} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="replay-environment">
              Target Environment
            </label>
            <select
              id="replay-environment"
              className="form-select"
              value={targetEnvironment}
              onChange={(e) => {
                setTargetEnvironment(e.target.value);
                setConfirmed(false);
              }}
            >
              {ENVIRONMENTS.map((environment) => (
                <option key={environment} value={environment}>
                  {environment}
                </option>
              ))}
            </select>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.6rem',
              padding: '0.85rem',
              borderRadius: '8px',
              border: `1px solid ${isProduction ? 'rgba(239, 68, 68, 0.35)' : 'var(--border-subtle)'}`,
              background: isProduction ? 'rgba(239, 68, 68, 0.06)' : 'var(--bg-surface)',
              fontSize: '0.82rem',
              cursor: 'pointer',
              marginBottom: '1.25rem',
            }}
          >
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              style={{ marginTop: '0.15rem' }}
            />
            <span>
              I confirm that a <strong>{monitor.method}</strong> request should be sent to the{' '}
              <strong style={{ color: isProduction ? 'var(--accent-rose)' : 'var(--accent-amber)' }}>
                {targetEnvironment}
              </strong>{' '}
              environment. I understand this action creates an audited replay record.
            </span>
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isSubmitting || !confirmed}
              style={isProduction ? { background: 'var(--accent-rose)' } : undefined}
            >
              <Play size={16} />
              {isSubmitting ? 'Queueing...' : `Replay to ${targetEnvironment}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
