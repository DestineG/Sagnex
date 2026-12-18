import { z } from 'zod';
import { eventRecordSchema, taskRecordSchema, taskLayoutSchema, dependencySchema, stateChangeSchema, commentSchema, focusItemSchema, eventRelationSchema, taskMoveSchema, uuidSchema } from './entities.js';
import { labelIconSchema, backupEnvelopeSchema as v3 } from './legacyV3.js';
const backupEventSchema=eventRecordSchema.omit({layoutRevision:true,epoch:true});
export const backupEnvelopeV3Schema = v3;
export const operationReceiptSchema = z.object({ operationKey: z.string().min(1), requestHash: z.string().min(1), responseJson: z.string().refine(s => { try { JSON.parse(s); return true; } catch { return false; } }, 'Invalid receipt JSON'), createdAt: z.string() });
export const backupEnvelopeV4Schema = z.object({
  schemaVersion: z.literal(4), exportedAt: z.string(),
  events: z.array(backupEventSchema),
  labels: z.array(z.object({ id: uuidSchema, name: z.string(), color: z.string(), icon: labelIconSchema, createdAt: z.string() })),
  eventLabels: z.array(z.object({ eventId: uuidSchema, labelId: uuidSchema })),
  tasks: z.array(taskRecordSchema), taskLayouts: z.array(taskLayoutSchema), dependencies: z.array(dependencySchema),
  taskStateChanges: z.array(stateChangeSchema), comments: z.array(commentSchema), focusItems: z.array(focusItemSchema), eventRelations: z.array(eventRelationSchema), taskMoves: z.array(taskMoveSchema), operationReceipts: z.array(operationReceiptSchema)
}).strict();
export const backupEnvelopeSchema = backupEnvelopeV4Schema;
export const eventShareBundleSchema = z.object({ bundleType: z.literal('event-share'), schemaVersion: z.literal(4), exportedAt: z.string(), event: backupEventSchema, tasks: z.array(taskRecordSchema), taskLayouts: z.array(taskLayoutSchema), dependencies: z.array(dependencySchema), comments: z.array(commentSchema), taskStateChanges: z.array(stateChangeSchema), taskMoves: z.array(taskMoveSchema), relations: z.array(eventRelationSchema), externalReferences: z.array(z.object({ type: z.enum(['event', 'task', 'label']), id: uuidSchema, title: z.string().optional() })) }).strict();
export type BackupEnvelopeV3 = z.infer<typeof backupEnvelopeV3Schema>;
export type BackupEnvelopeV4 = z.infer<typeof backupEnvelopeV4Schema>;
export type BackupEnvelope = BackupEnvelopeV4;
export type EventShareBundle = z.infer<typeof eventShareBundleSchema>;
export type OperationReceipt = z.infer<typeof operationReceiptSchema>;
