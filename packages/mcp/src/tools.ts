import { z } from 'zod';
import * as C from '@sagnex/contracts';
import { reflowInput, SagnexApiError, ResolutionError, resolveEvent, resolveTask, type SagnexClient } from '@sagnex/sdk';
const ref = z.string().trim().min(1).describe('UUID, eight-character ID prefix, or unique title substring');
const idempotencyKey = z.string().trim().min(1).max(255).describe('Stable caller-supplied action ID; reuse the same key when retrying');
const key = { idempotencyKey };
const previewKey = { idempotencyKey: idempotencyKey.optional() };
const target = z.discriminatedUnion('type', [z.object({ type: z.literal('event'), eventId: ref }).strict(), z.object({ type: z.literal('task'), taskId: ref }).strict()]);
const comment = z.object({ target, content: z.string().trim().min(1).max(4000), kind: C.commentKindSchema.default('note') }).strict();
const relation = z.union([z.object({ kind: C.eventRelationKindSchema, targetEventId: ref }).strict(), z.object({ kind: z.literal('contributes_to'), targetTaskId: ref }).strict()]);
const move = { sourceEventId: ref, targetEventId: ref, taskIds: z.array(ref).min(1) };
const mutation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), eventId: ref, input: C.createTaskInputSchema.strict().describe('Optional dueDate YYYY-MM-DD for ordinary tasks') }).strict(),
  z.object({ action: z.literal('update'), taskId: ref, input: C.updateTaskInputSchema.strict().describe('Omit dueDate to keep it, pass null to clear') }).strict(),
  z.object({ action: z.literal('archive'), taskId: ref, input: C.archiveTaskInputSchema.strict().default({ archived: true }) }).strict(),
  z.object({ action: z.literal('add_dep'), eventId: ref, sourceTaskId: ref, targetTaskId: ref, expectedRevision: C.revisionSchema.optional() }).strict(),
  z.object({ action: z.literal('retire_dep'), dependencyId: C.uuidSchema, input: C.retireDependencyInputSchema.strict() }).strict(),
  z.object({ action: z.literal('auto_layout'), eventId: ref, force:z.boolean().optional() }).strict()
]);
export const toolSchemas = {
  sagnex_brief: C.briefQuerySchema,
  sagnex_query_events: z.object({ eventId: ref.optional(), query: C.listEventsQuerySchema.optional() }).strict(),
  sagnex_get_task: z.object({ taskId: ref }).strict(),
  sagnex_search: C.searchQuerySchema,
  sagnex_review: z.object({ mode: z.enum(['digest', 'timeline']).default('digest'), query: C.reviewQuerySchema.optional() }).strict(),
  sagnex_add_comments: z.object({ comments: z.array(comment).min(1).max(100), ...key }).strict(),
  sagnex_transition_task: z.object({ taskId: ref, input: C.transitionTaskInputSchema.strict(), ...key }).strict(),
  sagnex_capture_inbox: z.object({ title: z.string().trim().min(1).max(160), description: z.string().trim().max(2000).optional(), eventId: ref.optional(), ...key }).strict(),
  sagnex_set_focus: z.object({ target, focused: z.boolean().default(true), scope: z.literal('all').optional(), ...key }).strict().refine(v => !v.scope || (!v.focused && v.target.type === 'event'), 'scope all requires an event target and focused false'),
  sagnex_plan_event: z.object({ input: C.planEventInputSchema.safeExtend({ tasks: z.array(C.planTaskInputSchema.strict()).default([]), relations: z.array(relation).default([]) }).strict(), idempotencyKey: idempotencyKey.describe('Required unless input.dryRun is true; reuse the same stable action ID when retrying').optional() }).strict().refine(v => v.input.dryRun || v.idempotencyKey !== undefined, { path: ['idempotencyKey'], message: 'idempotencyKey is required unless input.dryRun is true' }),
  sagnex_update_event: z.object({ eventId: ref, input: C.updateEventInputSchema.strict(), ...key }).strict(),
  sagnex_mutate_task: z.object({ mutation, ...key }).strict(),
  sagnex_move_tasks_preview: z.object({ ...move, ...previewKey }).strict(),
  sagnex_move_tasks_apply: z.object({ ...move, planHash: z.string().min(1), expectedSourceRevision: C.revisionSchema, expectedTargetRevision: C.revisionSchema, retireDependencyIds: z.array(C.uuidSchema).default([]), retirementReason: z.string().trim().min(1).max(1000).optional(), ...key }).strict(),
  sagnex_set_relation: z.object({ sourceEventId: ref, relation, ...key }).strict()
};
export type ToolName = keyof typeof toolSchemas;
export const toolDescriptions: Record<ToolName, string> = {
  sagnex_brief: 'Read the Focus workset (default) or all events and ready tasks, with workspace.upcomingDue across events.',
  sagnex_query_events: 'Read a paginated event list or a complete event graph.',
  sagnex_get_task: 'Read a task with event, comments and historical changes.',
  sagnex_search: 'Search the server read model; follow the cursor for more results.',
  sagnex_review: 'Read a bounded digest or timeline and historical references.',
  sagnex_add_comments: 'Append notes, decisions or milestones atomically. Never changes task status. Reuse idempotencyKey when retrying.',
  sagnex_transition_task: 'Perform one task transition. Conflicts require explicit user confirmation; never automatically force.',
  sagnex_capture_inbox: 'Create a task in the configured Inbox collection, or an explicit collection. Does not create an implicit Inbox.',
  sagnex_set_focus: 'Set or remove attention without changing task status. Clearing an event workset requires explicit scope all.',
  sagnex_plan_event: 'Atomically plan an event, tasks, edges, relations and Focus. input.dryRun validates without applying.',
  sagnex_update_event: 'Update event metadata, labels, kind, summary or archive state with optional revision checking.',
  sagnex_mutate_task: 'Add, update or archive a task; add or retire an edge; or lay out the graph. No hard deletion.',
  sagnex_move_tasks_preview: 'Preview preserved internal edges and boundary edges, revisions and plan hash before moving tasks.',
  sagnex_move_tasks_apply: 'Apply a reviewed move with its hash and revisions. Boundary retirement requires exact dependency IDs and a reason.',
  sagnex_set_relation: 'Set a nonblocking follows or contributes_to relation; never changes dependency graphs.'
};
type Args<K extends ToolName> = z.output<(typeof toolSchemas)[K]>;
export function createToolHandlers(client: SagnexClient) {
  const eventId = async (query: string) => (await resolveEvent(client, query)).id;
  const taskId = async (query: string) => (await resolveTask(client, query)).task.id;
  const resolveTarget = async (value: z.output<typeof target>): Promise<C.FocusTarget> => value.type === 'event' ? { type: 'event', eventId: await eventId(value.eventId) } : { type: 'task', taskId: await taskId(value.taskId) };
  const resolveRelation = async (value: z.output<typeof relation>) => 'targetTaskId' in value ? { kind: value.kind, targetTaskId: await taskId(value.targetTaskId) } : { kind: value.kind, targetEventId: await eventId(value.targetEventId) };
  const resolveMove = async (v: { sourceEventId: string; targetEventId: string; taskIds: string[] }) => ({ sourceEventId: await eventId(v.sourceEventId), targetEventId: await eventId(v.targetEventId), taskIds: await Promise.all(v.taskIds.map(taskId)) });
  const handlers: { [K in ToolName]: (args: Args<K>) => Promise<unknown> } = {
    sagnex_brief: a => client.brief(a),
    sagnex_query_events: async a => a.eventId ? client.getEvent(await eventId(a.eventId)) : client.listEvents(a.query),
    sagnex_get_task: async a => client.getTask(await taskId(a.taskId)),
    sagnex_search: a => client.search(a),
    sagnex_review: a => a.mode === 'timeline' ? client.timeline(a.query) : client.review(a.query),
    sagnex_add_comments: async a => client.batchCreateComments({ comments: await Promise.all(a.comments.map(async c => { const t = await resolveTarget(c.target); return { content: c.content, kind: c.kind, ...(t.type === 'task' ? { taskId: t.taskId } : { eventId: t.eventId }) }; })) }, a),
    sagnex_transition_task: async a => client.transitionTask(await taskId(a.taskId), a.input, a),
    sagnex_capture_inbox: async a => {
      const inboxId = a.eventId ? await eventId(a.eventId) : (await client.getWorkspace()).inboxEventId;
      if (!inboxId) throw new Error('Inbox is not configured; supply an explicit collection eventId');
      const event = await client.getEvent(inboxId);
      if (event.kind !== 'collection' || event.archivedAt) throw new Error('Inbox must be a live collection');
      return client.createTask(inboxId, { title: a.title, description: a.description }, a);
    },
    sagnex_set_focus: async a => { const t = await resolveTarget(a.target); return a.scope === 'all' && t.type === 'event' ? client.removeFocus({ eventId: t.eventId, scope: 'all' }, a) : client.setFocus({ target: t, focused: a.focused }, a); },
    sagnex_plan_event: async a => client.planEvent(C.planEventInputSchema.parse({ ...a.input, relations: await Promise.all(a.input.relations.map(resolveRelation)) }), a),
    sagnex_update_event: async a => client.updateEvent(await eventId(a.eventId), a.input, a),
    sagnex_mutate_task: async a => {
      const m = a.mutation;
      switch (m.action) {
        case 'add': return client.createTask(await eventId(m.eventId), m.input, a);
        case 'update': return client.updateTask(await taskId(m.taskId), m.input, a);
        case 'archive': return client.archiveTask(await taskId(m.taskId), m.input, a);
        case 'add_dep': return client.createDependency(await eventId(m.eventId), C.createDependencyInputSchema.parse({ sourceTaskId: await taskId(m.sourceTaskId), targetTaskId: await taskId(m.targetTaskId), expectedRevision: m.expectedRevision }), a);
        case 'retire_dep': return client.retireDependency(m.dependencyId, m.input, a);
        case 'auto_layout': { const graph = await client.getEvent(await eventId(m.eventId)); return client.layoutAction(graph.id,reflowInput(graph, m.force === true),a); }
      }
    },
    sagnex_move_tasks_preview: async a => client.movePreview(C.moveTasksPreviewInputSchema.parse(await resolveMove(a)), a),
    sagnex_move_tasks_apply: async a => client.moveApply(C.moveTasksApplyInputSchema.parse({ ...a, ...await resolveMove(a) }), a),
    sagnex_set_relation: async a => client.setRelation(C.setRelationInputSchema.parse({ sourceEventId: await eventId(a.sourceEventId), ...await resolveRelation(a.relation) }), a)
  };
  return handlers;
}
export async function executeTool(client: SagnexClient, name: ToolName, input: unknown) {
  try {
    const parsed = toolSchemas[name].parse(input);
    const handler = createToolHandlers(client)[name] as (args: typeof parsed) => Promise<unknown>;
    const result = await handler(parsed);
    const data = (result && typeof result === 'object' ? result : { result }) as Record<string, unknown>;
    const entity = (data.task ?? data.graph ?? data) as Record<string, unknown>;
    const isWrite = Object.keys(toolSchemas).indexOf(name) >= 5;
    const structuredContent = isWrite ? { ...data, id: entity.id ?? null, revision: entity.revision ?? null, operationKey: data.operationKey ?? ('idempotencyKey' in parsed ? parsed.idempotencyKey ?? null : null) } : data;
    return { content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }], structuredContent };
  } catch (error) {
    const detail = error instanceof SagnexApiError ? { status: error.status, code: error.code, message: error.message, details: error.details } : error instanceof ResolutionError ? { code: error.code, message: error.message, details: { candidates: error.candidates } } : { code: error instanceof z.ZodError ? 'VALIDATION_ERROR' : 'TOOL_ERROR', message: error instanceof Error ? error.message : String(error) };
    const structuredContent = { error: detail };
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }], structuredContent };
  }
}
