import { z } from 'zod';
import { uuidSchema, eventKindSchema, eventPrioritySchema, taskStatusSchema } from './primitives.js';

export const eventRefSchema = z.object({
  id: uuidSchema, title: z.string(), kind: eventKindSchema,
  priority: eventPrioritySchema, archivedAt: z.string().nullable()
});
export const taskRefSchema = z.object({
  id: uuidSchema, eventId: uuidSchema, title: z.string(),
  status: taskStatusSchema, archivedAt: z.string().nullable()
});
export type EventRef = z.infer<typeof eventRefSchema>;
export type TaskRef = z.infer<typeof taskRefSchema>;
