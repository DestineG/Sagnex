import { z } from 'zod';
import { uuidSchema, eventRelationKindSchema } from './primitives.js';
import { eventRefSchema, taskRefSchema } from './references.js';
const relationBase = z.object({ id: uuidSchema, sourceEventId: uuidSchema, createdAt: z.string() });
export const eventRelationSchema = z.union([
  relationBase.extend({ kind: eventRelationKindSchema, targetEventId: uuidSchema, targetTaskId: z.null() }),
  relationBase.extend({ kind: z.literal('contributes_to'), targetEventId: z.null(), targetTaskId: uuidSchema })
]).refine(v => v.sourceEventId !== v.targetEventId, 'Relation cannot reference itself');
export type EventRelation = z.infer<typeof eventRelationSchema>;
export const hydratedEventRelationSchema = eventRelationSchema.and(z.object({
  direction: z.enum(['outgoing', 'incoming']).optional(),
  sourceEventTitle: z.string(),
  targetEvent: eventRefSchema.omit({ priority: true }).nullable(),
  targetTask: taskRefSchema.extend({ eventTitle: z.string() }).nullable()
})).refine(v =>
  (v.targetEvent === null || v.targetEvent.id === v.targetEventId) &&
  (v.targetTask === null || v.targetTask.id === v.targetTaskId),
  'Hydrated targets must match relation targets'
);
export type HydratedEventRelation = z.infer<typeof hydratedEventRelationSchema>;
