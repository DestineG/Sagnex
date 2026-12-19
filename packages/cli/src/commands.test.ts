import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SagnexApiError, type SagnexClient } from '@sagnex/sdk';
import { executeCommand } from './commands.js';
import { parseArgv } from './args.js';
const e = '11111111-1111-4111-8111-111111111111', t = '22222222-2222-4222-8222-222222222222', other = '33333333-3333-4333-8333-333333333333', dep = '44444444-4444-4444-8444-444444444444';
const task = { id: t, title: 'Task', eventId: e, revision: 3, archivedAt: null };
const graph = { id: e, title: 'Event', revision: 2, kind: 'project', archivedAt: null, tasks: [task], dependencies: [] };
function fixture() {
  const methods = ['listTaskComments', 'brief', 'listEvents', 'getEvent', 'getTask', 'search', 'review', 'timeline', 'createComment', 'transitionTask', 'getWorkspace', 'createTask', 'setFocus', 'removeFocus', 'planEvent', 'updateEvent', 'updateTask', 'archiveTask', 'createDependency', 'retireDependency', 'layoutAction', 'movePreview', 'moveApply', 'setRelation', 'removeRelation', 'listLabels', 'exportBackup', 'health', 'authStatus', 'probeDestructiveGuard'];
  const mock = Object.fromEntries(methods.map(name => [name, vi.fn().mockResolvedValue({ id: t, revision: 3 })]));
  mock.getEvent!.mockImplementation(async (id: string) => ({ ...graph, id }));
  mock.getTask!.mockResolvedValue({ task, event: graph });
  mock.listEvents!.mockResolvedValue({ events: [graph], cursor: null });
  mock.brief!.mockImplementation(async ({ mode }: { mode: string }) => ({ mode, events: [graph], readyTasks: [task], workspace: { inboxPendingCount: 2, readyToArchiveProjectCount: 1 }, cursor: null }));
  mock.transitionTask!.mockResolvedValue({ task: { ...task, status: 'completed' }, focusRemoved: true, suggestedNextTasks: [{ ...task, id: other, title: 'Next task' }] });
  mock.movePreview!.mockResolvedValue({ sourceEventId: e, targetEventId: other, tasks: [task], retainedDependencies: [], boundaryDependencies: [], sourceRevision: 2, targetRevision: 4, planHash: 'reviewed-hash' });
  return { mock, client: mock as unknown as SagnexClient, run: (args: string[]) => executeCommand(mock as unknown as SagnexClient, parseArgv(args)) };
}
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
describe('v10 thin CLI', () => {
  it('defaults brief to Focus and supports all/cache with five to twelve L1 lines', async () => {
    const { run, mock } = fixture(); await run(['brief']); expect(mock.brief).toHaveBeenLastCalledWith({ mode: 'focus' }); await run(['brief', '--all']); expect(mock.brief).toHaveBeenLastCalledWith({ mode: 'all' });
    const cache = await run(['brief', '--cache']); expect(cache.text.split('\n').length).toBeGreaterThanOrEqual(5); expect(cache.text.split('\n').length).toBeLessThanOrEqual(12); expect(cache.text).toContain(`taskId:${t}`);
    mock.brief!.mockResolvedValue({ mode: 'focus', events: [], readyTasks: [], workspace: {}, cursor: null }); expect((await run(['brief', '--cache'])).text.split('\n')).toHaveLength(5);
  });
  it('lists Focus and distinguishes exact removal from explicit all-scope', async () => {
    const { run, mock } = fixture(); await run(['focus', 'list']); expect(mock.getWorkspace).toHaveBeenCalledOnce();
    await run(['focus', 'add', e, '--task', t, '--idempotency-key', 'focus-1']); expect(mock.setFocus).toHaveBeenCalledWith({ target: { type: 'task', taskId: t }, focused: true }, { idempotencyKey: 'focus-1' });
    await run(['focus', 'rm', e]); expect(mock.removeFocus!.mock.calls[0]![0]).toEqual({ target: { type: 'event', eventId: e } });
    await run(['focus', 'rm', e, '--all']); expect(mock.removeFocus!.mock.calls[1]![0]).toEqual({ eventId: e, scope: 'all' });
    await expect(run(['focus', 'rm', e, '--all', '--task', t])).rejects.toThrow('--all'); expect(mock.transitionTask).not.toHaveBeenCalled();
  });
  it('done makes exactly one completed transition and reports Focus and successors', async () => {
    const { run, mock } = fixture(); const out = await run(['done', t, '--idempotency-key', 'done-1', '--expected-revision', '3']);
    expect(mock.transitionTask).toHaveBeenCalledOnce(); expect(mock.transitionTask!.mock.calls[0]).toEqual([t, { toStatus: 'completed', confirmSoftDependencies: false, comment: '', expectedRevision: 3 }, { idempotencyKey: 'done-1' }]); expect(out.text).toContain('Removed from task Focus'); expect(out.text).toContain('Next task'); expect(mock.setFocus).not.toHaveBeenCalled();
  });
  it('never automatically forces a conflict', async () => {
    const { run, mock } = fixture(); mock.transitionTask!.mockRejectedValue(new SagnexApiError(409, 'SOFT_DEPENDENCY_CONFIRMATION', 'confirm'));
    await expect(run(['done', t])).rejects.toMatchObject({ code: 'SOFT_DEPENDENCY_CONFIRMATION' }); expect(mock.transitionTask).toHaveBeenCalledOnce();
    await expect(run(['done', t, '--force'])).rejects.toThrow('confirm'); expect(mock.transitionTask!.mock.calls[1]![1].confirmSoftDependencies).toBe(true);
  });
  it('previews moves by default, then applies reviewed hash and revisions', async () => {
    const { run, mock } = fixture(); const preview = await run(['task', 'move', t, '--to', other]); expect(preview.text).toContain('Retained edges'); expect(mock.moveApply).not.toHaveBeenCalled();
    await run(['task', 'move', t, '--to', other, '--apply', '--idempotency-key', 'move-1']); expect(mock.moveApply).toHaveBeenCalledWith({ sourceEventId: e, targetEventId: other, taskIds: [t], planHash: 'reviewed-hash', expectedSourceRevision: 2, expectedTargetRevision: 4, retireDependencyIds: [] }, { idempotencyKey: 'move-1' });
  });
  it('requires explicit retirement reason and preserves exact boundary IDs', async () => {
    const { run, mock } = fixture(); mock.movePreview!.mockResolvedValue({ sourceRevision: 2, targetRevision: 4, planHash: 'hash', retainedDependencies: [], boundaryDependencies: [{ dependency: { id: dep }, sourceTask: task, targetTask: { ...task, title: 'Outside' } }] });
    await expect(run(['task', 'move', t, '--to', other, '--apply'])).rejects.toMatchObject({ code: 'BOUNDARY_DEPENDENCIES_REQUIRE_CONFIRMATION' }); expect(mock.moveApply).not.toHaveBeenCalled();
    await run(['task', 'move', t, '--to', other, '--apply', '--retire-reason', 'split scope']); expect(mock.moveApply!.mock.calls[0]![0]).toMatchObject({ retireDependencyIds: [dep], retirementReason: 'split scope' });
  });
  it('rejects mixed source tasks before preview', async () => {
    const { run, mock } = fixture(); mock.getTask!.mockImplementation(async (id: string) => ({ task: { ...task, id, eventId: id === t ? e : other }, event: graph }));
    await expect(run(['task', 'move', `${t},${other}`, '--to', e])).rejects.toThrow('one source'); expect(mock.movePreview).not.toHaveBeenCalled();
  });
  it('soft archives and restores tasks', async () => { const { run, mock } = fixture(); await run(['task', 'archive', t]); await run(['task', 'archive', t, '--restore']); expect(mock.archiveTask!.mock.calls.map(c => c[1].archived)).toEqual([true, false]); await expect(run(['task', 'delete', t])).rejects.toThrow(); });
  it('posts a plan atomically with kind, summary, relations, focus and dry-run', async () => {
    const { run, mock } = fixture(); const dir = mkdtempSync(join(tmpdir(), 'sagnex-plan-')); dirs.push(dir); const file = join(dir, 'plan.json');
    writeFileSync(file, JSON.stringify({ title: 'Plan', kind: 'domain', summary: 'Why', tasks: [{ key: 'one', title: 'One' }], focus: { type: 'tasks', taskKeys: ['one'] }, relations: [{ kind: 'follows', targetEventId: e }] }));
    await run(['plan', '--file', file, '--dry-run', '--idempotency-key', 'plan-1']); expect(mock.planEvent).toHaveBeenCalledOnce(); expect(mock.planEvent!.mock.calls[0]![0]).toMatchObject({ dryRun: true, kind: 'domain', summary: 'Why', focus: { type: 'tasks', taskKeys: ['one'] }, relations: [{ kind: 'follows', targetEventId: e }] }); expect(mock.createTask).not.toHaveBeenCalled(); expect(mock.createDependency).not.toHaveBeenCalled();
  });
  it('uses read-model endpoints for digest, timeline and search, never backup export', async () => {
    const { run, mock } = fixture(); await run(['digest', '--since', '7d']); await run(['timeline', '--since', '30d']); await run(['search', 'some', 'text']);
    expect(mock.review).toHaveBeenCalledOnce(); expect(mock.timeline).toHaveBeenCalledOnce(); expect(mock.search).toHaveBeenCalledWith({ q: 'some text' }); expect(mock.exportBackup).not.toHaveBeenCalled(); expect(mock.listEvents).not.toHaveBeenCalled();
  });
  it.each(['note', 'decision', 'milestone'])('writes %s comments on either target type', async kind => {
    const { run, mock } = fixture(); await run(['comment', t, 'Text', '--kind', kind]); await run(['comment', e, 'Event text', '--event', '--kind', kind]);
    expect(mock.createComment!.mock.calls.map(c => c[0])).toEqual([{ taskId: t, content: 'Text', kind }, { eventId: e, content: 'Event text', kind }]); expect(mock.transitionTask).not.toHaveBeenCalled();
  });
  it('adds and removes relations with task-target validation', async () => {
    const { run, mock } = fixture(); await run(['relation', 'add', e, 'follows', other]); await run(['relation', 'add', e, 'contributes_to', t, '--task']);
    expect(mock.setRelation!.mock.calls[0]![0]).toEqual({ sourceEventId: e, kind: 'follows', targetEventId: other }); expect(mock.setRelation!.mock.calls[1]![0]).toEqual({ sourceEventId: e, kind: 'contributes_to', targetTaskId: t });
    await expect(run(['relation', 'add', e, 'follows', t, '--task'])).rejects.toThrow(); await run(['relation', 'rm', dep]); expect(mock.removeRelation).toHaveBeenCalledWith(dep, { idempotencyKey: undefined });
  });
  it('updates event metadata and sends typed list filters', async () => {
    const { run, mock } = fixture(); mock.listLabels!.mockResolvedValue([{ id: dep, name: 'Label' }]);
    await run(['event', 'edit', e, '--kind', 'practice', '--summary', 'Progress', '--labels', 'Label']); expect(mock.updateEvent!.mock.calls[0]![1]).toMatchObject({ kind: 'practice', summary: 'Progress', labelIds: [dep] });
    await run(['list', '--kind', 'domain', '--focused', '--archived', '--priority', 'high', '--label', 'Label', '--search', 'find']); expect(mock.listEvents!.mock.calls[0]![0]).toMatchObject({ kind: 'domain', focused: true, archived: true, priority: 'high', labelId: dep, search: 'find' });
  });
  it('doctor requires v10 health, authenticated status and coded hard guards on both entities', async () => {
    const { run, mock } = fixture(); mock.health!.mockResolvedValue({ status: 'ok', service: 'sagnex', version: 10 }); mock.authStatus!.mockResolvedValue({ authRequired: true, authenticated: true }); mock.probeDestructiveGuard!.mockResolvedValue({ statusCode: 403, json: { error: { code: 'DESTRUCTIVE_BLOCKED' } } });
    expect((await run(['doctor'])).exitCode).toBe(0); expect(mock.probeDestructiveGuard!.mock.calls.map(c => c[0])).toEqual(['tasks', 'events']);
    mock.probeDestructiveGuard!.mockResolvedValue({ statusCode: 403, json: { error: { code: 'READ_ONLY_TOKEN' } } }); expect((await run(['doctor'])).exitCode).toBe(1);
    mock.health!.mockResolvedValue({ name: 'sagnex', ok: true }); expect((await run(['doctor'])).exitCode).toBe(1);
  });
  it('parser rejects missing values and unknown options', () => { expect(() => parseArgv(['event', 'edit', e, '--title'])).toThrow('Missing value'); expect(() => parseArgv(['brief', '--bogus'])).toThrow('Unknown option'); expect(parseArgv(['list', '--focused=false']).flags.focused).toBe(false); });
});

it('honors manual layouts and omits default coordinates',async()=>{
 const {mock,run}=fixture();
 mock.getEvent!.mockResolvedValue({...graph,layoutMode:'manual',layoutRevision:8,epoch:other});
 mock.layoutAction!.mockResolvedValueOnce({skipped:true}).mockResolvedValue({skipped:false});
 expect((await run(['layout',e])).text).toContain('--force');
 await run(['layout',e,'--force']);
 expect(mock.layoutAction!.mock.calls[1]![1]).toMatchObject({intent:'reflow',expectedLayoutRevision:8,epoch:other,force:true});
 await run(['task','add',e,'Task']);
 expect(mock.createTask!.mock.calls[0]![1].positionX).toBeUndefined();
 await expect(run(['task','add',e,'Task','--x','1'])).rejects.toThrow();
});

it('never combines stale file revisions with a newly fetched epoch', async () => {
  const { mock, run } = fixture();
  mock.getEvent!.mockResolvedValue({ ...graph, layoutRevision: 1, epoch: other });
  const dir = mkdtempSync(join(tmpdir(), 'sagnex-layout-'));
  dirs.push(dir);
  const file = join(dir, 'positions.json');
  const input = { positions: [{ taskId: t, x: 1, y: 2 }], expectedLayoutRevision: 1 };
  writeFileSync(file, JSON.stringify(input));
  await expect(run(['layout', e, '--file', file])).rejects.toThrow('expectedEpoch');
  expect(mock.layoutAction).not.toHaveBeenCalled();
  writeFileSync(file, JSON.stringify({ ...input, expectedEpoch: dep }));
  await run(['layout', e, '--file', file]);
  expect(mock.layoutAction!.mock.calls[0]![1]).toMatchObject({ intent: 'drag', epoch: dep, expectedLayoutRevision: 1 });
});

it('rejects --clear-due=false together with --due before writing', async () => {
  const { run, mock } = fixture();
  await expect(run(['task', 'edit', t, '--clear-due=false', '--due', '2027-01-19']))
    .rejects.toMatchObject({ code: 'INVALID_ARGS' });
  expect(mock.updateTask).not.toHaveBeenCalled();
});

it('S04 date arguments, fixed comments read and deduplicated brief cache', async () => {
  const { mock, run } = fixture();
  const dueDate = '2027-01-19';
  await run(['task','add',e,'new','--due',dueDate]);
  expect(mock.createTask).toHaveBeenCalledWith(e, expect.objectContaining({ dueDate }), expect.anything());
  await run(['task','edit',t,'--clear-due','--expected-revision','3','--idempotency-key','clear']);
  expect(mock.updateTask).toHaveBeenCalledWith(t, expect.objectContaining({ dueDate: null, expectedRevision: 3 }), { idempotencyKey: 'clear' });
  for (const args of [['task','edit',t,'--clear-due','--due',dueDate], ['task','add',e,'new','--clear-due'],
    ['task','comments',t,'--due',dueDate], ['task','comments','query'], ['task','edit',t,'--due','2027-02-29']])
    await expect(run(args)).rejects.toThrow();
  const comments = [{ taskId: t, content: 'new' }, { taskId: t, content: 'old' }];
  mock.listTaskComments!.mockResolvedValue(comments);
  expect(JSON.parse((await run(['task','comments',t])).text)).toEqual(comments);
  expect(mock.listTaskComments).toHaveBeenCalledExactlyOnceWith(t);
  const upcomingDue = { asOfDate: dueDate, total: 1, overdueTotal: 0,
    items: [{ taskId: t, eventId: e, title: task.title, eventTitle: graph.title, dueDate, status: 'paused', blockerCount: 2 }] };
  mock.getWorkspace!.mockResolvedValue({ upcomingDue });
  mock.brief!.mockResolvedValue({ events: [], readyTasks: [task], workspace: { upcomingDue } });
  expect(JSON.parse((await run(['focus','list'])).text).upcomingDue).toEqual(upcomingDue);
  expect(JSON.parse((await run(['brief'])).text).workspace.upcomingDue).toEqual(upcomingDue);
  const cache = (await run(['brief','--cache'])).text;
  expect(cache.split(t)).toHaveLength(2);
  expect(cache).toContain(dueDate + ' Task paused blocked ×2');
});
