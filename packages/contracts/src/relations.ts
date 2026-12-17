import { z } from 'zod';
import { uuidSchema, eventRelationKindSchema } from './primitives.js';
const relationBase = z.object({ id: uuidSchema, sourceEventId: uuidSchema, createdAt: z.string() });
export const eventRelationSchema = z.union([
  relationBase.extend({ kind: eventRelationKindSchema, targetEventId: uuidSchema, targetTaskId: z.null() }),
  relationBase.extend({ kind: z.literal('contributes_to'), targetEventId: z.null(), targetTaskId: uuidSchema })
]).refine(v => v.sourceEventId !== v.targetEventId, 'Relation cannot reference itself');
export type EventRelation = z.infer<typeof eventRelationSchema>;
