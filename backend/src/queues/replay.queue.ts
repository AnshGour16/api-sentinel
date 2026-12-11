import { Queue } from 'bullmq';
import { logger } from '../lib/logger';
import { ReplayJob } from '../modules/replays/replays.types';
import { createQueueConnection } from './check.queue';

export const REPLAY_QUEUE_NAME = 'authorized-replays';

let replayQueueInstance: Queue<ReplayJob> | null = null;

export function getReplayQueue(): Queue<ReplayJob> {
  if (!replayQueueInstance) {
    replayQueueInstance = new Queue<ReplayJob>(REPLAY_QUEUE_NAME, {
      connection: createQueueConnection(),
      defaultJobOptions: {
        attempts: 1, // Replays are user-triggered; never repeat automatically.
        removeOnComplete: { count: 1000, age: 3600 },
        removeOnFail: { count: 1000, age: 86400 },
      },
    });

    replayQueueInstance.on('error', (err) => {
      logger.warn({ err: err.message }, 'Replay queue encountered an error');
    });
  }

  return replayQueueInstance;
}

export async function enqueueReplayJob(job: ReplayJob): Promise<void> {
  await getReplayQueue().add('execute-replay', job, {
    jobId: job.executionId,
  });
}

export async function closeReplayQueue(): Promise<void> {
  if (replayQueueInstance) {
    logger.info('Closing replay queue...');
    await replayQueueInstance.close();
    replayQueueInstance = null;
    logger.info('Replay queue closed');
  }
}
