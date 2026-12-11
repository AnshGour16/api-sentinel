import { randomUUID } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { redis } from '../lib/redis';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix?: string;
  message?: string;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
}

// Redis-backed sliding-window log. ZSET members are unique request IDs and
// scores are millisecond timestamps. The script is atomic.
const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = redis.call('ZCARD', key)
local limited = 0

if count < max then
  redis.call('ZADD', key, now, member)
  count = count + 1
else
  limited = 1
end

redis.call('PEXPIRE', key, windowMs)
local ttl = redis.call('PTTL', key)
return { count, ttl, limited }
`;

interface MemoryWindow {
  timestamps: number[];
}

const memoryStore = new Map<string, MemoryWindow>();

// Bound memory usage in the fallback path.
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, window] of memoryStore.entries()) {
    window.timestamps = window.timestamps.filter((timestamp) => now - timestamp < 60 * 60 * 1000);
    if (window.timestamps.length === 0) {
      memoryStore.delete(key);
    }
  }
}, 5 * 60 * 1000);
cleanupTimer.unref();

function defaultKeyGenerator(req: Request): string {
  return req.user?.id || req.ip || req.socket.remoteAddress || 'unknown';
}

function setRateLimitHeaders(
  res: Response,
  max: number,
  remaining: number,
  resetMs: number
): void {
  res.setHeader('X-RateLimit-Limit', String(max));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, remaining)));
  res.setHeader('X-RateLimit-Reset', String(Math.max(0, Math.ceil(resetMs / 1000))));
}

export function rateLimit(options: RateLimitOptions) {
  const {
    windowMs,
    max,
    keyPrefix = 'rl:',
    message = 'Too many requests, please try again later.',
    keyGenerator = defaultKeyGenerator,
    skip,
  } = options;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (skip?.(req)) {
      return next();
    }

    const key = `${keyPrefix}${keyGenerator(req)}`;
    const now = Date.now();

    try {
      if (redis && redis.status === 'ready') {
        const result = (await redis.eval(
          SLIDING_WINDOW_SCRIPT,
          1,
          key,
          String(now),
          String(windowMs),
          String(max),
          randomUUID()
        )) as [number, number, number];

        const count = Number(result[0]);
        const ttlMs = Number(result[1]);
        const limited = Number(result[2]) === 1;

        setRateLimitHeaders(res, max, max - count, ttlMs);

        if (limited) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil(ttlMs / 1000))));
          throw new AppError(message, 429, 'RATE_LIMIT_EXCEEDED');
        }

        return next();
      }
    } catch (err) {
      if (err instanceof AppError) {
        return next(err);
      }
      logger.warn({ err }, 'Redis rate limit error, falling back to in-memory store');
    }

    // In-memory sliding window fallback when Redis is unavailable.
    const window = memoryStore.get(key) || { timestamps: [] };
    window.timestamps = window.timestamps.filter((timestamp) => now - timestamp < windowMs);

    const limited = window.timestamps.length >= max;
    if (!limited) {
      window.timestamps.push(now);
    }

    memoryStore.set(key, window);

    const resetMs = window.timestamps.length > 0
      ? window.timestamps[0] + windowMs - now
      : windowMs;

    setRateLimitHeaders(res, max, max - window.timestamps.length - (limited ? 0 : 0), resetMs);

    if (limited) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
      return next(new AppError(message, 429, 'RATE_LIMIT_EXCEEDED'));
    }

    next();
  };
}
