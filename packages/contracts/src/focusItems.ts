import { z } from 'zod';
import { uuidSchema } from './primitives.js';
const focusBase = z.object({ id: uuidSchema, createdAt: z.string() });
export const focusItemSchema = z.union([
  focusBase.extend({ eventId: uuidSchema, taskId: z.null() }),
  focusBase.extend({ eventId: z.null(), taskId: uuidSchema })
]);
export const focusTargetSchema = z.discriminatedUnion('type', [z.object({ type: z.literal('event'), eventId: uuidSchema }).strict(), z.object({ type: z.literal('task'), taskId: uuidSchema }).strict()]);
export type FocusItem = z.infer<typeof focusItemSchema>;
export type FocusTarget = z.infer<typeof focusTargetSchema>;
