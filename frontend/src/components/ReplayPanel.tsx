import React from 'react';
import { CheckCircle2, Clock, Loader2, Play, RefreshCw, XCircle } from 'lucide-react';
import { Replay } from '../types';

interface ReplayPanelProps {
  replays: Replay[];
  isLoading: boolean;
  onRefresh: () => void;
}

function statusPresentation(replay: Replay): {
  label: string;
  color: string;
  icon: React.ReactNode;
} {
  if (replay.status === 'queued') {
    return { label: 'Queued', color: 'var(--text-muted)', icon: <Clock size={14} /> };
  }
  if (replay.status === 'running') {
    return {
      label: 'Running',
      color: 'var(--accent-blue)',
      icon: <Loader2 size={14} className="animate-spin" />,
    };
  }
  if (replay.status === 'failed' || replay.status === 'rejected') {
    return { label: replay.status === 'failed' ? 'Failed' : 'Rejected', color: 'var(--accent-rose)', icon: <XCircle size={14} /> };
  }
  if (replay.outcome === 'success') {
    return { label: 'Succeeded', color: 'var(--accent-emerald)', icon: <CheckCircle2 size={14} /> };
  }
  return { label: 'Completed', color: 'var(--accent-amber)', icon: <CheckCircle2 size={14} /> };
}

export const ReplayPanel: React.FC<ReplayPanelProps> = ({ replays, isLoading, onRefresh }) => {
  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '0.75rem',
        }}
      >
        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Replays are restricted to GET/HEAD and are permanently audited (URLs redacted).
        </div>
        <button
          className="btn btn-secondary"
          onClick={onRefresh}
          style={{ padding: '0.3rem 0.55rem', fontSize: '0.78rem' }}
          disabled={isLoading}
        >
          <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {isLoading && replays.length === 0 ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
          Loading replay history...
        </div>
      ) : replays.length === 0 ? (
        <div
          style={{
            padding: '2.5rem 1rem',
            textAlign: 'center',
            color: 'var(--text-muted)',
            fontSize: '0.9rem',
          }}
        >
          <Play size={30} style={{ margin: '0 auto 0.75rem auto', opacity: 0.35 }} />
          <p style={{ margin: 0 }}>No replays recorded for this monitor yet.</p>
          <p style={{ margin: '0.35rem 0 0 0', fontSize: '0.78rem' }}>
            Use the Replay button to send a confirmed, audited request.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          {replays.map((replay) => {
            const presentation = statusPresentation(replay);
            return (
              <div
                key={replay.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '0.75rem 0.9rem',
                  background: 'var(--bg-surface)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                        color: presentation.color,
                        fontSize: '0.8rem',
                        fontWeight: 600,
                      }}
                    >
                      {presentation.icon}
                      {presentation.label}
                    </span>
                    <span className="code-badge">{replay.method}</span>
                    <span
                      style={{
                        padding: '0.1rem 0.4rem',
                        borderRadius: '4px',
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        color: replay.targetEnvironment === 'production' ? 'var(--accent-rose)' : 'var(--accent-amber)',
                        border: `1px solid ${
                          replay.targetEnvironment === 'production'
                            ? 'rgba(239, 68, 68, 0.3)'
                            : 'rgba(245, 158, 11, 0.3)'
                        }`,
                      }}
                    >
                      {replay.targetEnvironment}
                    </span>
                    {replay.statusCode !== null && (
                      <span className="code-badge">{replay.statusCode}</span>
                    )}
                    {replay.latencyMs !== null && (
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {replay.latencyMs} ms
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    {new Date(replay.createdAt).toLocaleString()}
                  </span>
                </div>

                <div
                  style={{
                    marginTop: '0.4rem',
                    fontSize: '0.75rem',
                    color: 'var(--text-muted)',
                    fontFamily: 'monospace',
                    wordBreak: 'break-all',
                  }}
                >
                  {replay.targetUrlRedacted || 'Target URL redacted'}
                </div>

                {(replay.errorCode || replay.errorMessage) && (
                  <div style={{ marginTop: '0.35rem', fontSize: '0.75rem', color: 'var(--accent-rose)' }}>
                    {replay.errorCode || 'ERROR'}
                    {replay.errorMessage ? ` — ${replay.errorMessage}` : ''}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
