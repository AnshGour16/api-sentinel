import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth';
import { systemController } from './system.controller';

export const systemRouter = Router();

systemRouter.use(authMiddleware);
systemRouter.get('/metrics', systemController.getMetrics);
