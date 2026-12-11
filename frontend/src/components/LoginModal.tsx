import React, { useState } from 'react';
import { Eye, EyeOff, LogIn, Shield, UserPlus } from 'lucide-react';
import { api } from '../services/api';
import { User } from '../types';

interface LoginModalProps {
  isOpen: boolean;
  onSuccess: (user: User) => void;
  onClose?: () => void;
}

type AuthMode = 'login' | 'register';

const PASSWORD_MIN_LENGTH = 12;

export const LoginModal: React.FC<LoginModalProps> = ({ isOpen, onSuccess, onClose }) => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError(null);
  };

  const validate = (): string | null => {
    if (!email.trim()) return 'Please enter your email address';
    if (!password) return 'Please enter your password';

    if (mode === 'register') {
      if (password.length < PASSWORD_MIN_LENGTH) {
        return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
      }
      if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        return 'Password must contain at least one letter and one number';
      }
    }

    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }

    setIsLoading(true);
    try {
      const res =
        mode === 'register'
          ? await api.auth.register(email.trim(), password, name.trim() || undefined)
          : await api.auth.login(email.trim(), password);

      setPassword('');
      onSuccess(res.user);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Authentication failed. Please verify the backend is running.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const isRegister = mode === 'register';

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2), rgba(59, 130, 246, 0.2))',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent-emerald)',
              }}
            >
              <Shield size={22} />
            </div>
            <div>
              <h2 className="modal-title">{isRegister ? 'Create Your Account' : 'Sign In to API Sentinel'}</h2>
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                {isRegister
                  ? 'Password-protected access to your monitoring workspace'
                  : 'Mission-critical API monitoring & real-time telemetry'}
              </p>
            </div>
          </div>
          {onClose && (
            <button className="btn btn-secondary" onClick={onClose} style={{ padding: '0.4rem 0.6rem' }}>
              ✕
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem' }}>
          <button
            type="button"
            className="btn"
            onClick={() => switchMode('login')}
            style={{
              flex: 1,
              justifyContent: 'center',
              padding: '0.5rem',
              backgroundColor: mode === 'login' ? 'rgba(16, 185, 129, 0.15)' : 'transparent',
              border:
                mode === 'login'
                  ? '1px solid rgba(16, 185, 129, 0.35)'
                  : '1px solid transparent',
              color: mode === 'login' ? 'var(--accent-emerald)' : 'var(--text-muted)',
            }}
          >
            <LogIn size={16} /> Sign In
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => switchMode('register')}
            style={{
              flex: 1,
              justifyContent: 'center',
              padding: '0.5rem',
              backgroundColor: mode === 'register' ? 'rgba(59, 130, 246, 0.15)' : 'transparent',
              border:
                mode === 'register'
                  ? '1px solid rgba(59, 130, 246, 0.35)'
                  : '1px solid transparent',
              color: mode === 'register' ? 'var(--accent-blue)' : 'var(--text-muted)',
            }}
          >
            <UserPlus size={16} /> Register
          </button>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              padding: '0.75rem 1rem',
              borderRadius: '8px',
              backgroundColor: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid var(--accent-rose)',
              color: 'var(--accent-rose)',
              fontSize: '0.875rem',
              marginBottom: '1rem',
            }}
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="auth-email">
              Work Email
            </label>
            <input
              id="auth-email"
              type="email"
              className="form-input"
              placeholder="e.g. engineer@enterprise.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              autoFocus
            />
          </div>

          {isRegister && (
            <div className="form-group">
              <label className="form-label" htmlFor="auth-name">
                Full Name (Optional)
              </label>
              <input
                id="auth-name"
                type="text"
                className="form-input"
                placeholder="e.g. Alex Rivera"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                maxLength={100}
              />
            </div>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="auth-password">
              Password
            </label>
            <div style={{ position: 'relative' }}>
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                className="form-input"
                placeholder={isRegister ? 'At least 12 characters, letters and numbers' : 'Your password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                minLength={isRegister ? PASSWORD_MIN_LENGTH : undefined}
                maxLength={128}
                style={{ paddingRight: '2.75rem' }}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((current) => !current)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                style={{
                  position: 'absolute',
                  right: '0.75rem',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {isRegister && (
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '4px', display: 'block' }}>
                Passwords are hashed with scrypt before storage and never logged.
              </span>
            )}
          </div>

          <div style={{ marginTop: '1.5rem' }}>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isLoading}
              style={{ width: '100%', justifyContent: 'center', padding: '0.75rem' }}
            >
              {isRegister ? <UserPlus size={18} /> : <LogIn size={18} />}
              {isLoading
                ? isRegister
                  ? 'Creating Account...'
                  : 'Signing In...'
                : isRegister
                  ? 'Create Account'
                  : 'Continue to Dashboard'}
            </button>
          </div>
        </form>

        <div style={{ marginTop: '1.25rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Sessions use signed bearer tokens with issuer and audience validation.
        </div>
      </div>
    </div>
  );
};
