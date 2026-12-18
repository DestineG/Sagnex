import { layoutEvent, reflowInput } from './layout.js';
import { describe, it, expect, vi } from 'vitest';
import { SagnexClient } from './client.js';
import { FetchTransport, SagnexApiError, type Transport } from './transport.js';
const key = { idempotencyKey: 'action-1' };
const input = { title: 'Test' };
describe('frozen routes', () => {
  const reads: [string, (c: SagnexClient) => Promise<unknown>][] = [
    ['/api/health', c => c.health()], ['/api/auth/status', c => c.authStatus()], ['/api/events', c => c.listEvents()], ['/api/events/e', c => c.getEvent('e')], ['/api/events/e/export', c => c.exportEvent('e')],
    ['/api/tasks/t', c => c.getTask('t')], ['/api/tasks/t/history', c => c.getTaskHistory('t')], ['/api/events/e/comments', c => c.listEventComments('e')], ['/api/tasks/t/comments', c => c.listTaskComments('t')],
    ['/api/focus', c => c.getWorkspace()], ['/api/brief', c => c.brief()], ['/api/review', c => c.review()], ['/api/timeline', c => c.timeline()], ['/api/search', c => c.search({ q: 'term' })], ['/api/labels', c => c.listLabels()],
    ['/api/data/info', c => c.dataInfo()], ['/api/backups/auto-status', c => c.autoBackupStatus()], ['/api/backups/export', c => c.exportBackup()],
    ['/api/webdav/config', c => c.getWebDavConfig()], ['/api/webdav/backups', c => c.listWebDavBackups()], ['/api/webdav/backups/snapshot.json', c => c.getWebDavBackup('snapshot.json')]
  ];
  it.each(reads)('GET %s', async (path, call) => { const request = vi.fn().mockResolvedValue({}); await call(new SagnexClient({ request } as unknown as Transport)); expect(request).toHaveBeenCalledOnce(); expect(request.mock.calls[0]![0]).toBe(path); expect(request.mock.calls[0]![1].method).toBeUndefined(); });
  const move = { sourceEventId: 's', targetEventId: 'e', taskIds: ['t'] };
  const writes: [string, string, (c: SagnexClient) => Promise<unknown>][] = [
    ['POST', '/api/events', c => c.createEvent(input, key)], ['PATCH', '/api/events/e', c => c.updateEvent('e', { summary: 'done', expectedRevision: 2 }, key)],
    ['POST', '/api/events/e/archive', c => c.archiveEvent('e', {}, key)], ['POST', '/api/events/e/restore', c => c.restoreEvent('e', {}, key)], ['POST', '/api/events/e/copy', c => c.copyEvent('e', { ...input, mode: 'deep' }, key)],
    ['POST','/api/events/e/layout/actions',c=>c.layoutAction('e',{intent:'reflow',expectedLayoutRevision:1,epoch:'epoch'},key)],
    ['POST', '/api/events/plan', c => c.planEvent(input, key)], ['PATCH', '/api/events/e/layout', c => c.updateLayout('e', { positions: [] }, key)],
    ['POST', '/api/events/e/tasks', c => c.createTask('e', input, key)], ['POST', '/api/tasks/t/successors', c => c.createSuccessor('t', input, key)], ['PATCH', '/api/tasks/t', c => c.updateTask('t', input, key)],
    ['POST', '/api/tasks/t/archive', c => c.archiveTask('t', { archived: false }, key)], ['POST', '/api/tasks/t/transition', c => c.transitionTask('t', { toStatus: 'completed' }, key)],
    ['POST', '/api/tasks/move/preview', c => c.movePreview(move, key)], ['POST', '/api/tasks/move/apply', c => c.moveApply({ ...move, planHash: 'hash', expectedSourceRevision: 1, expectedTargetRevision: 2 }, key)],
    ['POST', '/api/events/e/dependencies', c => c.createDependency('e', { sourceTaskId: 't', targetTaskId: 'u' }, key)], ['POST', '/api/dependencies/d/retire', c => c.retireDependency('d', { retirementReason: 'reason' }, key)],
    ['POST', '/api/comments', c => c.createComment({ taskId: 't', content: 'note' }, key)], ['POST', '/api/comments/batch', c => c.batchCreateComments({ comments: [{ eventId: 'e', content: 'decision' }] }, key)],
    ['PUT', '/api/focus', c => c.setFocus({ target: { type: 'task', taskId: 't' } }, key)], ['POST', '/api/focus/remove', c => c.removeFocus({ eventId: 'e', scope: 'all' }, key)],
    ['POST', '/api/relations', c => c.setRelation({ sourceEventId: 's', targetEventId: 'e', kind: 'follows' }, key)], ['DELETE', '/api/relations/r', c => c.removeRelation('r', key)],
    ['POST', '/api/labels', c => c.createLabel({ name: 'label', color: '#123456' }, key)], ['PATCH', '/api/labels/l', c => c.updateLabel('l', { name: 'new' }, key)], ['DELETE', '/api/labels/l', c => c.deleteLabel('l', key)],
    ['POST', '/api/backups/auto-run', c => c.runAutoBackup(key)], ['POST', '/api/auth/request-code', c => c.requestAuthCode('x@example.com', key)], ['POST', '/api/auth/verify', c => c.verifyAuth('x@example.com', '123456', key)], ['POST', '/api/auth/logout', c => c.logout(key)],
    ['DELETE', '/api/events/e', c => c.deleteEvent('e', key)], ['DELETE', '/api/tasks/t', c => c.deleteTask('t', key)], ['DELETE', '/api/comments/c', c => c.deleteComment('c', key)], ['DELETE', '/api/task-comments/c', c => c.deleteLegacyTaskComment('c', key)], ['DELETE', '/api/dependencies/d', c => c.deleteDependency('d', {}, key)],
    ['PUT', '/api/webdav/config', c => c.setWebDavConfig({ endpoint: 'https://dav.test', username: 'user', remotePath: 'Sagnex' }, key)], ['POST', '/api/webdav/test', c => c.testWebDav(key)],
    ['POST', '/api/webdav/backups/latest', c => c.pushLatestWebDavBackup(key)], ['POST', '/api/webdav/backups/named', c => c.createNamedWebDavBackup('snapshot', key)], ['POST', '/api/webdav/backups/snapshot.json/restore', c => c.restoreWebDavBackup('snapshot.json', key)], ['DELETE', '/api/webdav/backups/snapshot.json', c => c.deleteWebDavBackup('snapshot.json', key)],
    ['POST', '/api/backups/import', c => c.importBackup({ schemaVersion: 4, exportedAt: '2026-12-17T00:00:00Z', events: [], tasks: [], labels: [], eventLabels: [], taskLayouts: [], dependencies: [], taskStateChanges: [], comments: [], focusItems: [], eventRelations: [], taskMoves: [], operationReceipts: [] }, key)]
  ];
  it.each(writes)('%s %s sends idempotency header once', async (method, path, call) => { const request = vi.fn().mockResolvedValue({}); await call(new SagnexClient({ request } as unknown as Transport)); expect(request).toHaveBeenCalledOnce(); expect(request).toHaveBeenCalledWith(path, expect.objectContaining({ method, headers: { 'Idempotency-Key': 'action-1' } })); });
  it('preserves revisions and escapes path segments', async () => { const request = vi.fn(); const c = new SagnexClient({ request } as unknown as Transport); await c.updateEvent('a/b', { expectedRevision: 7 }, key); expect(request).toHaveBeenCalledWith('/api/events/a%2Fb', expect.objectContaining({ body: { expectedRevision: 7 } })); });
});
describe('fetch transport', () => {
  it.each([[401, 'UNAUTHORIZED'], [403, 'READ_ONLY_TOKEN'], [403, 'DESTRUCTIVE_BLOCKED'], [409, 'SOFT_DEPENDENCY_CONFIRMATION'], [409, 'REVISION_CONFLICT'], [409, 'BOUNDARY_DEPENDENCIES_REQUIRE_CONFIRMATION'], [409, 'IDEMPOTENCY_CONFLICT'], [409, 'PLAN_HASH_MISMATCH']] as const)('preserves %s %s without retry', async (status, code) => {
    const details = { taskIds: ['t'], expected: 4 };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code, message: 'Conflict', details } }), { status }));
    const c = new SagnexClient(new FetchTransport('https://example.test', { fetch }));
    await expect(c.transitionTask('t', { toStatus: 'completed' }, key)).rejects.toMatchObject({ status, code, details, message: 'Conflict' });
    expect(fetch).toHaveBeenCalledOnce(); expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ toStatus: 'completed' });
  });
  it('encodes query booleans, numbers, Unicode and Bearer/header values', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"events":[],"cursor":null}'));
    const c = new SagnexClient(new FetchTransport('https://example.test/', { token: 'token', fetch }));
    await c.listEvents({ focused: false, limit: 20, search: 'a & b' });
    expect(fetch.mock.calls[0]![0]).toBe('https://example.test/api/events?focused=false&limit=20&search=a+%26+b');
    expect(fetch.mock.calls[0]![1].headers.Authorization).toBe('Bearer token');
  });
  it('handles 204 and non-JSON errors', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response('gateway down', { status: 502 }));
    const t = new FetchTransport('', { fetch }); expect(await t.request('/empty')).toBeUndefined();
    await expect(t.request('/bad')).rejects.toBeInstanceOf(SagnexApiError);
  });
});

it('separates local previews from protected reflow actions', () => {
  const graph = { tasks: [], dependencies: [], epoch: crypto.randomUUID(), layoutRevision: 3 };
  expect(layoutEvent(graph)).toEqual({ positions: [] });
  expect(reflowInput(graph)).toEqual({ intent: 'reflow', force: false, epoch: graph.epoch, expectedLayoutRevision: 3 });
  expect(() => reflowInput({})).toThrow();
});
