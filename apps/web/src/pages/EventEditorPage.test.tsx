import type { EventGraph, EventSummary, MoveTasksPreviewResult, Task } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { EventEditorPage } from './EventEditorPage';

const now = '2026-12-17T10:00:00.000Z';

function makeTask(eventId: string, id: string, title: string, status: Task['status'] = 'in_progress'): Task {
  return {
    id,
    eventId,
    title,
    description: '',
    status,
    archivedAt: null,
    revision: 1,
    positionX: 80,
    positionY: 80,
    createdAt: now,
    updatedAt: now,
    statusChangedAt: now
  };
}

function makeEventSummary(id: string, title: string, kind: EventSummary['kind'] = 'project'): EventSummary {
  return {
    id,
    title,
    description: '',
    kind,
    priority: 'medium',
    summary: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    revision: 2,
    projectExecutionStatus: kind === 'project' ? 'in_progress' : null,
    activityState: 'active',
    taskCounts: { total: 2, notStarted: 1, inProgress: 1, paused: 0, completed: 0 },
    labels: [],
    isFocused: true,
    isEventFocused: false,
    focusedTaskIds: [],
    previewFocusTaskId: null,
    previewTasks: [],
    previewDependencies: [],
    previewLatestComments: []
  };
}

function renderEditor(initialEntry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/events/:eventId" element={<EventEditorPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('EventEditorPage adaptive list/canvas mode, batch move flow, and successor focus banner', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'listLabels').mockResolvedValue([]);
    vi.spyOn(api, 'getTaskHistory').mockResolvedValue([]);
    vi.spyOn(api, 'listTaskComments').mockResolvedValue([]);
  });

  it('defaults collection events to List View, supports batch lossless move with boundary confirmation, and shows successor Focus prompt on task completion', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';
    const taskA = makeTask(sourceId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'AUTODL 报销', 'in_progress');
    const taskB = makeTask(sourceId, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '快递报销', 'not_started');

    const graph: EventGraph = {
      ...makeEventSummary(sourceId, '课题组报销', 'collection'),
      focusedTaskIds: [taskA.id],
      tasks: [taskA, taskB],
      dependencies: [
        { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', sourceTaskId: taskA.id, targetTaskId: taskB.id, createdAt: now, retiredAt: null, retirementReason: null }
      ],
      relations: [],
      eventComments: []
    };

    const previewResult: MoveTasksPreviewResult = {
      sourceEventId: sourceId,
      targetEventId: targetId,
      tasks: [taskA],
      retainedDependencies: [],
      boundaryDependencies: [{
        dependency: graph.dependencies[0]!,
        sourceTask: taskA,
        targetTask: taskB
      }],
      sourceRevision: 2,
      targetRevision: 3,
      offset: { x: 260, y: 0 },
      layouts: [{ taskId: taskA.id, x: 340, y: 80 }],
      planHash: 'abc123planhash'
    };

    vi.spyOn(api, 'getEvent').mockResolvedValue(graph);
    vi.spyOn(api, 'listEvents').mockResolvedValue({
      events: [makeEventSummary(sourceId, '课题组报销', 'collection'), makeEventSummary(targetId, 'Someday', 'collection')],
      cursor: null
    });
    const previewSpy = vi.spyOn(api, 'previewMoveTasks').mockResolvedValue(previewResult);
    const applySpy = vi.spyOn(api, 'applyMoveTasks').mockResolvedValue({
      tasks: [{ ...taskA, eventId: targetId }],
      moves: [],
      retiredDependencies: [graph.dependencies[0]!],
      sourceRevision: 3,
      targetRevision: 4,
      operationKey: null
    });
    const transitionSpy = vi.spyOn(api, 'transitionTask').mockResolvedValue({
      task: { ...taskA, status: 'completed' },
      focusRemoved: true,
      suggestedNextTasks: [taskB]
    });
    const setFocusSpy = vi.spyOn(api, 'setFocus').mockResolvedValue({
      workspace: {
        projects: [], domainsAndCollections: [], practices: [],
        inboxEventId: null, inboxPendingCount: 0, stalledProjectCount: 0, readyToArchiveProjectCount: 0, activeUnfocusedCount: 0
      },
      changed: true
    });

    renderEditor(`/events/${sourceId}`);
    await waitFor(() => expect(screen.getByRole('region', { name: '任务清单视图' })).toBeInTheDocument());

    // Collection defaults to list tab selected
    expect(screen.getByRole('tab', { name: '清单' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('AUTODL 报销')).toBeInTheDocument();

    // Complete focused task -> non-blocking successor Focus banner appears
    fireEvent.click(screen.getByRole('button', { name: '完成任务：AUTODL 报销' }));
    await waitFor(() => expect(transitionSpy).toHaveBeenCalledWith(taskA.id, {
      toStatus: 'completed',
      confirmSoftDependencies: false,
      comment: '',
      expectedRevision: 1
    }));
    await waitFor(() => expect(screen.getByRole('status', { name: '后继任务关注推荐' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '加入关注：快递报销' }));
    await waitFor(() => expect(setFocusSpy).toHaveBeenCalledWith({
      target: { type: 'task', taskId: taskB.id },
      focused: true
    }));

    // Batch select task and open MoveTasksDialog
    fireEvent.click(screen.getByLabelText('选择任务「AUTODL 报销」用于迁移'));
    fireEvent.click(screen.getByRole('button', { name: '迁移到其他事件…' }));

    await waitFor(() => expect(screen.getByRole('option', { name: /Someday/ })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('选择目标事件'), { target: { value: targetId } });

    await waitFor(() => expect(previewSpy).toHaveBeenCalledWith({
      sourceEventId: sourceId,
      targetEventId: targetId,
      taskIds: [taskA.id]
    }));

    // Confirm submit button disabled until boundary retirement checkbox checked
    const confirmBtn = screen.getByRole('button', { name: '确认迁移' });
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /我确认将上述 1 条边界依赖标记为退役留痕/ }));
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() => expect(applySpy).toHaveBeenCalledWith({
      sourceEventId: sourceId,
      targetEventId: targetId,
      taskIds: [taskA.id],
      planHash: 'abc123planhash',
      expectedSourceRevision: 2,
      expectedTargetRevision: 3,
      retireDependencyIds: [graph.dependencies[0]!.id],
      retirementReason: '跨事件无损迁移，边界依赖退役留痕'
    }));
  });

  it('MoveTasksDialog discards out-of-order preview responses, paginates target events, and invalidates task-redirect cache on move', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const targetAId = '22222222-2222-4222-8222-222222222222';
    const targetBId = '33333333-3333-4333-8333-333333333333';
    const taskA = makeTask(sourceId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '待迁任务', 'in_progress');
    const taskB = makeTask(sourceId, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '留守任务', 'not_started');

    const graph: EventGraph = {
      ...makeEventSummary(sourceId, '源事件', 'collection'),
      tasks: [taskA, taskB],
      dependencies: [
        { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', sourceTaskId: taskA.id, targetTaskId: taskB.id, createdAt: now, retiredAt: null, retirementReason: null }
      ],
      relations: [],
      eventComments: []
    };

    const previewA: MoveTasksPreviewResult = {
      sourceEventId: sourceId,
      targetEventId: targetAId,
      tasks: [taskA],
      retainedDependencies: [],
      boundaryDependencies: [{
        dependency: graph.dependencies[0]!,
        sourceTask: taskA,
        targetTask: taskB
      }],
      sourceRevision: 2,
      targetRevision: 10,
      offset: { x: 100, y: 0 },
      layouts: [{ taskId: taskA.id, x: 100, y: 0 }],
      planHash: 'stale-hash-A'
    };

    const previewB: MoveTasksPreviewResult = {
      sourceEventId: sourceId,
      targetEventId: targetBId,
      tasks: [taskA],
      retainedDependencies: [],
      boundaryDependencies: [],
      sourceRevision: 2,
      targetRevision: 20,
      offset: { x: 200, y: 0 },
      layouts: [{ taskId: taskA.id, x: 200, y: 0 }],
      planHash: 'fresh-hash-B'
    };

    let resolveA!: (value: MoveTasksPreviewResult) => void;
    let resolveB!: (value: MoveTasksPreviewResult) => void;
    const deferredA = new Promise<MoveTasksPreviewResult>((resolve) => { resolveA = resolve; });
    const deferredB = new Promise<MoveTasksPreviewResult>((resolve) => { resolveB = resolve; });

    vi.spyOn(api, 'getEvent').mockResolvedValue(graph);
    const listEventsSpy = vi.spyOn(api, 'listEvents')
      .mockResolvedValueOnce({
        events: [makeEventSummary(sourceId, '源事件', 'collection'), makeEventSummary(targetAId, '慢响应目标 A', 'project')],
        cursor: 'move-page-2'
      })
      .mockResolvedValueOnce({
        events: [makeEventSummary(targetBId, '快响应目标 B', 'project')],
        cursor: null
      });

    vi.spyOn(api, 'previewMoveTasks').mockImplementation((input) => {
      if (input.targetEventId === targetAId) return deferredA;
      return deferredB;
    });

    const applySpy = vi.spyOn(api, 'applyMoveTasks').mockResolvedValue({
      tasks: [{ ...taskA, eventId: targetBId }],
      moves: [],
      retiredDependencies: [],
      sourceRevision: 3,
      targetRevision: 21,
      operationKey: null
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/events/${sourceId}`]}>
          <Routes>
            <Route path="/events/:eventId" element={<EventEditorPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByText('待迁任务')).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText('选择任务「待迁任务」用于迁移'));
    fireEvent.click(screen.getByRole('button', { name: '迁移到其他事件…' }));

    // Page 1 loaded -> load page 2 via cursor
    await waitFor(() => expect(screen.getByRole('option', { name: /慢响应目标 A/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '加载更多目标事件' }));
    await waitFor(() => expect(screen.getByRole('option', { name: /快响应目标 B/ })).toBeInTheDocument());
    expect(listEventsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      archived: false,
      limit: 50,
      cursor: 'move-page-2'
    }));

    // Select target A (slow) then switch to target B (fast)
    const select = screen.getByLabelText('选择目标事件');
    fireEvent.change(select, { target: { value: targetAId } });
    fireEvent.change(select, { target: { value: targetBId } });

    // Resolve B first, then stale A arrives late
    resolveB(previewB);
    await waitFor(() => expect(screen.getByRole('button', { name: '确认迁移' })).not.toBeDisabled());

    resolveA(previewA);
    // Let microtasks flush and assert stale A did NOT overwrite B's preview or show A's boundary warning
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText(/以下边界依赖无法跨事件保持活跃/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认迁移' }));
    await waitFor(() => expect(applySpy).toHaveBeenCalledWith({
      sourceEventId: sourceId,
      targetEventId: targetBId,
      taskIds: [taskA.id],
      planHash: 'fresh-hash-B',
      expectedSourceRevision: 2,
      expectedTargetRevision: 20,
      retireDependencyIds: []
    }));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['task-redirect'] });
  });
});
