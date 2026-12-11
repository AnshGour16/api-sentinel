import { z } from 'zod';

export const createReplaySchema = z.object({
  monitorId: z.string().uuid('monitorId must be a valid UUID'),
  targetEnvironment: z
    .string({ required_error: 'targetEnvironment is required' })
    .trim()
    .min(1, 'targetEnvironment is required')
    .max(50, 'targetEnvironment cannot exceed 50 characters')
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      'targetEnvironment may only contain letters, numbers, dots, dashes, and underscores'
    ),
  method: z.enum(['GET', 'HEAD'], {
    errorMap: () => ({ message: 'Replay is restricted to GET and HEAD methods' }),
  }).optional(),
  confirmEnvironment: z.literal(true, {
    errorMap: () => ({
      message: 'Explicit confirmEnvironment: true is required before a replay can be queued',
    }),
  }),
});

export const replayIdParamSchema = z.object({
  id: z.string().uuid('Invalid replay ID format. Must be a valid UUID'),
});

export const listReplaysQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateReplaySchemaType = z.infer<typeof createReplaySchema>;
export type ListReplaysQuerySchemaType = z.infer<typeof listReplaysQuerySchema>;
