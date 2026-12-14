import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackupEnvelope, EventGraph, EventSummary, Label, Task } from '@sagnex/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { SagnexClient } from './client.js';
import {
  cmdBrief,
  cmdDepAdd,
  cmdDepRm,
  cmdDigest,
  cmdDoctor,
  cmdDone,
  cmdEventCopy,
  cmdEventEdit,
  cmdLayout,
  cmdList,
  cmdPlan,
  cmdSearch,
  cmdStart,
  cmdTaskAdd,
  cmdTaskDelete,
  cmdTaskEdit
} from './commands.js';
import { CliError, type ResolvedProfile } from './config.js';
import { ApiError } from './transport.js';

const now = '2026-12-08T10:00:00.000Z';

const baseProfile: ResolvedProfile = {
  name: 'prod',
  mode: 'https',
  url: 'https://106.15.239.166',
  remoteUrl: 'http://127.0.0.1:80',
  token: 'sagnex_test_token',
  configPath: '/tmp/config.json',
  configExists: true
};

const sampleLabel: Label = {
  id: '00000000-0000-4000-8000-000000000010',
  name: '科研',
  color: '#28748f',
  icon: 'tag',
  usageCount: 1,
  createdAt: now
};

function makeTask(id: string, eventId: string, title: string, status: Task['status']): Task {
  return {
    id,
    eventId,
    title,
    description: '',
    status,
    positionX: 0,
    positionY: 0,
    createdAt: now,
    updatedAt: now,
    statusChangedAt: now
  };
}

describe('planner and commands', () => {
  it('supports plan --dry-run without calling any write endpoints', async () => {
    const createEvent = vi.fn();
    const client = {
      listLabels: vi.fn().mockResolvedValue([sampleLabel]),
      createEvent
    } as unknown as SagnexClient;

    const spec = JSON.stringify({
      title: '新实验计划',
      description: '端到端验证',
      labels: ['科研'],
      tasks: [
        { key: 'a', title: '准备数据' },
        { key: 'b', title: '训练模型' }
      ],
      edges: [['a', 'b']]
    });

    const res = await cmdPlan(client, { stdinText: spec, dryRun: true });
    expect(createEvent).not.toHaveBeenCalled();
    expect(res.text).toContain('[DRY-RUN]');
    const data = res.data as { dryRun: boolean; plan: { tasks: Array<{ key: string; positionX: number }> } };
    expect(data.dryRun).toBe(true);
    expect(data.plan.tasks[1]!.positionX).toBeGreaterThan(data.plan.tasks[0]!.positionX);
  });

  it('creates plan with pre-computed Dagre coordinates and compensates on mid-flight failure', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const task1 = makeTask('22222222-2222-4222-8222-222222222222', eventId, '准备数据', 'not_started');
    const updateEvent = vi.fn().mockResolvedValue({});
    const archiveEvent = vi.fn().mockResolvedValue({});
    const createTask = vi
      .fn()
      .mockResolvedValueOnce(task1)
      .mockRejectedValueOnce(new Error('network reset'));

    const client = {
      listLabels: vi.fn().mockResolvedValue([sampleLabel]),
      createEvent: vi.fn().mockResolvedValue({ id: eventId, title: '新实验计划' } as EventGraph),
      createTask,
      createDependency: vi.fn(),
      updateEvent,
      archiveEvent
    } as unknown as SagnexClient;

    const spec = JSON.stringify({
      title: '新实验计划',
      labels: ['科研'],
      tasks: [
        { key: 'a', title: '准备数据' },
        { key: 'b', title: '训练模型' }
      ],
      edges: [['a', 'b']]
    });

    try {
      await cmdPlan(client, { stdinText: spec });
      expect.unreachable('should fail and compensate');
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      const cliErr = err as CliError;
      expect(cliErr.code).toBe('PLAN_EXECUTION_FAILED');
      expect(cliErr.message).toContain(eventId);
      expect(updateEvent).toHaveBeenCalledWith(eventId, { title: '[DRAFT-INCOMPLETE] 新实验计划' });
      expect(archiveEvent).toHaveBeenCalledWith(eventId);
      // Verify first task received Dagre-computed coordinates directly
      const firstCallArg = createTask.mock.calls[0]![1];
      expect(typeof firstCallArg.positionX).toBe('number');
      expect(typeof firstCallArg.positionY).toBe('number');
    }
  });

  it('handles done --from-not-started two-step transition and start soft-dependency 409', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const task = makeTask('22222222-2222-4222-8222-222222222222', eventId, '部署服务', 'not_started');
    const summary: EventSummary = {
      id: eventId,
      title: '上线流程',
      description: '',
      priority: 'medium',
      status: 'ready',
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      completedTasks: 0,
      inProgressTasks: 0,
      pausedTasks: 0,
      totalTasks: 1,
      labels: [],
      previewFocusTaskId: null,
      previewTasks: [task],
      previewDependencies: [],
      previewLatestComments: []
    };

    const transitionTask = vi
      .fn()
      .mockResolvedValueOnce({ task: { ...task, status: 'in_progress' }, unmetDependencies: [] })
      .mockResolvedValueOnce({ task: { ...task, status: 'completed' }, unmetDependencies: [] });

    const client = {
      listEvents: vi.fn().mockResolvedValue([summary]),
      transitionTask
    } as unknown as SagnexClient;

    // Without --from-not-started should fail clearly
    await expect(cmdDone(client, '部署服务', {})).rejects.toMatchObject({
      code: 'TRANSITION_REQUIRES_START'
    });

    // With --from-not-started should transition to in_progress then completed
    const out = await cmdDone(client, '部署服务', { fromNotStarted: true, comment: '已完成' });
    expect(out.text).toContain('已完成任务');
    expect(transitionTask).toHaveBeenNthCalledWith(1, task.id, {
      toStatus: 'in_progress',
      confirmSoftDependencies: false,
      comment: ''
    });
    expect(transitionTask).toHaveBeenNthCalledWith(2, task.id, {
      toStatus: 'completed',
      confirmSoftDependencies: false,
      comment: '已完成'
    });

    // Soft dependency 409 formatting on start
    const unmet = makeTask('33333333-3333-4333-8333-333333333333', eventId, '前置检查', 'not_started');
    const client409 = {
      listEvents: vi.fn().mockResolvedValue([summary]),
      transitionTask: vi.fn().mockRejectedValue(
        new ApiError(409, '前置任务尚未完成', {
          code: 'SOFT_DEPENDENCY_CONFIRMATION',
          tasks: [unmet]
        })
      )
    } as unknown as SagnexClient;

    await expect(cmdStart(client409, '部署服务', {})).rejects.toMatchObject({
      code: 'SOFT_DEPENDENCY_CONFIRMATION'
    });
  });

  it('verifies doctor checks including destructive guard 403 destructiveBlocked=true', async () => {
    const clientOk = {
      health: vi.fn().mockResolvedValue({ name: 'sagnex', ok: true }),
      dataInfo: vi.fn().mockResolvedValue({
        databasePath: '/data/sagnex.sqlite',
        backupDirectory: '/backups',
        eventCount: 5,
        taskCount: 20,
        labelCount: 3
      }),
      probeDestructiveGuard: vi.fn().mockResolvedValue({
        statusCode: 403,
        headers: {},
        text: '{"message":"禁止","destructiveBlocked":true}',
        json: { message: '禁止', destructiveBlocked: true }
      })
    } as unknown as SagnexClient;

    const okRes = await cmdDoctor(clientOk, baseProfile);
    expect(okRes.exitCode).toBe(0);
    expect(okRes.text).toContain('[OK]');
    expect(okRes.text).toContain('destructiveBlocked=true');

    // Guard missing (e.g. returns 404 instead of 403 destructiveBlocked)
    const clientUnsafe = {
      ...clientOk,
      probeDestructiveGuard: vi.fn().mockResolvedValue({
        statusCode: 404,
        headers: {},
        text: '{"message":"事件不存在"}',
        json: { message: '事件不存在' }
      })
    } as unknown as SagnexClient;

    const failRes = await cmdDoctor(clientUnsafe, baseProfile);
    expect(failRes.exitCode).toBe(1);
    expect(failRes.text).toContain('[FAIL] destructive_guard');
  });

  it('uses single backup export snapshot for digest and deep search, and aggregates brief', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const t1 = makeTask('22222222-2222-4222-8222-222222222222', eventId, '写代码', 'completed');
    const t2 = makeTask('33333333-3333-4333-8333-333333333333', eventId, '跑测试', 'not_started');

    const snapshot: BackupEnvelope = {
      schemaVersion: 3,
      exportedAt: now,
      labels: [sampleLabel],
      events: [{ id: eventId, title: 'CLI 开发', description: 'Agent 工具', priority: 'medium', archivedAt: null, createdAt: now, updatedAt: now }],
      eventLabels: [],
      tasks: [t1, t2],
      dependencies: [{ id: 'd1', eventId, sourceTaskId: t1.id, targetTaskId: t2.id, createdAt: now }],
      stateChanges: [
        {
          id: 'sc1',
          taskId: t1.id,
          fromStatus: 'in_progress',
          toStatus: 'completed',
          comment: '核心逻辑完成',
          changedAt: '2026-12-08T09:00:00.000Z'
        }
      ],
      taskComments: [
        {
          id: 'cm1',
          taskId: t1.id,
          content: '发现一个边界条件',
          createdAt: '2026-12-08T09:30:00.000Z'
        }
      ]
    };

    const exportBackup = vi.fn().mockResolvedValue(snapshot);
    const listEvents = vi.fn().mockResolvedValue([
      {
        id: eventId,
        title: 'CLI 开发',
        description: 'Agent 工具',
        priority: 'medium',
        status: 'awaiting_progress',
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        completedTasks: 1,
        inProgressTasks: 0,
        pausedTasks: 0,
        totalTasks: 2,
        labels: [sampleLabel],
        previewFocusTaskId: t1.id,
        previewTasks: [t1, t2],
        previewDependencies: snapshot.dependencies,
        previewLatestComments: []
      }
    ]);

    const client = { exportBackup, listEvents } as unknown as SagnexClient;

    const digest = await cmdDigest(client, { since: '7d', nowMs: Date.parse('2026-12-08T12:00:00.000Z') });
    expect(exportBackup).toHaveBeenCalledTimes(1);
    expect(digest.text).toContain('CLI 开发');
    expect(digest.text).toContain('发现一个边界条件');

    const search = await cmdSearch(client, '边界条件', { deep: true });
    expect(exportBackup).toHaveBeenCalledTimes(2);
    expect(search.text).toContain('评论命中 (1)');

    const brief = await cmdBrief(client);
    expect(brief.text).toContain('跑测试');
    expect(brief.text).toContain('卡滞事件 awaiting_progress (1)');
  });

  it('supports task add, task edit, and task delete', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const task1 = makeTask('22222222-2222-4222-8222-222222222222', eventId, '旧任务', 'not_started');
    const summary: EventSummary = {
      id: eventId,
      title: '大模型学习',
      description: '',
      priority: 'medium',
      status: 'in_progress',
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      completedTasks: 0,
      inProgressTasks: 0,
      pausedTasks: 0,
      totalTasks: 1,
      labels: [],
      previewFocusTaskId: null,
      previewTasks: [task1],
      previewDependencies: [],
      previewLatestComments: []
    };

    const createTask = vi.fn().mockResolvedValue({ ...task1, id: '33333333-3333-4333-8333-333333333333', title: '新任务', positionX: 120, positionY: 240 });
    const updateTask = vi.fn().mockResolvedValue({ ...task1, title: '合并后的任务', description: '含原描述' });
    const deleteTask = vi.fn().mockResolvedValue(undefined);
    const client = {
      listEvents: vi.fn().mockResolvedValue([summary]),
      createTask,
      updateTask,
      deleteTask
    } as unknown as SagnexClient;

    const addRes = await cmdTaskAdd(client, '大模型学习', '新任务', { description: '说明', x: 120, y: 240 });
    expect(createTask).toHaveBeenCalledWith(eventId, { title: '新任务', description: '说明', positionX: 120, positionY: 240 });
    expect(addRes.text).toContain('创建任务');

    await expect(cmdTaskEdit(client, '旧任务', {})).rejects.toMatchObject({ code: 'INVALID_ARGS' });

    const editRes = await cmdTaskEdit(client, '22222222', { title: '合并后的任务', description: '含原描述' });
    expect(updateTask).toHaveBeenCalledWith(task1.id, { title: '合并后的任务', description: '含原描述' });
    expect(editRes.text).toContain('已更新任务');

    const delRes = await cmdTaskDelete(client, '旧任务', { eventQuery: '大模型学习' });
    expect(deleteTask).toHaveBeenCalledWith(task1.id);
    expect(delRes.text).toContain('[22222222]');
    expect(delRes.text).toContain('旧任务');
  });

  it('supports dep add, dep rm (by event+tasks and by UUID), and layout (file with short IDs & auto Dagre)', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const t1 = makeTask('aaaaaaaa-0000-4000-8000-000000000001', eventId, '节点A', 'not_started');
    const t2 = makeTask('bbbbbbbb-0000-4000-8000-000000000002', eventId, '节点B', 'not_started');
    const depId = 'dddddddd-0000-4000-8000-000000000009';
    const summary: EventSummary = {
      id: eventId,
      title: '大模型学习',
      description: '',
      priority: 'medium',
      status: 'ready',
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      completedTasks: 0,
      inProgressTasks: 0,
      pausedTasks: 0,
      totalTasks: 2,
      labels: [],
      previewFocusTaskId: null,
      previewTasks: [t1, t2],
      previewDependencies: [],
      previewLatestComments: []
    };
    const graph: EventGraph = {
      ...summary,
      tasks: [t1, t2],
      dependencies: [{ id: depId, eventId, sourceTaskId: t1.id, targetTaskId: t2.id, createdAt: now }]
    };

    const createDependency = vi.fn().mockResolvedValue(graph.dependencies[0]);
    const deleteDependency = vi.fn().mockResolvedValue(undefined);
    const updateLayout = vi.fn().mockResolvedValue(undefined);
    const client = {
      listEvents: vi.fn().mockResolvedValue([summary]),
      getEvent: vi.fn().mockResolvedValue(graph),
      createDependency,
      deleteDependency,
      updateLayout
    } as unknown as SagnexClient;

    const addDepRes = await cmdDepAdd(client, '大模型学习', 'aaaaaaaa', '节点B');
    expect(createDependency).toHaveBeenCalledWith(eventId, { sourceTaskId: t1.id, targetTaskId: t2.id });
    expect(addDepRes.text).toContain('已添加依赖');

    const rmByPair = await cmdDepRm(client, '大模型学习', '节点A', 'bbbbbbbb');
    expect(deleteDependency).toHaveBeenCalledWith(depId);
    expect(rmByPair.text).toContain('已删除依赖');

    const rmByUuid = await cmdDepRm(client, depId);
    expect(deleteDependency).toHaveBeenCalledTimes(2);
    expect(rmByUuid.text).toContain(depId);

    // layout --file with short ID resolution
    const dir = mkdtempSync(join(tmpdir(), 'sagnex-layout-'));
    try {
      const layoutPath = join(dir, 'positions.json');
      writeFileSync(
        layoutPath,
        JSON.stringify({
          positions: [
            { taskId: 'aaaaaaaa', positionX: 100, positionY: 200 },
            { taskId: t2.id, positionX: 400, positionY: 200 }
          ]
        }),
        'utf8'
      );
      const fileLayoutRes = await cmdLayout(client, '大模型学习', { file: layoutPath });
      expect(updateLayout).toHaveBeenCalledWith(eventId, {
        positions: [
          { taskId: t1.id, positionX: 100, positionY: 200 },
          { taskId: t2.id, positionX: 400, positionY: 200 }
        ]
      });
      expect(fileLayoutRes.text).toContain('2 个任务坐标');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // auto Dagre layout
    const autoLayoutRes = await cmdLayout(client, '大模型学习');
    expect(updateLayout).toHaveBeenCalledTimes(2);
    const autoPayload = updateLayout.mock.calls[1]![1] as { positions: Array<{ taskId: string; positionX: number }> };
    expect(autoPayload.positions).toHaveLength(2);
    expect(autoPayload.positions[1]!.positionX).toBeGreaterThan(autoPayload.positions[0]!.positionX);
    expect(autoLayoutRes.text).toContain('Dagre 自动重排');
  });

  it('supports event edit and event copy (default deep & shallow)', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const copiedId = '22222222-2222-4222-8222-222222222222';
    const summary: EventSummary = {
      id: eventId,
      title: '大模型学习',
      description: '',
      priority: 'medium',
      status: 'in_progress',
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      completedTasks: 1,
      inProgressTasks: 1,
      pausedTasks: 0,
      totalTasks: 2,
      labels: [],
      previewFocusTaskId: null,
      previewTasks: [],
      previewDependencies: [],
      previewLatestComments: []
    };
    const hpcLabel: Label = {
      id: '00000000-0000-4000-8000-000000000020',
      name: '高性能计算',
      color: '#0ea5e9',
      icon: 'code-2',
      usageCount: 0,
      createdAt: now
    };
    const updateEvent = vi.fn().mockResolvedValue({ ...summary, title: 'LLM 推理引擎', labels: [hpcLabel], tasks: [], dependencies: [] });
    const copyEvent = vi.fn().mockResolvedValue({ ...summary, id: copiedId, title: 'CUDA 与算子优化', tasks: [], dependencies: [] });
    const client = {
      listEvents: vi.fn().mockResolvedValue([summary]),
      listLabels: vi.fn().mockResolvedValue([sampleLabel, hpcLabel]),
      updateEvent,
      copyEvent
    } as unknown as SagnexClient;

    await expect(cmdEventEdit(client, '大模型学习', {})).rejects.toMatchObject({ code: 'INVALID_ARGS' });

    const editRes = await cmdEventEdit(client, '11111111', { title: 'LLM 推理引擎', description: '推理框架' });
    expect(updateEvent).toHaveBeenCalledWith(eventId, { title: 'LLM 推理引擎', description: '推理框架' });
    expect(editRes.text).toContain('LLM 推理引擎');

    // Update labels only (without --title or --desc)
    const editLabelsOnly = await cmdEventEdit(client, '11111111', { labels: ['高性能计算'] });
    expect(updateEvent).toHaveBeenLastCalledWith(eventId, { labelIds: [hpcLabel.id] });
    expect(editLabelsOnly.text).toContain('[高性能计算]');

    // Unknown label should reject
    await expect(cmdEventEdit(client, '11111111', { labels: ['不存在的标签'] })).rejects.toMatchObject({
      code: 'LABEL_NOT_FOUND'
    });

    // Update priority only
    updateEvent.mockResolvedValueOnce({ ...summary, priority: 'high', labels: [], tasks: [], dependencies: [] });
    const editPriority = await cmdEventEdit(client, '11111111', { priority: 'high' });
    expect(updateEvent).toHaveBeenLastCalledWith(eventId, { priority: 'high' });
    expect(editPriority.text).toContain('[P:high]');

    await expect(cmdEventEdit(client, '11111111', { priority: 'urgent' })).rejects.toMatchObject({
      code: 'INVALID_PRIORITY'
    });

    const copyDefault = await cmdEventCopy(client, '大模型学习', 'CUDA 与算子优化');
    expect(copyEvent).toHaveBeenCalledWith(eventId, { title: 'CUDA 与算子优化', mode: 'deep' });
    expect(copyDefault.text).toContain('mode=deep');

    await cmdEventCopy(client, '大模型学习', '浅拷贝测试', { mode: 'shallow' });
    expect(copyEvent).toHaveBeenCalledWith(eventId, { title: '浅拷贝测试', mode: 'shallow' });

    await expect(cmdEventCopy(client, '大模型学习', '非法模式', { mode: 'invalid' })).rejects.toMatchObject({
      code: 'INVALID_ARGS'
    });
  });

  it('sorts brief active events by status > priority > updatedAt and supports list --priority & plan priority', async () => {
    const mk = (id: string, title: string, status: EventSummary['status'], priority: EventSummary['priority'], updatedAt: string): EventSummary => ({
      id,
      title,
      description: '',
      priority,
      status,
      archivedAt: null,
      createdAt: updatedAt,
      updatedAt,
      completedTasks: 0,
      inProgressTasks: status === 'in_progress' ? 1 : 0,
      pausedTasks: status === 'paused' ? 1 : 0,
      totalTasks: 1,
      labels: [],
      previewFocusTaskId: null,
      previewTasks: [],
      previewDependencies: [],
      previewLatestComments: []
    });

    const unsorted = [
      mk('11111111-0000-4000-8000-000000000001', '暂停高优', 'paused', 'high', '2026-12-14T10:00:00.000Z'),
      mk('22222222-0000-4000-8000-000000000002', '进行中低优', 'in_progress', 'low', '2026-12-14T09:00:00.000Z'),
      mk('33333333-0000-4000-8000-000000000003', '进行中高优', 'in_progress', 'high', '2026-12-14T08:00:00.000Z'),
      mk('44444444-0000-4000-8000-000000000004', '进行中中优', 'in_progress', 'medium', '2026-12-14T07:00:00.000Z')
    ];

    const listEvents = vi.fn().mockResolvedValue(unsorted);
    const client = {
      listEvents,
      listLabels: vi.fn().mockResolvedValue([sampleLabel])
    } as unknown as SagnexClient;

    const brief = await cmdBrief(client);
    const data = brief.data as { activeEvents: Array<{ title: string; priority: string }> };
    expect(data.activeEvents.map((e) => e.title)).toEqual([
      '进行中高优',
      '进行中中优',
      '进行中低优',
      '暂停高优'
    ]);
    expect(brief.text).toContain('进行中高优 [P:high]');
    expect(brief.text).toContain('进行中低优 [P:low]');
    expect(brief.text).not.toContain('进行中中优 [P:medium]');

    await cmdList(client, { priority: 'high' });
    expect(listEvents).toHaveBeenLastCalledWith({
      archived: false,
      status: undefined,
      priority: 'high',
      labelId: undefined,
      search: undefined
    });

    const planRes = await cmdPlan(client, {
      stdinText: JSON.stringify({ title: '高优计划', priority: 'high', tasks: [] }),
      dryRun: true
    });
    expect((planRes.data as { plan: { priority: string } }).plan.priority).toBe('high');
  });
});
