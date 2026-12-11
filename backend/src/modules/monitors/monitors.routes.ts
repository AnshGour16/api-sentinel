import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { monitorsController } from './monitors.controller';

import { incidentsController } from '../incidents/incidents.controller';
import { analyticsController } from '../analytics/analytics.controller';

export const monitorsRouter = Router();

// Enforce authentication on all monitor routes
monitorsRouter.use(authMiddleware);

// Per-user limit protects persistence and outbound-monitor management.
monitorsRouter.use(
  rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    keyPrefix: 'rl:monitors:',
    message: 'Monitor API rate limit exceeded. Please retry shortly.',
  })
);

// Base path: /api/v1/monitors
monitorsRouter.post('/', monitorsController.create);
monitorsRouter.get('/', monitorsController.list);
monitorsRouter.get('/:id', monitorsController.getById);
monitorsRouter.patch('/:id', monitorsController.update);
monitorsRouter.delete('/:id', monitorsController.delete);
monitorsRouter.post('/:id/pause', monitorsController.pause);
monitorsRouter.post('/:id/resume', monitorsController.resume);
monitorsRouter.get('/:id/incidents', incidentsController.listByMonitor);
monitorsRouter.get('/:id/checks', analyticsController.getChecks);
monitorsRouter.get('/:id/analytics', analyticsController.getAnalytics);
