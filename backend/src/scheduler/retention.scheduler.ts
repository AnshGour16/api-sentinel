import { randomUUID } from 'crypto';
import { logger } from '../lib/logger';
import { redis } from '../lib/redis';
import { runRetentionCleanup } from '../services/retention.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCK_KEY = 'lock:retention-cleanup';
const LOCK_TTL_MS = 10 * 60 * 1000;

export class RetentionScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private readonly instanceId = randomUUID();
  private readonly intervalMs: number;

  constructor(intervalMs = DAY_MS) {
    this.intervalMs = intervalMs;
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    logger.info({ intervalMs: this.intervalMs }, 'Starting retention scheduler...');

    // Delay the first run to avoid competing with startup and migrations.
    this.timer = setInterval(() => {
      this.runOnce().catch((err) => {
        logger.error({ err }, 'Unhandled retention scheduler error');
      });
    }, this.intervalMs);

    this.timer.unref();

    const initial = setTimeout(() => {
      this.runOnce().catch((err) => {
        logger.error({ err }, 'Unhandled initial retention cleanup error');
      });
    }, 60_000);
    initial.unref();
  }

  stop(): void {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logger.info('Retention scheduler stopped');
  }

  async runOnce(): Promise<void> {
    if (!this.isRunning) return;

    let lockAcquired = false;
    try {
      if (redis.status === 'ready') {
        const acquired = await redis.set(
          LOCK_KEY,
          this.instanceId,
          'PX',
          LOCK_TTL_MS,
          'NX'
        );
        if (!acquired) {
          logger.debug('Another instance owns the retention lock, skipping cleanup');
          return;
        }
        lockAcquired = true;
      }

      await runRetentionCleanup();
    } catch (err) {
      logger.error({ err }, 'Retention cleanup failed');
    } finally {
      if (lockAcquired && redis.status === 'ready') {
        try {
          const owner = await redis.get(LOCK_KEY);
          if (owner === this.instanceId) {
            await redis.del(LOCK_KEY);
          }
        } catch {
          // Lock expires by TTL.
        }
      }
    }
  }
}

export const retentionScheduler = new RetentionScheduler();
