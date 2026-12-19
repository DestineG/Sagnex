import { z } from 'zod';
import { dueDateSchema, validTaskDate, uuidSchema as id, layoutModeSchema, revisionSchema, eventKindSchema, eventPrioritySchema, taskStatusSchema, taskNodeKindSchema, commentKindSchema, focusTargetSchema, eventRelationKindSchema, taskSchema, dependencySchema, taskLayoutSchema, eventGraphSchema, taskMoveSchema } from './entities.js';
const title = z.string().trim().min(1).max(160);
const description = z.string().trim().max(2000);
const expectedRevision = revisionSchema.optional();
export const createEventInputSchema = z.object({ title, description: description.default(''), kind: eventKindSchema.default('project'), priority: eventPrioritySchema.default('medium'), summary: z.string().trim().max(20000).nullable().default(null), labelIds: z.array(id).default([]) });
export const updateEventInputSchema = z.object({ title: title.optional(), description: description.optional(), kind: eventKindSchema.optional(), priority: eventPrioritySchema.optional(), summary: z.string().trim().max(20000).nullable().optional(), labelIds: z.array(id).optional(), archived: z.boolean().optional(), expectedRevision });
const coordinate=z.number().finite().min(-10_000_000).max(10_000_000);
const paired=(value:{positionX?:number;positionY?:number})=>(value.positionX===undefined)===(value.positionY===undefined);
const taskInput = z.object({ title, description: description.default(''), dueDate: dueDateSchema.nullish(), nodeKind: taskNodeKindSchema.default('task'), positionX: coordinate.optional(), positionY: coordinate.optional(), expectedRevision });
export const createTaskInputSchema=taskInput.refine(validTaskDate, "Head nodes cannot have a due date").refine(paired,"Both coordinates are required");
export const updateTaskInputSchema = z.object({ title: title.optional(), description: description.optional(), dueDate: dueDateSchema.nullish(), nodeKind: taskNodeKindSchema.optional(), expectedRevision, expectedEventRevision: revisionSchema.optional() }).refine(validTaskDate, "Head nodes cannot have a due date");
export const archiveTaskInputSchema = z.object({ archived: z.boolean().default(true), expectedRevision });
export const transitionTaskInputSchema = z.object({ toStatus: taskStatusSchema, confirmSoftDependencies: z.boolean().default(false), comment: z.string().trim().max(500).default(''), expectedRevision });
export const transitionTaskResultSchema = z.object({ task: taskSchema, focusRemoved: z.boolean(), suggestedNextTasks: z.array(taskSchema) });
const commentInput = z.object({ content: z.string().trim().min(1).max(4000), kind: commentKindSchema.default('note') });
export const createCommentInputSchema = z.union([commentInput.extend({ eventId: id, taskId: z.null().optional() }), commentInput.extend({ eventId: z.null().optional(), taskId: id })]);
export const batchCreateCommentsInputSchema = z.object({ comments: z.array(createCommentInputSchema).min(1).max(100) });
export const setFocusInputSchema = z.object({ target: focusTargetSchema, focused: z.boolean().default(true) }).strict();
export const removeFocusInputSchema = z.union([z.object({ target: focusTargetSchema }).strict(), z.object({ eventId: id, scope: z.literal('all') }).strict()]);
export const setRelationInputSchema = z.union([
  z.object({ sourceEventId: id, kind: eventRelationKindSchema, targetEventId: id, targetTaskId: z.null().optional() }),
  z.object({ sourceEventId: id, kind: z.literal('contributes_to'), targetEventId: z.null().optional(), targetTaskId: id })
]).refine(v => v.sourceEventId !== v.targetEventId, 'Self relation');
export const retireDependencyInputSchema = z.object({ retirementReason: z.string().trim().min(1).max(1000), expectedRevision });
export const createDependencyInputSchema = z.object({ sourceTaskId: id, targetTaskId: id, expectedRevision }).refine(v => v.sourceTaskId !== v.targetTaskId, 'Self dependency');
const layoutPositions = z
  .array(taskLayoutSchema.extend({ x: coordinate, y: coordinate }))
  .refine((v) => new Set(v.map((p) => p.taskId)).size === v.length, 'Duplicate layout task IDs');
export const updateLayoutInputSchema = z.object({
  positions: layoutPositions.min(1),
  expectedLayoutRevision: revisionSchema.optional(),
  expectedEpoch: id.optional()
});
export const layoutActionInputSchema = z
  .object({
    intent: z.enum(['drag', 'reflow', 'restore']),
    expectedLayoutRevision: revisionSchema,
    epoch: id,
    positions: layoutPositions.optional(),
    force: z.boolean().optional()
  })
  .strict()
  .refine(
    (v) =>
      v.intent === 'reflow'
        ? v.positions === undefined
        : v.positions !== undefined && (v.intent === 'restore' || v.positions.length > 0),
    'Invalid positions for layout action'
  );
export const layoutActionResultSchema = z.object({
  layoutMode: layoutModeSchema,
  layoutRevision: revisionSchema,
  epoch: id,
  positions: z.array(taskLayoutSchema),
  skipped: z.boolean()
});
export type LayoutActionInput = z.input<typeof layoutActionInputSchema>;
export type LayoutActionResult = z.infer<typeof layoutActionResultSchema>;
export const copyEventInputSchema = z.object({ title, mode: z.enum(['shallow', 'deep']) });
// Client-local task keys are resolved atomically by the server, never UUID guesses.
export const planTaskInputSchema = taskInput.omit({ expectedRevision: true }).extend({ key: z.string().trim().min(1) }).refine(validTaskDate, "Head nodes cannot have a due date").refine(paired);
export const planEventInputSchema = createEventInputSchema.extend({
  dryRun: z.boolean().default(false),
  tasks: z.array(planTaskInputSchema).default([]),
  edges: z.array(z.object({ sourceKey: z.string(), targetKey: z.string() })).default([]),
  relations: z.array(z.union([
    z.object({ kind: eventRelationKindSchema, targetEventId: id }).strict(),
    z.object({ kind: z.literal('contributes_to'), targetTaskId: id }).strict()
  ])).default([]),
  focus: z.union([z.object({ type: z.literal('event') }), z.object({ type: z.literal('tasks'), taskKeys: z.array(z.string()).min(1) })]).nullable().default(null)
}).superRefine((v, ctx) => {
  const keys = new Set(v.tasks.map(t => t.key));
  if (keys.size !== v.tasks.length) ctx.addIssue({ code: 'custom', message: 'Duplicate task keys' });
  const edges = new Set<string>();
  v.edges.forEach((e, i) => {
    const key = JSON.stringify([e.sourceKey, e.targetKey]);
    if (edges.has(key)) ctx.addIssue({ code: 'custom', path: ['edges', i], message: 'Duplicate edge' });
    edges.add(key);
  });
  for (const e of v.edges) if (!keys.has(e.sourceKey) || !keys.has(e.targetKey) || e.sourceKey === e.targetKey) ctx.addIssue({ code: 'custom', message: 'Invalid edge keys' });
  if (v.focus?.type === 'tasks' && v.focus.taskKeys.some(k => !keys.has(k))) ctx.addIssue({ code: 'custom', message: 'Unknown focus task key' });
});
export const planEventResultSchema = z.object({ dryRun: z.boolean(), graph: eventGraphSchema, taskIdsByKey: z.record(z.string(), id), operationKey: z.string().nullable() });
export const moveTasksPreviewInputSchema = z.object({ sourceEventId: id, targetEventId: id, taskIds: z.array(id).min(1) }).refine(v => v.sourceEventId !== v.targetEventId && new Set(v.taskIds).size === v.taskIds.length, 'Distinct events and unique tasks required');
export const boundaryDependencySchema = z.object({ dependency: dependencySchema, sourceTask: taskSchema, targetTask: taskSchema });
export const moveTasksPreviewResultSchema = z.object({ sourceEventId: id, targetEventId: id, sourcePositions:z.array(taskLayoutSchema).optional(),targetPositions:z.array(taskLayoutSchema).optional(),tasks: z.array(taskSchema), retainedDependencies: z.array(dependencySchema), boundaryDependencies: z.array(boundaryDependencySchema), sourceLayoutRevision:revisionSchema.optional(),targetLayoutRevision:revisionSchema.optional(),sourceRevision: revisionSchema, targetRevision: revisionSchema, offset: z.object({ x: z.number().finite(), y: z.number().finite() }), layouts: z.array(taskLayoutSchema), planHash: z.string().min(1) });
export const moveTasksApplyInputSchema = z.object({ sourceEventId: id, targetEventId: id, taskIds: z.array(id).min(1), planHash: z.string().min(1), expectedSourceRevision: revisionSchema, expectedTargetRevision: revisionSchema, retireDependencyIds: z.array(id).default([]), retirementReason: z.string().trim().min(1).max(1000).optional() })
  .refine(v => !v.retireDependencyIds.length || !!v.retirementReason, 'Retirement reason required')
  .refine(v => v.sourceEventId !== v.targetEventId && new Set(v.taskIds).size === v.taskIds.length && new Set(v.retireDependencyIds).size === v.retireDependencyIds.length, 'Distinct events and unique task/dependency IDs required');
export const moveTasksApplyResultSchema = z.object({ tasks: z.array(taskSchema), moves: z.array(taskMoveSchema), retiredDependencies: z.array(dependencySchema), sourceLayoutRevision:revisionSchema.optional(),targetLayoutRevision:revisionSchema.optional(),sourceRevision: revisionSchema, targetRevision: revisionSchema, operationKey: z.string().nullable() });
export type CreateEventInput = z.input<typeof createEventInputSchema>;
export type UpdateEventInput = z.input<typeof updateEventInputSchema>;
export type CreateTaskInput = z.input<typeof createTaskInputSchema>;
export type UpdateTaskInput = z.input<typeof updateTaskInputSchema>;
export type ArchiveTaskInput = z.input<typeof archiveTaskInputSchema>;
export type TransitionTaskInput = z.input<typeof transitionTaskInputSchema>;
export type TransitionTaskResult = z.infer<typeof transitionTaskResultSchema>;
export type CreateCommentInput = z.input<typeof createCommentInputSchema>;
export type BatchCreateCommentsInput = z.input<typeof batchCreateCommentsInputSchema>;
export type SetFocusInput = z.input<typeof setFocusInputSchema>;
export type RemoveFocusInput = z.input<typeof removeFocusInputSchema>;
export type SetRelationInput = z.input<typeof setRelationInputSchema>;
export type RetireDependencyInput = z.input<typeof retireDependencyInputSchema>;
export type CreateDependencyInput = z.input<typeof createDependencyInputSchema>;
export type UpdateLayoutInput = z.input<typeof updateLayoutInputSchema>;
export type CopyEventInput = z.input<typeof copyEventInputSchema>;
export type PlanEventInput = z.input<typeof planEventInputSchema>;
export type PlanEventResult = z.infer<typeof planEventResultSchema>;
export type MoveTasksPreviewInput = z.input<typeof moveTasksPreviewInputSchema>;
export type MoveTasksPreviewResult = z.infer<typeof moveTasksPreviewResultSchema>;
export type MoveTasksApplyInput = z.input<typeof moveTasksApplyInputSchema>;
export type MoveTasksApplyResult = z.infer<typeof moveTasksApplyResultSchema>;
