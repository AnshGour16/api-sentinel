import { Job, Worker } from 'bullmq';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { replaysService } from '../modules/replays/replays.service';
import { ReplayJob } from '../modules/replays/replays.types';
import { createQueueConnection } from '../queues/check.queue';
import { REPLAY_QUEUE_NAME } from '../queues/replay.queue';

let replayWorkerInstance: Worker<ReplayJob> | null = null;

export function startReplayWorker(): Worker<ReplayJob> {
  if (replayWorkerInstance) {
    return replayWorkerInstance;
  }

  logger.info(
    { concurrency: env.REPLAY_WORKER_CONCURRENCY },
    'Starting authorized replay worker...'
  );

  replayWorkerInstance = new Worker<ReplayJob>(
    REPLAY_QUEUE_NAME,
    async (job: Job<ReplayJob>) => {
      await replaysService.executeReplay(job.data);
      return { success: true };
    },
    {
      connection: createQueueConnection(),
      concurrency: env.REPLAY_WORKER_CONCURRENCY,
    }
  );

  replayWorkerInstance.on('completed', (job) => {
    logger.debug({ jobId: job.id }, 'Replay worker completed job');
  });

  replayWorkerInstance.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, err: err.message },
      'Replay worker failed job execution'
    );
  });

  replayWorkerInstance.on('error', (err) => {
    logger.warn({ err: err.message }, 'Replay worker client error');
  });

  return replayWorkerInstance;
}

export async function closeReplayWorker(): Promise<void> {
  if (replayWorkerInstance) {
    logger.info('Closing replay worker...');
    await replayWorkerInstance.close();
    replayWorkerInstance = null;
    logger.info('Replay worker closed');
  }
}
