import { Request, Response, NextFunction } from 'express';
import { pool } from '../../lib/db';
import { getCheckQueue } from '../../queues/check.queue';
import { getReplayQueue } from '../../queues/replay.queue';

interface QueueMetrics {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
}

async function readQueueMetrics(
  queue: ReturnType<typeof getCheckQueue> | ReturnType<typeof getReplayQueue>
): Promise<QueueMetrics | { error: string }> {
  try {
    const counts = await Promise.race([
      queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Queue metrics timed out')), 2000)
      ),
    ]);

    return {
      waiting: counts.waiting || 0,
      active: counts.active || 0,
      completed: counts.completed || 0,
      failed: counts.failed || 0,
      delayed: counts.delayed || 0,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Queue metrics unavailable' };
  }
}

export class SystemController {
  getMetrics = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const [checkQueue, replayQueue] = await Promise.all([
        readQueueMetrics(getCheckQueue()),
        readQueueMetrics(getReplayQueue()),
      ]);

      res.status(200).json({
        uptimeSeconds: Math.round(process.uptime()),
        memory: process.memoryUsage(),
        database: {
          total: pool.totalCount,
          idle: pool.idleCount,
          waiting: pool.waitingCount,
        },
        queues: {
          checks: checkQueue,
          replays: replayQueue,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  };
}

export const systemController = new SystemController();
