import { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../../lib/errors';
import {
  createReplaySchema,
  listReplaysQuerySchema,
  replayIdParamSchema,
} from './replays.schemas';
import { ReplaysService, replaysService } from './replays.service';

export class ReplaysController {
  constructor(private readonly service: ReplaysService = replaysService) {}

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = createReplaySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError('Invalid replay request', parsed.error.errors);
      }

      const replay = await this.service.createReplay(req.user!.id, parsed.data);
      res.status(202).json({ replay });
    } catch (err) {
      next(err);
    }
  };

  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = replayIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new ValidationError('Invalid replay ID', parsed.error.errors);
      }

      const replay = await this.service.getReplay(parsed.data.id, req.user!.id);
      res.status(200).json({ replay });
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = listReplaysQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid query parameters', parsed.error.errors);
      }

      const result = await this.service.listReplays(
        req.user!.id,
        parsed.data.limit,
        parsed.data.offset
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}

export const replaysController = new ReplaysController();
