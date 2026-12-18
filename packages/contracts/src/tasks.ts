import { z } from 'zod';
import { uuidSchema, revisionSchema, taskStatusSchema, taskNodeKindSchema } from './primitives.js';
export const headProgressSchema = z.object({
  total: z.number().int().nonnegative(),
  notStarted: z.number().int().nonnegative(),
  inProgress: z.number().int().nonnegative(),
  paused: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  isDerived: z.boolean(),
  isStalled: z.boolean(),
});
export const taskRecordSchema = z.object({
  id: uuidSchema,
  eventId: uuidSchema,
  title: z.string(),
  description: z.string(),
  nodeKind: taskNodeKindSchema.optional(),
  status: taskStatusSchema,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  statusChangedAt: z.string(),
  revision: revisionSchema,
});
export const taskSchema = taskRecordSchema.extend({
  positionX: z.number().finite(),
  positionY: z.number().finite(),
  storedStatus: taskStatusSchema.optional(),
  headProgress: headProgressSchema.nullable().optional(),
});
export const taskLayoutSchema = z.object({ taskId: uuidSchema, x: z.number().finite(), y: z.number().finite() });
export const dependencySchema = z.object({ id: uuidSchema, sourceTaskId: uuidSchema, targetTaskId: uuidSchema, createdAt: z.string(), retiredAt: z.string().nullable(), retirementReason: z.string().nullable() }).refine(v => v.sourceTaskId !== v.targetTaskId, 'Dependency cannot reference itself');
export const stateChangeSchema = z.object({ id: uuidSchema, taskId: uuidSchema, fromStatus: taskStatusSchema, toStatus: taskStatusSchema, comment: z.string().nullable(), changedAt: z.string(), eventIdAtRecord: uuidSchema.nullable() });
export const taskMoveSchema = z.object({ id: uuidSchema, taskId: uuidSchema, fromEventId: uuidSchema, toEventId: uuidSchema, movedAt: z.string(), operationKey: z.string().nullable() }).refine(v => v.fromEventId !== v.toEventId, 'Move requires distinct events');
export type HeadProgress = z.infer<typeof headProgressSchema>;
export type TaskRecord = z.infer<typeof taskRecordSchema>;
export type Task = z.infer<typeof taskSchema>;
export type TaskLayout = z.infer<typeof taskLayoutSchema>;
export type Dependency = z.infer<typeof dependencySchema>;
export type StateChange = z.infer<typeof stateChangeSchema>;
export type TaskMove = z.infer<typeof taskMoveSchema>;
