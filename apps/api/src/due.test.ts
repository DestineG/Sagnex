import { afterEach, beforeEach, expect, it } from 'vitest';
import { briefResponseSchema, eventShareBundleSchema, focusWorkspaceSchema } from '@sagnex/contracts';
import { createDatabase } from './database.js';
import { SagnexStore } from './store.js';
import { createApp } from './app.js';

let context: ReturnType<typeof createDatabase>;
let app: ReturnType<typeof createApp>;
let s: SagnexStore;
beforeEach(() => {
  context = createDatabase(':memory:');
  app = createApp(context, { auth: { apiToken: 'test-write', readOnlyApiToken: 'test-read' } });
  s = new SagnexStore(context);
});
afterEach(async () => {
  await app.close();
  context.close();
});
const headers = { authorization: 'Bearer test-write' };
const read = { authorization: 'Bearer test-read' };
const dueDate = '2028-02-29';

it('S02 date-only CAS, undefined, idempotency and head validation via HTTP', async () => {
  const event = s.createEvent({ title: 'event' });
  const t = s.createTask(event.id, { title: 'task' });
  const before = s.getEvent(event.id);
  expect(t.dueDate).toBeNull();
  const patch = (payload: object, key?: string) => app.inject({
    method: 'PATCH', url: '/api/tasks/' + t.id, payload,
    headers: key ? { ...headers, 'idempotency-key': key } : headers,
  });
  const input = { expectedRevision: t.revision, dueDate };
  const result = await patch(input, 'due');
  expect(result.statusCode).toBe(200);
  expect(result.json()).toMatchObject({ dueDate, revision: 2, statusChangedAt: t.statusChangedAt });
  expect(s.getTaskHistory(t.id)).toEqual([]);
  expect(s.getEvent(event.id)).toMatchObject({ layoutRevision: before.layoutRevision, revision: before.revision + 1 });
  expect((await patch(input, 'due')).json()).toEqual(result.json());
  expect((await patch({ dueDate: null }, 'due')).json().error.code).toBe('IDEMPOTENCY_CONFLICT');
  const stale = await patch(input);
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error.code).toBe('REVISION_CONFLICT');
  expect(s.updateTask(t.id, { title: 'changed', dueDate: undefined }).dueDate).toBe(dueDate);
  expect((await patch({ description: 'keep' })).json().dueDate).toBe(dueDate);
  for (const payload of [{ nodeKind: 'head' }, { dueDate: '' }, { dueDate: '2027-02-29' }]) {
    const invalid = await patch(payload);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('VALIDATION_ERROR');
  }
  expect((await patch({ nodeKind: 'head', dueDate: null })).json()).toMatchObject({ nodeKind: 'head', dueDate: null });
  expect((await patch({ dueDate })).statusCode).toBe(400);
  expect((await app.inject({ method: 'PATCH', url: '/api/tasks/' + t.id, headers: read, payload: { dueDate: null } })).statusCode).toBe(403);
});

it('S02 plan rollback, successors, copies, moves and backup compatibility', () => {
  const one = { key: 'one', title: 'first', dueDate };
  expect(() => s.planEvent({ title: 'invalid', tasks: [one, { ...one, key: 'two', nodeKind: 'head' }] })).toThrow();
  expect(s.listEvents({}).events).toHaveLength(0);
  const { graph } = s.planEvent({ title: 'ok', tasks: [one] });
  const t = graph.tasks[0]!;
  expect(t.dueDate).toBe(dueDate);
  expect(() => s.createTask(graph.id, { title: 'bad', dueDate, nodeKind: 'head' })).toThrow();
  const child = s.createSuccessorTask(t.id, { title: 'next', dueDate }).task;
  expect(child.dueDate).toBe(dueDate);
  for (const mode of ['deep','shallow'] as const) {
    const copy = s.copyEvent(graph.id, { title: mode, mode });
    expect(copy.tasks.map(x => x.dueDate)).toEqual(mode === 'deep' ? [dueDate, dueDate] : [null, null]);
  }
  const move = { sourceEventId: graph.id, targetEventId: s.createEvent({ title: 'destination' }).id, taskIds: [t.id,child.id] };
  const preview = s.movePreview(move);
  s.moveApply({ ...move, planHash: preview.planHash, expectedSourceRevision: preview.sourceRevision,
    expectedTargetRevision: preview.targetRevision });
  expect(s.task(t.id)).toMatchObject({ dueDate, eventId: move.targetEventId });
  const share = eventShareBundleSchema.parse(s.exportEvent(move.targetEventId));
  expect(share.tasks[0]?.dueDate).toBe(dueDate);
  const backup = s.exportBackup();
  expect(backup.schemaVersion).toBe(4);
  s.importBackup(backup);
  expect(s.task(t.id).dueDate).toBe(dueDate);
  const row = backup.tasks.find(x => x.id === t.id)!;
  row.nodeKind = 'head';
  expect(() => s.importBackup(backup)).toThrow();
  row.nodeKind = 'task';
  row.dueDate = 'invalid';
  expect(() => s.importBackup(backup)).toThrow();
  delete row.dueDate;
  s.importBackup(backup);
  expect(s.task(t.id).dueDate).toBeNull();
});

it('S04 focus and both brief modes share unpaged dates without changing ready tasks', async () => {
  const event = s.createEvent({ title: 'outside' });
  const focused = s.createEvent({ title: 'inside' });
  const ready = s.createTask(focused.id, { title: 'ready' });
  const t = s.createTask(event.id, { title: 'due', dueDate: s.focusWorkspace().upcomingDue!.asOfDate });
  const target = { type: 'event' as const, eventId: focused.id };
  const written = s.setFocus({ target }).workspace;
  const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: read })).json();
  const workspace = focusWorkspaceSchema.parse(await get('/api/focus'));
  expect(workspace).toEqual(written);
  expect(workspace.upcomingDue).toMatchObject({ total: 1, items: [{ taskId: t.id }] });
  expect(workspace.projects.map(g => g.event.id)).toEqual([focused.id]);
  const brief = async (q: string) => briefResponseSchema.parse(await get('/api/brief?limit=1&mode=' + q));
  const first = await brief('all');
  expect(first.cursor).toBeTruthy();
  const focus = await brief('focus');
  expect(focus.readyTasks.map(x => x.id)).toEqual([ready.id]);
  for (const b of [focus, first, await brief('all&cursor=' + encodeURIComponent(first.cursor!))])
    expect(b.workspace).toEqual(workspace);
  const total = () => s.focusWorkspace().upcomingDue!.total;
  s.transitionTask(t.id, { toStatus: 'completed' });
  expect(total()).toBe(0);
  s.transitionTask(t.id, { toStatus: 'in_progress' });
  expect(total()).toBe(1);
  s.archiveTask(t.id, { archived: true });
  expect(total()).toBe(0);
  s.archiveTask(t.id, { archived: false });
  expect(total()).toBe(1);
  s.setArchived(event.id, true);
  expect(total()).toBe(0);
  s.setArchived(event.id, false);
  expect(total()).toBe(1);
  expect(s.task(t.id).dueDate).toBe(t.dueDate);
});
