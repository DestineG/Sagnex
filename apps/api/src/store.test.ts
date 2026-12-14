import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, type DatabaseContext } from './database.js';
import { SagnexStore, StoreError } from './store.js';

describe('SagnexStore', () => {
  let context: DatabaseContext;
  let store: SagnexStore;

  beforeEach(() => {
    context = createDatabase(':memory:');
    store = new SagnexStore(context);
  });
  afterEach(() => context.close());

  it('creates an event graph and derives progress', async () => {
    const label = await store.createLabel({ name: '产品', color: '#176b4b' });
    const event = await store.createEvent({ title: '发布', description: '说明', labelIds: [label.id] });
    expect(event.status).toBe('creating');
    const task = await store.createTask(event.id, { title: '校对', description: '', positionX: 0, positionY: 0 });
    await store.transitionTask(task.id, 'in_progress', false);
    await store.transitionTask(task.id, 'completed', false);
    const completed = await store.getEvent(event.id);
    expect(completed.status).toBe('completed');
    expect(completed.completedTasks).toBe(1);
    expect(await store.getTaskHistory(task.id)).toHaveLength(2);
  });

  it('creates a successor task and dependency together', async () => {
    const event = await store.createEvent({ title: '任务链', description: '', labelIds: [] });
    const source = await store.createTask(event.id, { title: '起点', description: '', positionX: 40, positionY: 80 });
    const result = await store.createSuccessorTask(source.id, { title: '后继', description: '继续处理', positionX: 310, positionY: 80 });

    expect(result.task).toMatchObject({ eventId: event.id, title: '后继', status: 'not_started', positionX: 310, positionY: 80 });
    expect(result.dependency).toMatchObject({ eventId: event.id, sourceTaskId: source.id, targetTaskId: result.task.id });
    const graph = await store.getEvent(event.id);
    expect(graph.tasks.map((task) => task.title)).toEqual(['起点', '后继']);
    expect(graph.dependencies).toEqual([expect.objectContaining({ sourceTaskId: source.id, targetTaskId: result.task.id })]);
  });

  it('creates shallow planning copies and deep history copies', async () => {
    const label = await store.createLabel({ name: '模板', color: '#176b4b' });
    const source = await store.createEvent({ title: '源事件', description: '保留简介', labelIds: [label.id] });
    const first = await store.createTask(source.id, { title: '第一步', description: '任务简介', positionX: 40, positionY: 80 });
    const second = await store.createTask(source.id, { title: '第二步', description: '', positionX: 320, positionY: 80 });
    await store.createDependency(source.id, { sourceTaskId: first.id, targetTaskId: second.id });
    await store.transitionTask(first.id, 'in_progress', false, '开始执行');
    await store.createTaskComment(first.id, { content: '保留评论' });

    const shallow = await store.copyEvent(source.id, { title: '浅副本', mode: 'shallow' });
    expect(shallow).toMatchObject({ title: '浅副本', description: '保留简介', archivedAt: null });
    expect(shallow.labels.map((item) => item.id)).toEqual([label.id]);
    expect(shallow.tasks).toHaveLength(2);
    expect(shallow.tasks.every((task) => task.status === 'not_started')).toBe(true);
    expect(shallow.tasks.map((task) => [task.positionX, task.positionY])).toEqual([[40, 80], [320, 80]]);
    expect(shallow.tasks.some((task) => task.id === first.id || task.id === second.id)).toBe(false);
    expect(shallow.dependencies).toHaveLength(1);
    expect(await store.getTaskHistory(shallow.tasks[0]!.id)).toEqual([]);
    expect(await store.listTaskComments(shallow.tasks[0]!.id)).toEqual([]);

    const deep = await store.copyEvent(source.id, { title: '深副本', mode: 'deep' });
    const copiedFirst = deep.tasks.find((task) => task.title === '第一步')!;
    expect(copiedFirst.status).toBe('in_progress');
    expect(copiedFirst.statusChangedAt).toBe((await store.getEvent(source.id)).tasks.find((task) => task.id === first.id)!.statusChangedAt);
    expect(await store.getTaskHistory(copiedFirst.id)).toEqual([
      expect.objectContaining({ fromStatus: 'not_started', toStatus: 'in_progress', comment: '开始执行' })
    ]);
    expect(await store.listTaskComments(copiedFirst.id)).toEqual([
      expect.objectContaining({ content: '保留评论' })
    ]);
  });

  it('only treats events with running or paused tasks as active', async () => {
    const creating = await store.createEvent({ title: '待规划', description: '', labelIds: [] });
    await store.createTask(creating.id, { title: '未开始', description: '', positionX: 0, positionY: 0 });

    const running = await store.createEvent({ title: '推进中', description: '', labelIds: [] });
    const runningTask = await store.createTask(running.id, { title: '执行', description: '', positionX: 0, positionY: 0 });
    await store.transitionTask(runningTask.id, 'in_progress', false);

    const paused = await store.createEvent({ title: '已暂停', description: '', labelIds: [] });
    const pausedTask = await store.createTask(paused.id, { title: '等待恢复', description: '', positionX: 0, positionY: 0 });
    await store.transitionTask(pausedTask.id, 'in_progress', false);
    await store.transitionTask(pausedTask.id, 'paused', false);

    const betweenSteps = await store.createEvent({ title: '阶段间隔', description: '', labelIds: [] });
    const completedTask = await store.createTask(betweenSteps.id, { title: '已完成', description: '', positionX: 0, positionY: 0 });
    await store.createTask(betweenSteps.id, { title: '未开始', description: '', positionX: 200, positionY: 0 });
    await store.transitionTask(completedTask.id, 'in_progress', false);
    await store.transitionTask(completedTask.id, 'completed', false);

    expect((await store.getEvent(creating.id)).status).toBe('ready');
    expect((await store.getEvent(running.id)).status).toBe('in_progress');
    expect((await store.getEvent(paused.id)).status).toBe('paused');
    expect(await store.getEvent(running.id)).toMatchObject({ inProgressTasks: 1, pausedTasks: 0, previewFocusTaskId: runningTask.id });
    expect(await store.getEvent(paused.id)).toMatchObject({ inProgressTasks: 0, pausedTasks: 1, previewFocusTaskId: pausedTask.id });
    expect((await store.getEvent(betweenSteps.id)).status).toBe('awaiting_progress');
    await store.setArchived(running.id, true);
    expect((await store.listEvents({ active: true })).map((event) => event.title)).toEqual(['已暂停']);
  });

  it('returns every task when a full event preview is requested', async () => {
    const event = await store.createEvent({ title: '完整缩略图', description: '', labelIds: [] });
    for (let index = 0; index < 10; index += 1) {
      await store.createTask(event.id, { title: `任务 ${index + 1}`, description: '', positionX: index * 220, positionY: 0 });
    }

    const focused = (await store.listEvents()).find((item) => item.id === event.id)!;
    const full = (await store.listEvents({ preview: 'full' })).find((item) => item.id === event.id)!;
    expect(focused.previewTasks).toHaveLength(1);
    expect(focused.previewFocusTaskId).not.toBeNull();
    expect(full.previewTasks).toHaveLength(10);
  });

  it('returns every active task and one dependency layer for focused previews', async () => {
    const event = await store.createEvent({ title: '多焦点预览', description: '', labelIds: [] });
    const leftRunning = await store.createTask(event.id, { title: '进行中前置', description: '', positionX: 0, positionY: 0 });
    const running = await store.createTask(event.id, { title: '进行中', description: '', positionX: 200, positionY: 0 });
    const rightRunning = await store.createTask(event.id, { title: '进行中后续', description: '', positionX: 400, positionY: 0 });
    const secondLayer = await store.createTask(event.id, { title: '第二层', description: '', positionX: 600, positionY: 0 });
    const leftPaused = await store.createTask(event.id, { title: '暂停前置', description: '', positionX: 0, positionY: 200 });
    const paused = await store.createTask(event.id, { title: '暂停', description: '', positionX: 200, positionY: 200 });
    const rightPaused = await store.createTask(event.id, { title: '暂停后续', description: '', positionX: 400, positionY: 200 });
    await store.transitionTask(running.id, 'in_progress', false);
    await store.transitionTask(paused.id, 'in_progress', false);
    await store.transitionTask(paused.id, 'paused', false);
    await store.createDependency(event.id, { sourceTaskId: leftRunning.id, targetTaskId: running.id });
    await store.createDependency(event.id, { sourceTaskId: running.id, targetTaskId: rightRunning.id });
    await store.createDependency(event.id, { sourceTaskId: rightRunning.id, targetTaskId: secondLayer.id });
    await store.createDependency(event.id, { sourceTaskId: leftPaused.id, targetTaskId: paused.id });
    await store.createDependency(event.id, { sourceTaskId: paused.id, targetTaskId: rightPaused.id });

    const preview = (await store.listEvents()).find((item) => item.id === event.id)!;
    expect(preview.previewFocusTaskId).toBe(running.id);
    expect(new Set(preview.previewTasks.map((task) => task.id))).toEqual(new Set([
      leftRunning.id, running.id, rightRunning.id, leftPaused.id, paused.id, rightPaused.id
    ]));
    expect(preview.previewTasks.some((task) => task.id === secondLayer.id)).toBe(false);
  });

  it('requires confirmation for unmet soft dependencies', async () => {
    const event = await store.createEvent({ title: '发布', description: '', labelIds: [] });
    const first = await store.createTask(event.id, { title: '前置', description: '', positionX: 0, positionY: 0 });
    const second = await store.createTask(event.id, { title: '后续', description: '', positionX: 100, positionY: 0 });
    await store.createDependency(event.id, { sourceTaskId: first.id, targetTaskId: second.id });
    await expect(store.transitionTask(second.id, 'in_progress', false)).rejects.toMatchObject({ statusCode: 409 });
    await expect(store.transitionTask(second.id, 'in_progress', true)).resolves.toMatchObject({ task: { status: 'in_progress' } });
  });

  it('permanently deletes progressed tasks, history, and dependencies', async () => {
    const event = await store.createEvent({ title: '事项', description: '', labelIds: [] });
    const progressed = await store.createTask(event.id, { title: '已动', description: '', positionX: 0, positionY: 0 });
    const dependent = await store.createTask(event.id, { title: '后续', description: '', positionX: 200, positionY: 0 });
    await store.createDependency(event.id, { sourceTaskId: progressed.id, targetTaskId: dependent.id });
    await store.transitionTask(progressed.id, 'in_progress', false);
    await store.deleteTask(progressed.id);
    const graph = await store.getEvent(event.id);
    expect(graph.tasks.map((task) => task.id)).toEqual([dependent.id]);
    expect(graph.dependencies).toHaveLength(0);
    await expect(store.getTaskHistory(progressed.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('only permanently deletes archived events', async () => {
    const event = await store.createEvent({ title: '事项', description: '', labelIds: [] });
    await expect(store.deleteArchivedEvent(event.id)).rejects.toBeInstanceOf(StoreError);
    await store.setArchived(event.id, true);
    await store.deleteArchivedEvent(event.id);
    await expect(store.getEvent(event.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('exports and restores a complete backup', async () => {
    const event = await store.createEvent({ title: '保留', description: '', labelIds: [] });
    const task = await store.createTask(event.id, { title: '任务', description: '', positionX: 1, positionY: 2 });
    await store.transitionTask(task.id, 'in_progress', false);
    const backup = await store.exportBackup();
    await store.createEvent({ title: '多余', description: '', labelIds: [] });
    await store.importBackup(backup);
    const events = await store.listEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.title).toBe('保留');
    expect(await store.getTaskHistory(task.id)).toHaveLength(1);
  });

  it('writes the pre-restore database copy to the configured directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sagnex-backup-dir-'));
    const database = createDatabase(join(root, 'data', 'sagnex.sqlite'));
    const configuredDirectory = join(root, 'safety-copies');
    const diskStore = new SagnexStore(database, { backupDirectory: configuredDirectory });
    try {
      await diskStore.createEvent({ title: '恢复前数据', description: '', labelIds: [] });
      const result = await diskStore.importBackup(await diskStore.exportBackup());
      expect(result.backupPath).toContain(configuredDirectory);
      expect(existsSync(result.backupPath!)).toBe(true);
    } finally {
      database.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('sanitizes custom SVG label icons before storage', async () => {
    const label = await store.createLabel({
      name: '自定义',
      color: '#176b4b',
      icon: 'svg:<!-- icon metadata --><svg viewBox="0 0 24 24" onclick="alert(1)"><script>alert(1)</script><path d="M2 2h20v20z" /></svg>'
    });
    expect(label.icon).toMatch(/^svg:<svg/);
    expect(label.icon).not.toContain('metadata');
    expect(label.icon).toContain('<path');
    expect(label.icon).not.toContain('script');
    expect(label.icon).not.toContain('onclick');
  });

  it('keeps statusChangedAt tied to status changes', async () => {
    const event = await store.createEvent({ title: '日期', description: '', labelIds: [] });
    const task = await store.createTask(event.id, { title: '任务', description: '', positionX: 0, positionY: 0 });
    expect(task.statusChangedAt).toBe(task.createdAt);
    await store.updateTask(task.id, { description: '只改简介' });
    expect((await store.getEvent(event.id)).tasks[0]?.statusChangedAt).toBe(task.createdAt);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const transitioned = await store.transitionTask(task.id, 'in_progress', false);
    expect(transitioned.task.statusChangedAt >= task.statusChangedAt).toBe(true);
  });

  it('stores immutable status comments and deletable task comments', async () => {
    const event = await store.createEvent({ title: '记录', description: '', labelIds: [] });
    const task = await store.createTask(event.id, { title: '任务', description: '', positionX: 0, positionY: 0 });
    await store.transitionTask(task.id, 'in_progress', false, '开始处理');
    expect(await store.getTaskHistory(task.id)).toEqual([
      expect.objectContaining({ fromStatus: 'not_started', toStatus: 'in_progress', comment: '开始处理' })
    ]);

    const comment = await store.createTaskComment(task.id, { content: '单独记录一条评论' });
    expect(await store.listTaskComments(task.id)).toEqual([comment]);
    await store.deleteTaskComment(comment.id);
    expect(await store.listTaskComments(task.id)).toEqual([]);
    const archivedComment = await store.createTaskComment(task.id, { content: '归档前评论' });
    await store.setArchived(event.id, true);
    await expect(store.createTaskComment(task.id, { content: '归档后评论' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(store.deleteTaskComment(archivedComment.id)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('includes comments and status notes in backup round trips', async () => {
    const event = await store.createEvent({ title: '备份评论', description: '', labelIds: [] });
    const task = await store.createTask(event.id, { title: '任务', description: '', positionX: 0, positionY: 0 });
    await store.transitionTask(task.id, 'in_progress', false, '状态备注');
    await store.createTaskComment(task.id, { content: '任务评论' });
    const backup = await store.exportBackup();
    expect(backup.schemaVersion).toBe(3);
    await store.importBackup(backup);
    expect((await store.getTaskHistory(task.id))[0]?.comment).toBe('状态备注');
    expect((await store.listTaskComments(task.id))[0]?.content).toBe('任务评论');
  });

  it('sorts active events by status (in_progress before paused), then priority (high > medium > low), then updatedAt desc', async () => {
    const mk = async (title: string, priority: 'high' | 'medium' | 'low', state: 'in_progress' | 'paused', updatedAt: string) => {
      const ev = await store.createEvent({ title, description: '', priority, labelIds: [] });
      const task = await store.createTask(ev.id, { title: 't', description: '', positionX: 0, positionY: 0 });
      await store.transitionTask(task.id, 'in_progress', false);
      if (state === 'paused') {
        await store.transitionTask(task.id, 'paused', false);
      }
      context.raw.prepare('UPDATE events SET updated_at = ? WHERE id = ?').run(updatedAt, ev.id);
      return ev;
    };

    // Intentionally give paused-high the newest updatedAt, and running-high-old an older updatedAt
    await mk('paused-high-newest', 'high', 'paused', '2026-12-14T10:00:00.000Z');
    await mk('paused-med', 'medium', 'paused', '2026-12-14T09:00:00.000Z');
    await mk('paused-low', 'low', 'paused', '2026-12-14T08:00:00.000Z');
    await mk('run-low-newer', 'low', 'in_progress', '2026-12-14T07:00:00.000Z');
    await mk('run-med-old', 'medium', 'in_progress', '2026-12-14T05:00:00.000Z');
    await mk('run-med-new', 'medium', 'in_progress', '2026-12-14T06:00:00.000Z');
    await mk('run-high-old', 'high', 'in_progress', '2026-12-14T03:00:00.000Z');
    await mk('run-high-new', 'high', 'in_progress', '2026-12-14T04:00:00.000Z');

    const activeTitles = (await store.listEvents({ active: true })).map((e) => e.title);
    expect(activeTitles).toEqual([
      'run-high-new',
      'run-high-old',
      'run-med-new',
      'run-med-old',
      'run-low-newer',
      'paused-high-newest',
      'paused-med',
      'paused-low'
    ]);

    // Non-active query keeps pure updatedAt desc ordering
    const allTitles = (await store.listEvents()).map((e) => e.title);
    expect(allTitles[0]).toBe('paused-high-newest');
    expect(allTitles[allTitles.length - 1]).toBe('run-high-old');

    // Priority filter works cleanly
    const highOnly = (await store.listEvents({ priority: 'high' })).map((e) => e.title);
    expect(highOnly).toEqual(['paused-high-newest', 'run-high-new', 'run-high-old']);
  });

  it('preserves priority on copyEvent and imports legacy backups without priority defaulting to medium', async () => {
    const high = await store.createEvent({ title: '高优模板', description: 'desc', priority: 'high', labelIds: [] });
    const shallow = await store.copyEvent(high.id, { title: '浅拷贝', mode: 'shallow' });
    const deep = await store.copyEvent(high.id, { title: '深拷贝', mode: 'deep' });
    expect(shallow.priority).toBe('high');
    expect(deep.priority).toBe('high');

    const exported = await store.exportBackup();
    expect(exported.events.every((e) => e.priority === 'high')).toBe(true);

    // Strip priority from exported backup to simulate legacy v3 backup JSON
    const legacyBackup = {
      ...exported,
      events: exported.events.map((ev) => ({
        id: ev.id,
        title: ev.title,
        description: ev.description,
        archivedAt: ev.archivedAt,
        createdAt: ev.createdAt,
        updatedAt: ev.updatedAt
      }))
    };
    await store.importBackup(legacyBackup);
    const restored = await store.listEvents();
    expect(restored).toHaveLength(3);
    expect(restored.every((e) => e.priority === 'medium')).toBe(true);
  });
});
