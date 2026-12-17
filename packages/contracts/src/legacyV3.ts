import { z } from 'zod';

export const taskStatusSchema = z.enum([
  'not_started',
  'in_progress',
  'paused',
  'completed'
]);

export const eventPrioritySchema = z.enum([
  'high',
  'medium',
  'low'
]);

export const labelIconValues = [
  'tag',
  'book-open',
  'briefcase-business',
  'code-2',
  'calendar-days',
  'flag',
  'star',
  'house',
  'heart-pulse',
  'graduation-cap',
  'palette',
  'plane',
  'shopping-bag',
  'dumbbell',
  'lightbulb',
  'target',
  'wallet-cards',
  'music',
  'camera',
  'users'
] as const;

export const builtinLabelIconSchema = z.enum(labelIconValues);
export const labelIconSchema = z.union([
  builtinLabelIconSchema,
  z.string().startsWith('emoji:').max(40),
  z.string().startsWith('svg:').max(20_004)
]);

export const labelSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  color: z.string(),
  icon: labelIconSchema.default('tag'),
  usageCount: z.number().int().nonnegative().default(0),
  createdAt: z.string()
});

export const taskSchema = z.object({
  id: z.string().uuid(),
  eventId: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  status: taskStatusSchema,
  positionX: z.number(),
  positionY: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  statusChangedAt: z.string().optional()
}).transform((task) => ({ ...task, statusChangedAt: task.statusChangedAt ?? task.createdAt }));

export const dependencySchema = z.object({
  id: z.string().uuid(),
  eventId: z.string().uuid(),
  sourceTaskId: z.string().uuid(),
  targetTaskId: z.string().uuid(),
  createdAt: z.string()
});

export const stateChangeSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  fromStatus: taskStatusSchema,
  toStatus: taskStatusSchema,
  comment: z.string().max(500).nullable(),
  changedAt: z.string()
});

export const taskCommentSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  content: z.string().min(1).max(1000),
  createdAt: z.string()
});

export const createLabelInputSchema = z.object({
  name: z.string().trim().min(1).max(48),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  icon: labelIconSchema.optional().default('tag')
});

export const updateLabelInputSchema = z.object({
  name: z.string().trim().min(1).max(48).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  icon: labelIconSchema.optional()
}).refine(
  (value) => value.name !== undefined || value.color !== undefined || value.icon !== undefined,
  'At least one field is required'
);

export const backupEnvelopeSchema = z.object({
  schemaVersion: z.literal(3),
  exportedAt: z.string(),
  labels: z.array(z.object({
    id: z.string().uuid(), name: z.string(), color: z.string(), icon: labelIconSchema.default('tag'), createdAt: z.string()
  })),
  events: z.array(z.object({
    id: z.string().uuid(), title: z.string(), description: z.string(), priority: eventPrioritySchema.default('medium'), archivedAt: z.string().nullable(), createdAt: z.string(), updatedAt: z.string()
  })),
  eventLabels: z.array(z.object({ eventId: z.string().uuid(), labelId: z.string().uuid() })),
  tasks: z.array(taskSchema),
  dependencies: z.array(dependencySchema),
  stateChanges: z.array(stateChangeSchema),
  taskComments: z.array(taskCommentSchema)
});

export type LabelIcon = z.infer<typeof labelIconSchema>;
export type Label = z.infer<typeof labelSchema>;
export type CreateLabelInput = z.input<typeof createLabelInputSchema>;
export type UpdateLabelInput = z.input<typeof updateLabelInputSchema>;
