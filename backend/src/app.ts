import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env';
import { logger } from './lib/logger';
import { redactUrl } from './utils/redact';
import { requestIdMiddleware } from './middleware/request-id';
import { errorHandlerMiddleware } from './middleware/error-handler';
import { notFoundMiddleware } from './middleware/not-found';
import { rateLimit } from './middleware/rate-limit';
import { healthRouter } from './modules/health/health.routes';
import { authRouter } from './modules/auth/auth.routes';
import { monitorsRouter } from './modules/monitors/monitors.routes';
import { replaysRouter } from './modules/replays/replays.routes';
import { systemRouter } from './modules/system/system.routes';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  // Security headers
  app.use(
    helmet({
      contentSecurityPolicy: false, // API responses; the SPA serves its own CSP.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  // Explicit CORS allowlist. Credentials are not used by this Bearer-token API.
  app.use(
    cors({
      origin: env.FRONTEND_ORIGIN,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Correlation-Id'],
    })
  );

  // Request correlation IDs
  app.use(requestIdMiddleware);

  // Body parsing with safe size limits
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: true, limit: '256kb' }));

  // Structured HTTP request logging (redacted, no payloads)
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();

    res.on('finish', () => {
      const durationMs = Math.round(Number(process.hrtime.bigint() - start) / 100_000) / 10;
      logger.info(
        {
          requestId: req.id,
          method: req.method,
          url: redactUrl(req.originalUrl),
          statusCode: res.statusCode,
          durationMs,
        },
        'HTTP request completed'
      );
    });

    next();
  });

  // Health endpoints are deliberately not rate-limited.
  app.use('/health', healthRouter);
  app.use('/api/v1/health', healthRouter);

  // Broad API protection. Per-user limits are applied inside authenticated
  // routers where an identity is available.
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 600,
    keyPrefix: 'rl:api:',
    message: 'API rate limit exceeded. Please retry later.',
    skip: (req) => req.originalUrl.startsWith('/api/v1/health'),
  });
  app.use('/api/v1', apiLimiter);

  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/monitors', monitorsRouter);
  app.use('/api/v1/replays', replaysRouter);
  app.use('/api/v1/system', systemRouter);

  // 404 handler
  app.use(notFoundMiddleware);

  // Centralized error handler
  app.use(errorHandlerMiddleware);

  return app;
}

export const app = createApp();
