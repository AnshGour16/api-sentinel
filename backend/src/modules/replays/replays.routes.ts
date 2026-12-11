import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { replaysController } from './replays.controller';

export const replaysRouter = Router();

replaysRouter.use(authMiddleware);

const replayBurstLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyPrefix: 'rl:replays:burst:',
  message: 'Replay request burst limit exceeded. Slow down and retry.',
});

// The service enforces a separate hourly quota and audit record for each replay.
replaysRouter.post('/', replayBurstLimiter, replaysController.create);
replaysRouter.get('/', replaysController.list);
replaysRouter.get('/:id', replaysController.getById);
