import { describe, it, expect, afterEach, vi } from 'vitest';
import { validateEnv } from '../src/config/env';

describe('Environment Configuration Validation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should parse valid default environment successfully', () => {
    const config = validateEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:postgrespassword@localhost:5432/api_sentinel',
      REDIS_URL: 'redis://localhost:6379',
    });

    expect(config.NODE_ENV).toBe('test');
    expect(config.PORT).toBe(4000);
    expect(config.DATABASE_URL).toContain('postgresql://');
    expect(config.REDIS_URL).toContain('redis://');
    expect(config.CHECK_WORKER_CONCURRENCY).toBe(5);
    expect(config.CHECK_MAX_RETRIES).toBe(2);
    expect(config.JWT_ISSUER).toBe('api-sentinel');
    expect(config.JWT_AUDIENCE).toBe('api-sentinel-dashboard');
    expect(config.TRUST_PROXY).toBe(false);
    expect(config.REPLAY_HOURLY_QUOTA).toBe(20);
    expect(config.REPLAY_WORKER_CONCURRENCY).toBe(2);
    expect(config.CHECK_RETENTION_DAYS).toBe(30);
    expect(config.INCIDENT_RETENTION_DAYS).toBe(180);
  });

  it('should reject invalid PORT values', () => {
    expect(() => {
      validateEnv({
        PORT: '-10',
      });
    }).toThrow('Environment validation failed');

    expect(() => {
      validateEnv({
        PORT: '999999',
      });
    }).toThrow('Environment validation failed');
  });

  it('should reject invalid DATABASE_URL protocols', () => {
    expect(() => {
      validateEnv({
        DATABASE_URL: 'mysql://localhost:3306/db',
      });
    }).toThrow('Environment validation failed');
  });

  it('should reject a DATABASE_URL with an unencoded reserved password character', () => {
    expect(() => {
      validateEnv({
        DATABASE_URL: 'postgresql://postgres:abc/def@db:5432/api_sentinel',
      });
    }).toThrow(/DATABASE_URL must be a valid URL/);
  });

  it('should accept a DATABASE_URL with a percent-encoded password', () => {
    const config = validateEnv({
      DATABASE_URL: 'postgresql://postgres:abc%2Fdef%2Bghi%3D@db:5432/api_sentinel',
    });

    expect(config.DATABASE_URL).toContain('abc%2Fdef');
  });

  it('should reject invalid REDIS_URL protocols', () => {
    expect(() => {
      validateEnv({
        REDIS_URL: 'http://localhost:6379',
      });
    }).toThrow('Environment validation failed');
  });

  it('should reject invalid LOG_LEVEL values', () => {
    expect(() => {
      validateEnv({
        LOG_LEVEL: 'verbose' as any,
      });
    }).toThrow('Environment validation failed');
  });

  it('should reject the default JWT secret in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db:5432/api_sentinel',
        REDIS_URL: 'redis://redis:6379',
        FRONTEND_ORIGIN: 'https://sentinel.example.com',
        MOCK_API_URL: 'https://mock.example.com',
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('should reject a weak JWT secret in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'too-short',
        DATABASE_URL: 'postgresql://user:pass@db:5432/api_sentinel',
        REDIS_URL: 'redis://redis:6379',
        FRONTEND_ORIGIN: 'https://sentinel.example.com',
        MOCK_API_URL: 'https://mock.example.com',
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('should accept an explicit hardened production configuration', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://user:pass@db:5432/api_sentinel');
    vi.stubEnv('REDIS_URL', 'redis://redis:6379');
    vi.stubEnv('MOCK_API_URL', 'https://mock.example.com');

    const config = validateEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-long-production-secret-with-32-characters',
      DATABASE_URL: 'postgresql://user:pass@db:5432/api_sentinel',
      REDIS_URL: 'redis://redis:6379',
      FRONTEND_ORIGIN: 'https://sentinel.example.com',
      MOCK_API_URL: 'https://mock.example.com',
      TRUST_PROXY: 'true',
    });

    expect(config.NODE_ENV).toBe('production');
    expect(config.TRUST_PROXY).toBe(true);
  });

  it('should reject localhost mock targets in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-long-production-secret-with-32-characters',
        DATABASE_URL: 'postgresql://user:pass@db:5432/api_sentinel',
        REDIS_URL: 'redis://redis:6379',
        FRONTEND_ORIGIN: 'https://sentinel.example.com',
        MOCK_API_URL: 'http://localhost:8080',
      })
    ).toThrow(/MOCK_API_URL/);
  });
});
