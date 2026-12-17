import { z } from 'zod';
import { uuidSchema, commentKindSchema } from './primitives.js';
const commentBase = z.object({ id: uuidSchema, kind: commentKindSchema, content: z.string(), createdAt: z.string(), eventIdAtRecord: uuidSchema.nullable() });
export const commentSchema = z.union([
  commentBase.extend({ eventId: uuidSchema, taskId: z.null() }),
  commentBase.extend({ eventId: z.null(), taskId: uuidSchema })
]);
export type Comment = z.infer<typeof commentSchema>;
