import { describe, expect, it, vi } from 'vitest';
import { SagnexApiError, type SagnexClient } from '@sagnex/sdk';
import { executeTool, toolSchemas, type ToolName } from './tools.js';
import { createServer } from './server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
const e = '11111111-1111-4111-8111-111111111111', t = '22222222-2222-4222-8222-222222222222', other = '33333333-3333-4333-8333-333333333333', dep = '44444444-4444-4444-8444-444444444444';
const task = { id: t, title: 'Task', eventId: e, revision: 3, archivedAt: null };
const graph = { id: e, epoch: e, layoutRevision: 1, title: 'Inbox', revision: 2, kind: 'collection', archivedAt: null, tasks: [task], dependencies: [] };
const key = 'stable-action-id';
function fixture() {
  const methods = ['brief', 'listEvents', 'getEvent', 'getTask', 'search', 'review', 'timeline', 'batchCreateComments', 'transitionTask', 'getWorkspace', 'createTask', 'setFocus', 'removeFocus', 'planEvent', 'updateEvent', 'updateTask', 'archiveTask', 'createDependency', 'retireDependency', 'layoutAction', 'movePreview', 'moveApply', 'setRelation'];
  const mock = Object.fromEntries(methods.map(name => [name, vi.fn().mockResolvedValue({ id: t, revision: 3 })]));
  mock.getEvent!.mockImplementation(async (id: string) => ({ ...graph, id }));
  mock.getTask!.mockResolvedValue({ task, event: graph });
  mock.listEvents!.mockResolvedValue({ events: [graph], cursor: null });
  mock.getWorkspace!.mockResolvedValue({ inboxEventId: e });
  return { mock, client: mock as unknown as SagnexClient };
}
const cases: [ToolName, Record<string, unknown>, string][] = [
  ['sagnex_brief', {}, 'brief'], ['sagnex_query_events', {}, 'listEvents'], ['sagnex_get_task', { taskId: t }, 'getTask'], ['sagnex_search', { q: 'hello' }, 'search'], ['sagnex_review', {}, 'review'],
  ['sagnex_add_comments', { comments: [{ target: { type: 'task', taskId: t }, content: 'checked', kind: 'note' }] }, 'batchCreateComments'],
  ['sagnex_transition_task', { taskId: t, input: { toStatus: 'completed' } }, 'transitionTask'],
  ['sagnex_capture_inbox', { title: 'New idea' }, 'createTask'],
  ['sagnex_set_focus', { target: { type: 'event', eventId: e }, focused: true }, 'setFocus'],
  ['sagnex_plan_event', { input: { title: 'Plan', tasks: [{ key: 'one', title: 'First' }], focus: { type: 'tasks', taskKeys: ['one'] }, relations: [{ kind: 'contributes_to', targetTaskId: t }] } }, 'planEvent'],
  ['sagnex_update_event', { eventId: e, input: { summary: 'Finished', expectedRevision: 2 } }, 'updateEvent'],
  ['sagnex_mutate_task', { mutation: { action: 'archive', taskId: t, input: {} } }, 'archiveTask'],
  ['sagnex_move_tasks_preview', { sourceEventId: e, targetEventId: other, taskIds: [t] }, 'movePreview'],
  ['sagnex_move_tasks_apply', { sourceEventId: e, targetEventId: other, taskIds: [t], planHash: 'hash', expectedSourceRevision: 2, expectedTargetRevision: 3 }, 'moveApply'],
  ['sagnex_set_relation', { sourceEventId: e, relation: { kind: 'contributes_to', targetTaskId: t } }, 'setRelation']
];
describe('all fifteen tools', () => {
  const persistentWrites = cases.slice(5).filter(([name]) => name !== 'sagnex_move_tasks_preview');
  it.each(persistentWrites)('%s rejects missing, empty and whitespace keys before IO', async (name, args) => {
    for (const supplied of [{}, { idempotencyKey: '' }, { idempotencyKey: ' \t\n ' }]) {
      const { client, mock } = fixture();
      expect(await executeTool(client, name, { ...args, ...supplied })).toMatchObject({ isError: true, structuredContent: { error: { code: 'VALIDATION_ERROR' } } });
      expect(Object.values(mock).every(m => m.mock.calls.length === 0)).toBe(true);
    }
  });
  it.each(persistentWrites)('%s forwards the trimmed caller key without generating one', async (name, args, method) => {
    const { client, mock } = fixture();
    expect(await executeTool(client, name, { ...args, idempotencyKey: `  ${key}  ` })).not.toHaveProperty('isError');
    expect(mock[method]!.mock.calls[0]!.at(-1)).toMatchObject({ idempotencyKey: key });
  });
  it('requires a key for explicitly applied plans and exempts only true dry-run plans', async () => {
    const { client, mock } = fixture();
    expect(await executeTool(client, 'sagnex_plan_event', { input: { title: 'Apply', dryRun: false } })).toMatchObject({ isError: true });
    expect(mock.planEvent).not.toHaveBeenCalled();
    expect(await executeTool(client, 'sagnex_plan_event', { input: { title: 'Preview', dryRun: true } })).not.toHaveProperty('isError');
    expect(mock.planEvent!.mock.calls[0]![0].dryRun).toBe(true);
    expect(mock.planEvent!.mock.calls[0]![1].idempotencyKey).toBeUndefined();
    for (const idempotencyKey of ['', ' \t ']) expect(await executeTool(client, 'sagnex_plan_event', { input: { title: 'Preview', dryRun: true }, idempotencyKey })).toMatchObject({ isError: true });
    expect(mock.planEvent).toHaveBeenCalledOnce();
  });
  it('allows move preview without a key but rejects supplied blank keys', async () => {
    const { client, mock } = fixture(); const args = cases.find(([name]) => name === 'sagnex_move_tasks_preview')![1];
    expect(await executeTool(client, 'sagnex_move_tasks_preview', args)).not.toHaveProperty('isError');
    expect(mock.movePreview!.mock.calls[0]![1].idempotencyKey).toBeUndefined();
    for (const idempotencyKey of ['', ' \t ']) expect(await executeTool(client, 'sagnex_move_tasks_preview', { ...args, idempotencyKey })).toMatchObject({ isError: true });
    expect(mock.movePreview).toHaveBeenCalledOnce();
  });
  it.each(cases)('%s validates, executes and passes write keys', async (name, args, method) => {
    const { client, mock } = fixture(); const write = cases.findIndex(c => c[0] === name) >= 5;
    const result = await executeTool(client, name, { ...args, ...(write ? { idempotencyKey: key } : {}) });
    expect('isError' in result ? result.isError : false).toBe(false);
    expect(mock[method]).toHaveBeenCalled();
    if (write) { expect(mock[method]!.mock.calls[0]!.at(-1)).toMatchObject({ idempotencyKey: key }); expect(result.structuredContent).toMatchObject({ operationKey: key }); }
  });
  it.each(cases)('%s rejects unknown parameters before IO', async (name, args) => {
    const { client, mock } = fixture(); const result = await executeTool(client, name, { ...args, ...(cases.findIndex(c => c[0] === name) >= 5 ? { idempotencyKey: key } : {}), forceEverything: true });
    expect(result).toMatchObject({ isError: true, structuredContent: { error: { code: 'VALIDATION_ERROR' } } });
    expect(Object.values(mock).every(m => m.mock.calls.length === 0)).toBe(true);
  });
  it.each([[401, 'UNAUTHORIZED'], [403, 'READ_ONLY_TOKEN'], [403, 'DESTRUCTIVE_BLOCKED'], [409, 'SOFT_DEPENDENCY_CONFIRMATION'], [409, 'REVISION_CONFLICT'], [409, 'BOUNDARY_DEPENDENCIES_REQUIRE_CONFIRMATION'], [409, 'PLAN_HASH_MISMATCH'], [409, 'IDEMPOTENCY_CONFLICT']] as const)('classifies %s %s and never retries', async (status, code) => {
    const { client, mock } = fixture(); mock.transitionTask!.mockRejectedValue(new SagnexApiError(status, code, 'blocked', { revision: 7 }));
    const result = await executeTool(client, 'sagnex_transition_task', { taskId: t, input: { toStatus: 'completed' }, idempotencyKey: key });
    expect(result).toMatchObject({ isError: true, structuredContent: { error: { status, code, details: { revision: 7 } } } });
    expect(mock.transitionTask).toHaveBeenCalledOnce(); expect(mock.transitionTask!.mock.calls[0]![1].confirmSoftDependencies).toBe(false);
  });
  it('passes explicit soft-dependency confirmation and completion suggestions', async () => {
    const { client, mock } = fixture(); mock.transitionTask!.mockResolvedValue({ task, focusRemoved: true, suggestedNextTasks: [{ id: other }] });
    const result = await executeTool(client, 'sagnex_transition_task', { taskId: t, input: { toStatus: 'completed', confirmSoftDependencies: true, expectedRevision: 3 }, idempotencyKey: key });
    expect(mock.transitionTask!.mock.calls[0]![1]).toMatchObject({ confirmSoftDependencies: true, expectedRevision: 3 });
    expect(result.structuredContent).toMatchObject({ id: t, revision: 3, focusRemoved: true, suggestedNextTasks: [{ id: other }] });
  });
  it('appends event and task comments without changing status', async () => {
    const { client, mock } = fixture(); await executeTool(client, 'sagnex_add_comments', { comments: [{ target: { type: 'event', eventId: e }, content: 'Decision', kind: 'decision' }, { target: { type: 'task', taskId: t }, content: 'Milestone', kind: 'milestone' }], idempotencyKey: key });
    expect(mock.batchCreateComments!.mock.calls[0]![0]).toEqual({ comments: [{ eventId: e, content: 'Decision', kind: 'decision' }, { taskId: t, content: 'Milestone', kind: 'milestone' }] }); expect(mock.transitionTask).not.toHaveBeenCalled();
  });
  it('requires explicit all-scope focus removal', async () => {
    const { client, mock } = fixture(); await executeTool(client, 'sagnex_set_focus', { target: { type: 'event', eventId: e }, focused: false, scope: 'all', idempotencyKey: key });
    expect(mock.removeFocus!.mock.calls[0]![0]).toEqual({ eventId: e, scope: 'all' });
    expect((await executeTool(client, 'sagnex_set_focus', { target: { type: 'task', taskId: t }, scope: 'all', idempotencyKey: key }))).toMatchObject({ isError: true });
  });
  it('rejects missing or non-collection Inbox instead of creating one', async () => {
    const { client, mock } = fixture(); mock.getWorkspace!.mockResolvedValue({ inboxEventId: null });
    expect(await executeTool(client, 'sagnex_capture_inbox', { title: 'Capture', idempotencyKey: key })).toMatchObject({ isError: true }); expect(mock.createTask).not.toHaveBeenCalled();
    mock.getEvent!.mockResolvedValue({ ...graph, kind: 'project' }); expect(await executeTool(client, 'sagnex_capture_inbox', { title: 'Capture', eventId: e, idempotencyKey: key })).toMatchObject({ isError: true });
  });
  it.each([
    [{ action: 'add', eventId: e, input: { title: 'Added' } }, 'createTask'],
    [{ action: 'update', taskId: t, input: { title: 'Updated' } }, 'updateTask'],
    [{ action: 'archive', taskId: t, input: { archived: false } }, 'archiveTask'],
    [{ action: 'add_dep', eventId: e, sourceTaskId: t, targetTaskId: other }, 'createDependency'],
    [{ action: 'retire_dep', dependencyId: dep, input: { retirementReason: 'obsolete' } }, 'retireDependency'],
    [{ action: 'auto_layout', eventId: e }, 'layoutAction']
  ] as const)('supports mutation %j', async (mutation, method) => {
    const { client, mock } = fixture(); mock.getTask!.mockImplementation(async (id: string) => ({ task: { ...task, id }, event: graph }));
    expect(await executeTool(client, 'sagnex_mutate_task', { mutation, idempotencyKey: key })).not.toHaveProperty('isError');
    expect(mock[method]).toHaveBeenCalledOnce(); expect(mock[method]!.mock.calls[0]!.at(-1)).toMatchObject({ idempotencyKey: key });
  });
  it('resolves short IDs and title substrings and refuses ambiguous results', async () => {
    const { client, mock } = fixture(); await executeTool(client, 'sagnex_update_event', { eventId: '11111111', input: { title: 'New' }, idempotencyKey: key }); expect(mock.updateEvent!.mock.calls[0]![0]).toBe(e);
    await executeTool(client, 'sagnex_get_task', { taskId: 'Task' }); expect(mock.getTask).toHaveBeenCalledWith(t);
    mock.listEvents!.mockResolvedValue({ events: [graph, { ...graph, id: other, title: 'Inbox two' }], cursor: null });
    const result = await executeTool(client, 'sagnex_query_events', { eventId: 'Inbox' }); expect(result).toMatchObject({ isError: true, structuredContent: { error: { code: 'AMBIGUOUS', details: { candidates: expect.any(Array) } } } });
  });
  it('reads single graphs and timelines and preserves dry-run plans', async () => {
    const { client, mock } = fixture(); await executeTool(client, 'sagnex_query_events', { eventId: e }); await executeTool(client, 'sagnex_review', { mode: 'timeline', query: { since: '2026-01-01T00:00:00Z' } }); await executeTool(client, 'sagnex_plan_event', { input: { title: 'Dry', dryRun: true } });
    expect(mock.getEvent).toHaveBeenCalledWith(e); expect(mock.timeline).toHaveBeenCalledOnce(); expect(mock.planEvent!.mock.calls[0]![0].dryRun).toBe(true);
  });
  it('rejects destructive mutations, invalid boundaries and follows-to-task', async () => {
    const { client, mock } = fixture();
    for (const action of ['delete', 'delete_task', 'delete_event', 'import_backup', 'webdav_restore']) expect(await executeTool(client, 'sagnex_mutate_task', { mutation: { action, taskId: t }, idempotencyKey: key })).toMatchObject({ isError: true });
    expect(await executeTool(client, 'sagnex_set_relation', { sourceEventId: e, relation: { kind: 'follows', targetTaskId: t }, idempotencyKey: key })).toMatchObject({ isError: true });
    expect(await executeTool(client, 'sagnex_move_tasks_apply', { ...cases[13]![1], retireDependencyIds: [dep], idempotencyKey: key })).toMatchObject({ isError: true }); expect(mock.moveApply).not.toHaveBeenCalled();
  });
  it('registers exactly the frozen public inventory over MCP and calls through transport', async () => {
    const { client } = fixture(); const server = createServer(client); const consumer = new Client({ name: 'test', version: '1' }); const [a, b] = InMemoryTransport.createLinkedPair();
    try { await server.connect(a); await consumer.connect(b); const list = await consumer.listTools(); expect(list.tools.map(t => t.name).sort()).toEqual(Object.keys(toolSchemas).sort()); expect(list.tools).toHaveLength(15); expect(await consumer.callTool({ name: 'sagnex_brief', arguments: {} })).toHaveProperty('structuredContent'); }
    finally { await consumer.close(); await server.close(); }
  });
  it('launches the built stdio entry with the shared Node profile and clean protocol output', async () => {
    const consumer = new Client({ name: 'stdio-smoke', version: '1' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))], env: { SAGNEX_PROFILE: 'local', SAGNEX_URL: 'http://127.0.0.1:4784', SAGNEX_CONFIG: fileURLToPath(new URL('../nonexistent-test-config.json', import.meta.url)) }, stderr: 'pipe' });
    try { await consumer.connect(transport); expect((await consumer.listTools()).tools).toHaveLength(15); }
    finally { await consumer.close(); }
  });
});

it('S04 strictly validates date writes, preserves keys, reads upcomingDue', async () => {
  const { client, mock } = fixture();
  const dueDate = '2027-01-19';
  const mutate = (input: object) => executeTool(client, 'sagnex_mutate_task', {
    mutation: { action: 'update', taskId: t, input }, idempotencyKey: key,
  });
  for (const input of [{ dueDate: '2027-02-29' }, { dueDate, extra: true }, { nodeKind: 'head', dueDate }])
    expect(await mutate(input)).toMatchObject({ isError: true });
  expect(mock.updateTask).not.toHaveBeenCalled();
  await mutate({ dueDate: null });
  expect(mock.updateTask).toHaveBeenCalledWith(t, { dueDate: null }, expect.objectContaining({ idempotencyKey: key }));
  const mutation = { action: 'add', eventId: e, input: { title: 'test', dueDate } };
  expect(await executeTool(client, 'sagnex_mutate_task', { mutation })).toMatchObject({ isError: true });
  await executeTool(client, 'sagnex_mutate_task', { mutation, idempotencyKey: key });
  expect(mock.createTask).toHaveBeenCalledWith(e, expect.objectContaining({ dueDate }), expect.objectContaining({ idempotencyKey: key }));
  const plan = { input: { title: 'test', tasks: [{ key: 't', title: 'first', dueDate }] }, idempotencyKey: key };
  expect(toolSchemas.sagnex_plan_event.safeParse({
    ...plan, input: { ...plan.input, tasks: [{ ...plan.input.tasks[0], extra: true }] },
  }).success).toBe(false);
  expect(toolSchemas.sagnex_plan_event.parse(plan).input.tasks[0]?.dueDate).toBe(dueDate);
  const workspace = { upcomingDue: { asOfDate: dueDate, total: 0, overdueTotal: 0, items: [] } };
  mock.brief!.mockResolvedValue({ workspace });
  expect(await executeTool(client, 'sagnex_brief', {})).toMatchObject({ structuredContent: { workspace } });
});
