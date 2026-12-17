import type { EventGraph, EventSummary, Task } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api';
import { EventInspector } from './EventInspector';
import { TaskInspector } from './TaskInspector';

const now = '2026-12-17T10:00:00.000Z';

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    eventId: '11111111-1111-4111-8111-111111111111',
    title: '旧任务标题',
    description: '旧任务简介',
    status: 'in_progress',
    archivedAt: null,
    revision: 1,
    positionX: 0,
    positionY: 0,
    createdAt: now,
    updatedAt: now,
    statusChangedAt: now,
    ...overrides
  };
}

function makeGraph(overrides: Partial<EventGraph> = {}): EventGraph {
  const task = makeTask();
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: '旧事件标题',
    description: '旧立项意图',
    kind: 'project',
    priority: 'high',
    summary: '旧复盘总结',
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    revision: 3,
    projectExecutionStatus: 'in_progress',
    activityState: 'active',
    taskCounts: { total: 1, notStarted: 0, inProgress: 1, paused: 0, completed: 0 },
    labels: [],
    isFocused: true,
    isEventFocused: true,
    focusedTaskIds: [],
    previewFocusTaskId: task.id,
    previewTasks: [task],
    previewDependencies: [],
    previewLatestComments: [],
    tasks: [task],
    dependencies: [],
    relations: [],
    eventComments: [],
    ...overrides
  };
}

function makeSummary(id: string, title: string): EventSummary {
  return {
    id,
    title,
    description: '',
    kind: 'project',
    priority: 'medium',
    summary: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    projectExecutionStatus: 'in_progress',
    activityState: 'active',
    taskCounts: { total: 1, notStarted: 0, inProgress: 1, paused: 0, completed: 0 },
    labels: [],
    isFocused: false,
    isEventFocused: false,
    focusedTaskIds: [],
    previewFocusTaskId: null,
    previewTasks: [],
    previewDependencies: [],
    previewLatestComments: []
  };
}

describe('TaskInspector & EventInspector field-level CAS drafts', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('TaskInspector keeps untouched fields live on external MCP updates and sends only dirty fields with baseRevision', async () => {
    vi.useFakeTimers();
    const graph = makeGraph();
    const initialTask = makeTask({ revision: 1 });
    const onUpdate = vi.fn().mockResolvedValue({ ...initialTask, description: '本地新简介', revision: 2 });

    const commonProps = {
      graph,
      isTaskFocused: false,
      history: [],
      comments: [],
      onUpdate,
      onTransition: vi.fn(),
      onToggleTaskFocus: vi.fn(),
      onCreateComment: vi.fn(),
      onSelectTask: vi.fn(),
      onArchiveTask: vi.fn(),
      onOpenMoveSingle: vi.fn(),
      transitionPending: false,
      focusPending: false,
      commentPending: false,
      archivePending: false
    };

    const { rerender } = render(<TaskInspector {...commonProps} task={initialTask} />);

    // User edits ONLY description
    fireEvent.change(screen.getByDisplayValue('旧任务简介'), { target: { value: '本地新简介' } });

    // External MCP update arrives before debounce fires: changes title & bumps revision to 2
    const mcpUpdatedTask = makeTask({ title: 'MCP 外部更新标题', description: '旧任务简介', revision: 2 });
    rerender(<TaskInspector {...commonProps} task={mcpUpdatedTask} />);

    // Untouched title reflects MCP update; dirty description stays protected
    expect(screen.getByDisplayValue('MCP 外部更新标题')).toBeInTheDocument();
    expect(screen.getByDisplayValue('本地新简介')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(650);
    });

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({
      description: '本地新简介',
      expectedRevision: 1
    });
  });

  it('TaskInspector halts autosave on 409 REVISION_CONFLICT and lets user discard or overwrite latest', async () => {
    vi.useFakeTimers();
    const graph = makeGraph();
    const initialTask = makeTask({ revision: 1 });
    const onUpdate = vi.fn()
      .mockRejectedValueOnce(new ApiError('Revision conflict', 409, 'REVISION_CONFLICT'))
      .mockResolvedValueOnce({ ...initialTask, description: '强行覆盖内容', revision: 3 });

    const commonProps = {
      graph,
      isTaskFocused: false,
      history: [],
      comments: [],
      onUpdate,
      onTransition: vi.fn(),
      onToggleTaskFocus: vi.fn(),
      onCreateComment: vi.fn(),
      onSelectTask: vi.fn(),
      onArchiveTask: vi.fn(),
      onOpenMoveSingle: vi.fn(),
      transitionPending: false,
      focusPending: false,
      commentPending: false,
      archivePending: false
    };

    const { rerender } = render(<TaskInspector {...commonProps} task={initialTask} />);
    fireEvent.change(screen.getByDisplayValue('旧任务简介'), { target: { value: '强行覆盖内容' } });

    await act(async () => {
      vi.advanceTimersByTime(650);
    });

    expect(screen.getByRole('alert')).toHaveTextContent('检测到外部更新（版本冲突）');
    expect(onUpdate).toHaveBeenCalledTimes(1);

    // Server refetches latest revision=2; autosave must NOT retry automatically while conflict banner is active
    rerender(<TaskInspector {...commonProps} task={makeTask({ description: '服务端新简介', revision: 2 })} />);
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);

    // User clicks force overwrite -> uses latest revision=2
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '以本地草稿覆盖最新' }));
    });
    expect(onUpdate).toHaveBeenLastCalledWith({
      description: '强行覆盖内容',
      expectedRevision: 2
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('EventInspector preserves external updates to untouched fields, handles 409 conflict discard, and paginates relation targets', async () => {
    vi.useFakeTimers();
    const graph = makeGraph({ revision: 3 });
    const onUpdate = vi.fn()
      .mockRejectedValueOnce(new ApiError('Revision conflict', 409, 'REVISION_CONFLICT'));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const commonProps = {
      labels: [],
      onUpdate,
      onToggleEventFocus: vi.fn(),
      onCreateEventComment: vi.fn(),
      onCreateRelation: vi.fn(),
      onDeleteRelation: vi.fn(),
      focusPending: false,
      commentPending: false,
      relationPending: false
    };

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <EventInspector {...commonProps} graph={graph} />
        </MemoryRouter>
      </QueryClientProvider>
    );

    // User edits ONLY summary
    fireEvent.change(screen.getByDisplayValue('旧复盘总结'), { target: { value: '我的阶段结论' } });

    // External MCP update changes title and bumps revision to 4
    const updatedGraph = makeGraph({ title: 'MCP 修改后的事件名', summary: '旧复盘总结', revision: 4 });
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <EventInspector {...commonProps} graph={updatedGraph} />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByDisplayValue('MCP 修改后的事件名')).toBeInTheDocument();
    expect(screen.getByDisplayValue('我的阶段结论')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(650);
    });

    expect(onUpdate).toHaveBeenCalledWith({
      summary: '我的阶段结论',
      expectedRevision: 3
    });
    expect(screen.getByRole('alert')).toHaveTextContent('检测到外部更新（版本冲突）');

    // Discard local draft -> restores server summary
    fireEvent.click(screen.getByRole('button', { name: '放弃本地修改' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('旧复盘总结')).toBeInTheDocument();

    // Switch back to real timers to verify relation target pagination
    vi.useRealTimers();
    const listEventsSpy = vi.spyOn(api, 'listEvents')
      .mockResolvedValueOnce({
        events: [makeSummary('22222222-2222-4222-8222-222222222222', '第一页关联事件')],
        cursor: 'rel-cursor-2'
      })
      .mockResolvedValueOnce({
        events: [makeSummary('33333333-3333-4333-8333-333333333333', '第二页关联事件')],
        cursor: null
      });

    fireEvent.click(screen.getByRole('button', { name: '添加关联' }));
    await waitFor(() => expect(screen.getByRole('option', { name: /第一页关联事件/ })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '加载更多事件' }));
    await waitFor(() => expect(screen.getByRole('option', { name: /第二页关联事件/ })).toBeInTheDocument());
    expect(listEventsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      limit: 50,
      cursor: 'rel-cursor-2'
    }));
  });
});
