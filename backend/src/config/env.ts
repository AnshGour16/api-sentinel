import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

// Load .env from project root or backend directory
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config(); // fallback to current working directory

const DEFAULT_JWT_SECRET = 'change_this_jwt_secret_in_production_min_16_chars';

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),

    // Database and Redis URLs
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .regex(/^(postgres|postgresql):\/\/.+/, 'DATABASE_URL must start with postgres:// or postgresql://')
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.hostname.length > 0 && url.pathname.length > 1;
        } catch {
          return false;
        }
      }, 'DATABASE_URL must be a valid URL; URL-encode reserved characters in the password (or use a hex password)')
      .default('postgresql://postgres:postgrespassword@localhost:5432/api_sentinel'),
    REDIS_URL: z
      .string()
      .min(1, 'REDIS_URL is required')
      .regex(/^rediss?:\/\/.+/, 'REDIS_URL must start with redis:// or rediss://')
      .default('redis://localhost:6379'),

    // CORS / proxy
    FRONTEND_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),

    // Auth
    JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').default(DEFAULT_JWT_SECRET),
    JWT_EXPIRES_IN: z.string().default('24h'),
    JWT_ISSUER: z.string().min(1).default('api-sentinel'),
    JWT_AUDIENCE: z.string().min(1).default('api-sentinel-dashboard'),

    // Monitoring defaults & safe bounds
    MONITOR_DEFAULT_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
    MONITOR_MIN_INTERVAL_SECONDS: z.coerce.number().int().positive().default(10),
    MONITOR_MAX_INTERVAL_SECONDS: z.coerce.number().int().positive().default(86400),
    MONITOR_DEFAULT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
    MONITOR_MAX_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
    MAX_MONITORS_PER_USER: z.coerce.number().int().positive().max(1000).default(50),

    // Local mock target for safe testing
    MOCK_API_URL: z.string().default('http://localhost:8080'),

    // Background worker settings
    CHECK_WORKER_CONCURRENCY: z.coerce.number().int().positive().max(100).default(5),
    CHECK_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(2),

    // Replay safety limits
    REPLAY_HOURLY_QUOTA: z.coerce.number().int().positive().max(1000).default(20),
    REPLAY_WORKER_CONCURRENCY: z.coerce.number().int().positive().max(20).default(2),

    // Retention
    CHECK_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    INCIDENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(180),

    // Observability
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV !== 'production') return;

    if (
      value.JWT_SECRET === DEFAULT_JWT_SECRET ||
      value.JWT_SECRET.length < 32 ||
      value.JWT_SECRET.toLowerCase().includes('change_this')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must be a strong, explicit secret of at least 32 characters in production',
      });
    }

    if (!process.env.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL must be explicitly configured in production',
      });
    }

    if (!process.env.REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_URL'],
        message: 'REDIS_URL must be explicitly configured in production',
      });
    }

    if (value.FRONTEND_ORIGIN === 'http://localhost:5173') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FRONTEND_ORIGIN'],
        message: 'FRONTEND_ORIGIN must be an explicit production origin',
      });
    }

    if (
      process.env.MOCK_API_URL &&
      (value.MOCK_API_URL.includes('localhost') || value.MOCK_API_URL.includes('127.0.0.1'))
    ) {
      // The mock target is never allowed in production by the SSRF layer, but
      // surfacing the configuration mistake at startup is safer.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MOCK_API_URL'],
        message: 'MOCK_API_URL must not point at localhost in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(rawEnv: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const errorDetails = result.error.errors
      .map((err) => `  - ${err.path.join('.')}: ${err.message}`)
      .join('\n');
    throw new Error(`Environment validation failed:\n${errorDetails}`);
  }

  return result.data;
}

export const env = validateEnv();
