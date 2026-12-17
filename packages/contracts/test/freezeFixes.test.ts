import { expect, it } from 'vitest';
import {
  hydratedEventRelationSchema, eventGraphSchema, timelineResponseSchema,
  reviewDigestResponseSchema, searchResponseSchema, focusWorkspaceSchema,
  createEventInputSchema, updateEventInputSchema, planEventInputSchema,
  updateLayoutInputSchema, createCommentInputSchema, apiErrorCodeSchema,
  listEventsQuerySchema, briefQuerySchema, reviewQuerySchema, timelineQuerySchema, searchQuerySchema
} from '../src/index.js';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = '2026-12-17T00:00:00Z';
const eventRef = { id: id(2), title: 'Target event', kind: 'domain', priority: 'high', archivedAt: null };
const taskRef = { id: id(3), eventId: id(2), title: 'Target task', status: 'not_started', archivedAt: null };
const relation = { id: id(4), sourceEventId: id(1), sourceEventTitle: 'Source', kind: 'contributes_to', createdAt: at, targetEventId: id(2), targetTaskId: null, targetEvent: eventRef, targetTask: null };

it('hydrates both relation directions and keeps XOR, identity and follows restrictions', () => {
  expect(hydratedEventRelationSchema.parse({ ...relation, direction: 'incoming' })).toMatchObject({ sourceEventTitle: 'Source', targetEvent: { title: 'Target event' } });
  const taskRelation = { ...relation, targetEventId: null, targetTaskId: id(3), targetEvent: null, targetTask: { ...taskRef, eventTitle: 'Target event' } };
  expect(hydratedEventRelationSchema.parse(taskRelation).targetTask?.eventTitle).toBe('Target event');
  expect(hydratedEventRelationSchema.safeParse({ ...taskRelation, kind: 'follows' }).success).toBe(false);
  expect(hydratedEventRelationSchema.safeParse({ ...relation, targetTaskId: id(3) }).success).toBe(false);
  expect(hydratedEventRelationSchema.safeParse({ ...relation, targetEvent: { ...eventRef, id: id(99) } }).success).toBe(false);
  expect(hydratedEventRelationSchema.safeParse({ ...relation, targetEvent: null }).success).toBe(true);
  expect(eventGraphSchema.shape.relations.parse([relation])[0]?.sourceEventTitle).toBe('Source');
  expect(timelineResponseSchema.shape.relations.parse([relation])[0]?.sourceEventTitle).toBe('Source');
});

it('aggregate responses require self-contained reference arrays and archive governance', () => {
  const refs = { referencedEvents: [eventRef], referencedTasks: [taskRef] };
  const window = { since: at, until: at, cursor: null };
  const review = { ...window, ...refs, completedTasks: [], comments: [], stateChanges: [], moves: [], stalledProjects: [], readyToArchiveProjects: [] };
  expect(reviewDigestResponseSchema.parse(review).referencedTasks[0]?.title).toBe('Target task');
  expect(reviewDigestResponseSchema.safeParse({ ...review, readyToArchiveProjects: undefined }).success).toBe(false);
  expect(reviewDigestResponseSchema.safeParse({ ...review, referencedEvents: undefined }).success).toBe(false);
  expect(timelineResponseSchema.parse({ ...window, ...refs, events: [], comments: [], stateChanges: [], moves: [], relations: [relation] }).referencedEvents).toEqual([eventRef]);
  expect(searchResponseSchema.parse({ ...refs, query: 'target', events: [], tasks: [], comments: [], cursor: null }).referencedTasks).toEqual([taskRef]);
  const workspace = { projects: [], domainsAndCollections: [], practices: [], inboxEventId: null, readyToArchiveProjectCount: 0, inboxPendingCount: 0, stalledProjectCount: 0, activeUnfocusedCount: 0 };
  expect(focusWorkspaceSchema.parse(workspace)).toEqual(workspace);
  expect(focusWorkspaceSchema.safeParse({ ...workspace, readyToArchiveProjectCount: -1 }).success).toBe(false);
});

it('archive is a server-owned operation and creation carries no revisions', () => {
  expect(updateEventInputSchema.parse({ summary: 'done', archived: true, expectedRevision: 2 })).toEqual({ summary: 'done', archived: true, expectedRevision: 2 });
  expect(updateEventInputSchema.parse({ archived: false })).toEqual({ archived: false });
  expect(updateEventInputSchema.shape).not.toHaveProperty('archivedAt');
  expect(createEventInputSchema.shape).not.toHaveProperty('expectedRevision');
  const plan = planEventInputSchema.parse({ title: 'Plan', expectedRevision: 4, tasks: [{ key: ' a ', title: 'Task', expectedRevision: 5 }] });
  expect(plan).not.toHaveProperty('expectedRevision');
  expect(plan.tasks[0]).not.toHaveProperty('expectedRevision');
  expect(plan.tasks[0]?.key).toBe('a');
});

it('rejects blank or normalized duplicate keys, duplicate edges and duplicate layout IDs', () => {
  expect(planEventInputSchema.safeParse({ title: 'Plan', tasks: [{ key: ' ', title: 'Task' }] }).success).toBe(false);
  expect(planEventInputSchema.safeParse({ title: 'Plan', tasks: [{ key: 'a', title: 'A' }, { key: ' a ', title: 'B' }] }).success).toBe(false);
  const edge = { sourceKey: 'a', targetKey: 'b' };
  const plan = { title: 'Plan', tasks: [{ key: 'a', title: 'A' }, { key: 'b', title: 'B' }], edges: [edge] };
  expect(planEventInputSchema.safeParse(plan).success).toBe(true);
  expect(planEventInputSchema.safeParse({ ...plan, edges: [edge, edge] }).success).toBe(false);
  const position = { taskId: id(3), x: 1, y: 2 };
  expect(updateLayoutInputSchema.safeParse({ positions: [position] }).success).toBe(true);
  expect(updateLayoutInputSchema.safeParse({ positions: [position, { ...position, x: 9 }] }).success).toBe(false);
});

it.each(['note', 'decision', 'milestone'])('permits 4000-character %s comments but no more', kind => {
  expect(createCommentInputSchema.safeParse({ taskId: id(3), kind, content: 'x'.repeat(4000) }).success).toBe(true);
  expect(createCommentInputSchema.safeParse({ taskId: id(3), kind, content: 'x'.repeat(4001) }).success).toBe(false);
});
it('exports conflict codes', () => {
  expect(apiErrorCodeSchema.parse('CONFLICT')).toBe('CONFLICT');
  expect(apiErrorCodeSchema.parse('PLAN_HASH_MISMATCH')).toBe('PLAN_HASH_MISMATCH');
});

it('shares event query names and parses booleans without truthiness coercion', () => {
  const result = listEventsQuerySchema.parse({ kind: 'domain', projectExecutionStatus: 'ready', activityState: 'active', priority: 'high', labelId: id(2), archived: 'false', focused: 'true', active: false, search: ' topic ', preview: 'false', cursor: 'opaque', limit: '25' });
  expect(result).toMatchObject({ archived: false, focused: true, active: false, search: 'topic', preview: false, limit: 25 });
  expect(listEventsQuerySchema.parse({})).toEqual({ preview: false, limit: 50 });
  for (const value of ['yes', '', '0', ['true']]) expect(listEventsQuerySchema.safeParse({ archived: value }).success).toBe(false);
  expect(listEventsQuerySchema.safeParse({ labelId: 'bad' }).success).toBe(false);
  expect(listEventsQuerySchema.safeParse({ status: 'ready' }).success).toBe(false);
});
it('validates bounded pagination, explicit search and ordered ISO time windows', () => {
  expect(briefQuerySchema.parse({})).toEqual({ mode: 'focus', limit: 50 });
  expect(briefQuerySchema.parse({ mode: 'all', limit: 100 }).mode).toBe('all');
  expect(searchQuerySchema.parse({ q: ' test ' }).q).toBe('test');
  expect(searchQuerySchema.safeParse({ q: ' ' }).success).toBe(false);
  for (const limit of [0, 101, 1.5, '', '1.5', true, null]) expect(briefQuerySchema.safeParse({ limit }).success).toBe(false);
  for (const schema of [reviewQuerySchema, timelineQuerySchema]) {
    expect(schema.safeParse({ since: at, until: at, cursor: 'opaque', limit: '1' }).success).toBe(true);
    expect(schema.safeParse({ since: 'invalid' }).success).toBe(false);
    expect(schema.safeParse({ since: at, until: '2026-01-01T00:00:00Z' }).success).toBe(false);
  }
});
