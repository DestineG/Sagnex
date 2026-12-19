import { readFileSync, writeFileSync } from 'node:fs';
import * as C from '@sagnex/contracts';
import { computeTopologicalLayers } from '@sagnex/core';
import { reflowInput, resolveEvent, resolveTask, resolveEntity, type SagnexClient, type WriteOptions } from '@sagnex/sdk';
import { CliError } from '@sagnex/sdk/node';
import { stringFlag, type ParsedArgs } from './args.js';
export interface CommandOutput { data: unknown; text: string; exitCode?: number }
const output = (data: unknown, text?: string): CommandOutput => ({ data, text: text ?? JSON.stringify(data, null, 2) });
const required = (value: string | undefined, usage: string) => { if (!value?.trim()) throw new CliError(usage, 2, 'INVALID_ARGS'); return value; };
function since(value: string): string {
  if (/^\d+d$/.test(value)) return new Date(Date.now() - Number(value.slice(0, -1)) * 86400000).toISOString();
  if (!Number.isFinite(Date.parse(value))) throw new CliError('Invalid --since; use 7d or ISO date', 2, 'INVALID_ARGS');
  return new Date(value).toISOString();
}
export async function cmdBrief(client: SagnexClient, options: { all?: boolean; cache?: boolean } = {}): Promise<CommandOutput> {
  const data = await client.brief({ mode: options.all ? 'all' : 'focus' });
  if (!options.cache) return output(data);
  const dates = new Map(data.workspace.upcomingDue?.items.map(t => [t.taskId, t]));
  const lines = [`Sagnex ${data.mode} · ${data.events.length} events`, ...data.readyTasks.filter(t => !dates.has(t.id)).slice(0, Math.max(0, 8 - dates.size)).map(t => `[ ] ${t.title.replace(/[\r\n]+/g, ' ')} {eventId:${t.eventId}, taskId:${t.id}}`), `Inbox pending: ${data.workspace.inboxPendingCount}`, `Ready to archive: ${data.workspace.readyToArchiveProjectCount}`, `More: ${data.cursor ? 'use brief pagination via SDK' : 'none'}`];
  if (!dates.size && lines.length < 5) lines.splice(1, 0, 'Ready tasks: none');
  for (const t of [...dates.values()].slice(0, 8)) {
    const flags = [t.status === 'paused' && 'paused', t.blockerCount && 'blocked ×' + t.blockerCount].filter(Boolean);
    lines.push(['Due', t.dueDate, t.title.replace(/[\r\n]+/g, ' '), ...flags, '{eventId:' + t.eventId + ', taskId:' + t.taskId + '}'].join(' '));
  }
  return output(data, lines.join('\n'));
}
export async function cmdDone(client: SagnexClient, taskRef: string, options: { force?: boolean; comment?: string; expectedRevision?: number } = {}, write?: WriteOptions) {
  const { task } = await resolveTask(client, taskRef);
  const data = await client.transitionTask(task.id, { toStatus: 'completed', confirmSoftDependencies: options.force ?? false, comment: options.comment ?? '', expectedRevision: options.expectedRevision }, write);
  return output(data, `Completed: ${data.task.title} [${data.task.id}]${data.focusRemoved ? '\nRemoved from task Focus.' : ''}${data.suggestedNextTasks.length ? '\nSuggested next (not automatically focused):\n' + data.suggestedNextTasks.map(t => `  ${t.title} [${t.id}]`).join('\n') : ''}`);
}
export async function executeCommand(client: SagnexClient, parsed: ParsedArgs): Promise<CommandOutput> {
  const { positionals: p, flags: f } = parsed;
  const s = (name: string) => stringFlag(f, name);
  if ((f.due !== undefined && (p[0] !== 'task' || !['add', 'edit'].includes(p[1]!) || f['clear-due'] !== undefined)) ||
      (f['clear-due'] !== undefined && (p[0] !== 'task' || p[1] !== 'edit')))
    throw new CliError('Use --due YYYY-MM-DD on task add/edit or --clear-due alone on task edit', 2, 'INVALID_ARGS');
  const dueDate = f['clear-due'] ? null : s('due');
  const arg = (index: number, usage: string) => required(p[index], usage);
  const write: WriteOptions = { idempotencyKey: s('idempotency-key') };
  const expectedRevision = s('expected-revision') === undefined ? undefined : C.revisionSchema.parse(Number(s('expected-revision')));
  const event = async (index: number) => resolveEvent(client, arg(index, 'Event reference required'));
  const task = async (index: number) => (await resolveTask(client, arg(index, 'Task reference required'))).task;
  const labelIds = async (raw: string) => {
    const labels = await client.listLabels();
    return raw.split(',').map(x => x.trim()).filter(Boolean).map(q => resolveEntity(labels.map(l => ({ ...l, title: l.name })), q).id);
  };
  switch (p[0]) {
    case 'brief': return cmdBrief(client, { all: f.all === true, cache: f.cache === true });
    case 'list': return output(await client.listEvents(C.listEventsQuerySchema.parse({ kind: s('kind'), focused: f.focused, archived: f.archived, priority: s('priority'), labelId: s('label') ? (await labelIds(s('label')!))[0] : undefined, search: s('search') })));
    case 'show': { const graph = await client.getEvent((await event(1)).id); return output({ ...graph, layers: computeTopologicalLayers(graph.tasks.filter(t => !t.archivedAt).map(t => t.id), graph.dependencies) }); }
    case 'focus': {
      if (p[1] === 'list') return output(await client.getWorkspace());
      if (!['add', 'rm'].includes(p[1] ?? '')) throw new CliError('focus list | add <event> | rm <event>', 2, 'INVALID_ARGS');
      const e = await event(2);
      if (f.all && (p[1] !== 'rm' || s('task'))) throw new CliError('--all requires focus rm <event> without --task', 2, 'INVALID_ARGS');
      const target: C.FocusTarget = s('task') ? { type: 'task', taskId: (await resolveTask(client, s('task')!, e.id)).task.id } : { type: 'event', eventId: e.id };
      return output(p[1] === 'add' ? await client.setFocus({ target, focused: true }, write) : await client.removeFocus(f.all ? { eventId: e.id, scope: 'all' } : { target }, write));
    }
    case 'done': return cmdDone(client, arg(1, 'done <task>'), { force: f.force === true, comment: s('message') ?? s('m'), expectedRevision }, write);
    case 'start': case 'pause': return output(await client.transitionTask((await task(1)).id, { toStatus: p[0] === 'start' ? 'in_progress' : 'paused', confirmSoftDependencies: f.force === true, comment: s('message') ?? s('m'), expectedRevision }, write));
    case 'history': return output(await client.getTaskHistory((await task(1)).id));
    case 'comment': {
      const content = required(p.slice(2).join(' '), 'comment <target> <content>');
      return output(await client.createComment(C.createCommentInputSchema.parse({ content, kind: s('kind'), ...(f.event ? { eventId: (await event(1)).id } : { taskId: (await task(1)).id }) }), write));
    }
    case 'plan': {
      const file = required(s('file') ?? s('f'), 'plan --file <path> [--dry-run]');
      const input = C.planEventInputSchema.parse({ ...JSON.parse(readFileSync(file, 'utf8')), dryRun: f['dry-run'] === true });
      return output(await client.planEvent(input, write));
    }
    case 'event': {
      const e = await event(2);
      if (p[1] === 'copy') return output(await client.copyEvent(e.id, C.copyEventInputSchema.parse({ title: required(p.slice(3).join(' '), 'event copy <event> <title>'), mode: s('mode') ?? 'deep' }), write));
      if (p[1] !== 'edit') throw new CliError('event edit | copy', 2, 'INVALID_ARGS');
      return output(await client.updateEvent(e.id, C.updateEventInputSchema.parse({ title: s('title'), description: s('desc'), kind: s('kind'), priority: s('priority'), summary: s('summary'), labelIds: s('labels') === undefined ? undefined : await labelIds(s('labels')!), expectedRevision }), write));
    }
    case 'task': {
      if (p[1] === 'comments') {
        if (p.length !== 3) throw new CliError('task comments <task-uuid>', 2, 'INVALID_ARGS');
        return output(await client.listTaskComments(C.uuidSchema.parse(p[2])));
      }
      if (p[1] === 'add') return output(await client.createTask((await event(2)).id, C.createTaskInputSchema.parse({ title: required(p.slice(3).join(' '), 'task add <event> <title>'), description: s('desc'), dueDate, nodeKind: s('node-kind'), positionX: s('x') === undefined ? undefined : Number(s('x')), positionY: s('y') === undefined ? undefined : Number(s('y')), expectedRevision }), write));
      if (p[1] === 'move') {
        const refs = arg(2, 'task move <task1,task2,...> --to <event>').split(',');
        const tasks = await Promise.all(refs.map(q => resolveTask(client, q, s('from'))));
        const sourceEventId = s('from') ? (await resolveEvent(client, s('from')!)).id : tasks[0]!.task.eventId;
        if (tasks.some(t => t.task.eventId !== sourceEventId)) throw new CliError('All moved tasks must belong to one source event', 2, 'INVALID_ARGS');
        const input = C.moveTasksPreviewInputSchema.parse({ sourceEventId, targetEventId: (await resolveEvent(client, required(s('to'), '--to required'))).id, taskIds: tasks.map(t => t.task.id) });
        const preview = await client.movePreview(input);
        if (!f.apply) return output(preview, `Retained edges: ${preview.retainedDependencies.length}\nBoundary edges requiring retirement:\n${preview.boundaryDependencies.map(d => `${d.dependency.id}: ${d.sourceTask.title} -> ${d.targetTask.title}`).join('\n')}\n${JSON.stringify(preview, null, 2)}`);
        if (preview.boundaryDependencies.length && !s('retire-reason')?.trim()) throw new CliError('Confirm boundary retirement with --apply --retire-reason <reason>', 2, 'BOUNDARY_DEPENDENCIES_REQUIRE_CONFIRMATION', preview);
        return output(await client.moveApply(C.moveTasksApplyInputSchema.parse({ ...input, planHash: preview.planHash, expectedSourceRevision: preview.sourceRevision, expectedTargetRevision: preview.targetRevision, retireDependencyIds: preview.boundaryDependencies.map(d => d.dependency.id), retirementReason: s('retire-reason') }), write));
      }
      if (p[1] === 'archive') return output(await client.archiveTask((await task(2)).id, { archived: f.restore !== true, expectedRevision }, write));
      if (p[1] === 'edit') return output(await client.updateTask((await task(2)).id, C.updateTaskInputSchema.parse({ title: s('title'), description: s('desc'), dueDate, nodeKind: s('node-kind'), expectedRevision }), write));
      throw new CliError('task comments | add | edit | archive | move', 2, 'INVALID_ARGS');
    }
    case 'relation': {
      if (p[1] === 'rm') { const relationId = C.uuidSchema.parse(arg(2, 'relation rm <id>')); await client.removeRelation(relationId, write); return output({ removed: relationId }); }
      if (p[1] !== 'add') throw new CliError('relation add | rm', 2, 'INVALID_ARGS');
      const sourceEventId = (await event(2)).id;
      const target = f.task ? { targetTaskId: (await resolveTask(client, arg(4, 'Target required'))).task.id } : { targetEventId: (await event(4)).id };
      return output(await client.setRelation(C.setRelationInputSchema.parse({ sourceEventId, kind: p[3], ...target }), write));
    }
    case 'archive': return output(await client.archiveEvent((await event(1)).id, { summary: s('summary'), expectedRevision }, write));
    case 'restore': return output(await client.restoreEvent((await event(1)).id, { expectedRevision }, write));
    case 'dep': {
      if (p[1] === 'rm') return output(await client.retireDependency(C.uuidSchema.parse(arg(2, 'dep rm <id>')), { retirementReason: s('retire-reason') ?? 'Removed', expectedRevision }, write));
      if (p[1] !== 'add') throw new CliError('dep add <event> <source> <target> | dep rm <id>', 2, 'INVALID_ARGS');
      const e = await event(2);
      return output(await client.createDependency(e.id, { sourceTaskId: (await resolveTask(client, arg(3, 'Source required'), e.id)).task.id, targetTaskId: (await resolveTask(client, arg(4, 'Target required'), e.id)).task.id, expectedRevision }, write));
    }
    case 'layout': {
      const graph=await client.getEvent((await event(1)).id);
      const file=s('file');
      const input=file?C.updateLayoutInputSchema.parse(JSON.parse(readFileSync(file,'utf8'))):null;
      if (input && (input.expectedLayoutRevision === undefined) !== (input.expectedEpoch === undefined))
        throw new CliError('布局文件必须同时提供 expectedLayoutRevision 和 expectedEpoch，或同时省略', 2, 'INVALID_ARGS');
      if(!f.force&&graph.layoutMode==='manual'&&file)return output({skipped:true},'当前为手工布局已跳过，如需强制重排请加 --force');
      const action = input ? C.layoutActionInputSchema.parse({
        intent: 'drag', positions: input.positions,
        expectedLayoutRevision: input.expectedLayoutRevision ?? graph.layoutRevision,
        epoch: input.expectedEpoch ?? graph.epoch
      }) : reflowInput(graph, f.force === true);
      const result = await client.layoutAction(graph.id, action, write);
      return output(result,result.skipped?'当前为手工布局已跳过，如需强制重排请加 --force':undefined);
    }
    case 'digest': return output(await client.review(C.reviewQuerySchema.parse({ since: since(s('since') ?? '7d'), until: s('until') })));
    case 'timeline': return output(await client.timeline(C.timelineQuerySchema.parse({ since: since(s('since') ?? '30d'), until: s('until') })));
    case 'search': return output(await client.search({ q: required(p.slice(1).join(' '), 'search <q>') }));
    case 'label': {
      if (p[1] === 'list') return output(await client.listLabels());
      if (p[1] !== 'create') throw new CliError('label list | create', 2, 'INVALID_ARGS');
      return output(await client.createLabel(C.createLabelInputSchema.parse({ name: required(p.slice(2).join(' '), 'label create <name>'), color: s('color') ?? '#64748b', icon: s('icon') }), write));
    }
    case 'backup': {
      if (p[1] !== 'export') throw new CliError('backup export', 2, 'INVALID_ARGS');
      const data = await client.exportBackup(); const file = s('output') ?? s('o');
      if (file) writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
      return output(data, file ? `Exported: ${file}` : undefined);
    }
    case 'doctor': {
      const health = await client.health(); const auth = await client.authStatus();
      const guards = await Promise.all(['tasks', 'events'].map(async entity => { const response = await client.probeDestructiveGuard(entity as 'tasks' | 'events'); return { entity, status: response.statusCode, body: response.json }; }));
      const ok = health.status === 'ok' && health.service === 'sagnex' && typeof health.version === 'number' && health.version >= 10 && (!auth.authRequired || auth.authenticated) && guards.every(g => g.status === 403 && (g.body as { error?: { code?: string } })?.error?.code === 'DESTRUCTIVE_BLOCKED');
      return { ...output({ ok, health, auth, guards }), exitCode: ok ? 0 : 1 };
    }
    default: throw new CliError('Unknown command; use --help', 2, 'UNKNOWN_COMMAND');
  }
}
