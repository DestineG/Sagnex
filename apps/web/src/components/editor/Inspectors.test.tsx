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
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function drawer(graph: EventGraph, onUpdate: () => Promise<unknown>, event = false, onDisconnect = vi.fn()) {
    const common = { graph, onUpdate, commentPending: false, focusPending: false };
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          {event ? (
            <EventInspector
              {...common}
              labels={[]}
              onToggleEventFocus={vi.fn()}
              onCreateEventComment={vi.fn()}
              onCreateRelation={vi.fn()}
              onDeleteRelation={vi.fn()}
              relationPending={false}
            />
          ) : (
            <TaskInspector
              {...common}
              task={graph.tasks[0]!}
              isTaskFocused={false}
              history={[]}
              comments={[]}
              onTransition={vi.fn()}
              onToggleTaskFocus={vi.fn()}
              onCreateComment={vi.fn()}
              onSelectTask={vi.fn()}
              onArchiveTask={vi.fn()}
              onOpenMoveSingle={vi.fn()}
              transitionPending={false}
              archivePending={false}
              onDisconnect={onDisconnect}
            />
          )}
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  it.each([false, true])('clears a submitted draft after its drawer unmounted (event %s)', async (event) => {
    vi.useFakeTimers();
    const g = makeGraph();
    const key = event ? 'sagnex:Event:' + g.id : 'sagnex:Task:' + g.tasks[0]!.id;
    let finish!: (value: unknown) => void;
    const update = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const ui = drawer(g, update, event);
    fireEvent.change(screen.getByDisplayValue(event ? g.title : g.tasks[0]!.title), {
      target: { value: 'saved draft' }
    });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(update).toHaveBeenCalledOnce();
    ui.unmount();
    expect(sessionStorage.getItem(key)).toContain('saved draft');
    await act(async () => finish({ revision: 9 }));
    expect(sessionStorage.getItem(key)).toBeNull();
  });
  it.each([false, true])(
    'resubmits the original value after reverting an in-flight edit in a reopened drawer (event %s)',
    async (event) => {
      vi.useFakeTimers();
      const graph = makeGraph();
      const entity = event ? graph : graph.tasks[0]!;
      let resolve!: (value: unknown) => void;
      const save = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((done) => {
              resolve = done;
            })
        )
        .mockResolvedValueOnce({ ...entity, revision: entity.revision + 2 });
      const first = drawer(graph, save, event);
      fireEvent.change(screen.getByDisplayValue(entity.title), { target: { value: 'B' } });
      await act(async () => {
        vi.advanceTimersByTime(610);
      });
      expect(save).toHaveBeenCalledWith({ title: 'B', expectedRevision: entity.revision });
      first.unmount();
      drawer(graph, save, event);
      fireEvent.change(screen.getByDisplayValue('B'), { target: { value: entity.title } });
      await act(async () => {
        vi.advanceTimersByTime(800);
      });
      expect(save).toHaveBeenCalledOnce();
      await act(async () => resolve({ ...entity, title: 'B', revision: entity.revision + 1 }));
      expect(screen.getByDisplayValue(entity.title)).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(610);
      });
      expect(save).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenLastCalledWith({ title: entity.title, expectedRevision: entity.revision + 1 });
    }
  );
  it.each(['title', 'dueDate'])('S05 queues an explicit clear behind %s across drawer switches', async field => {
    vi.useFakeTimers();
    const task = makeTask({ dueDate: '2027-01-31' });
    const graph = makeGraph({ tasks: [task] });
    let finish!: (value: unknown) => void;
    const save = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ revision: 3, dueDate: null });
    const first = drawer(graph, save);
    if (field === 'title') {
      fireEvent.change(screen.getByDisplayValue(task.title), { target: { value: 'new title' } });
      await act(async () => { vi.advanceTimersByTime(601); });
    } else {
      fireEvent.click(screen.getByText(/截止 .*编辑/));
      fireEvent.change(screen.getByLabelText('截止日期'), { target: { value: '2027-02-05' } });
    }
    expect(save).toHaveBeenCalledWith({ [field]: field === 'title' ? 'new title' : '2027-02-05', expectedRevision: 1 });
    first.unmount();
    drawer(makeGraph({ tasks: [makeTask({ id: 'other' })] }), save).unmount();
    drawer(graph, save);
    fireEvent.click(screen.getByText('清除'));
    expect(screen.getByText('+ 设置日期')).toBeVisible();
    expect(save).toHaveBeenCalledOnce();
    await act(async () => finish({ revision: 2, dueDate: '2027-02-05' }));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ dueDate: null, expectedRevision: 2 });
    expect(sessionStorage.getItem('sagnex:Task:' + task.id)).toBeNull();
  });
  it('S05 clamps Shanghai presets and keeps archived tasks and heads read-only for dates', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2028-01-30T17:00:00Z'));
    const save = vi.fn().mockResolvedValue({ revision: 2 });
    const first = drawer(makeGraph(), save);
    fireEvent.click(screen.getByText('+ 设置日期'));
    fireEvent.click(screen.getByText('取消'));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('+ 设置日期'));
    await act(async () => { fireEvent.click(screen.getByText('1 个月后')); });
    expect(save).toHaveBeenCalledWith({ dueDate: '2028-02-29', expectedRevision: 1 });
    first.unmount();
    for (const graph of [makeGraph({ archivedAt: now }), makeGraph({ tasks: [makeTask({ archivedAt: now })] })]) {
      const empty = drawer(graph, save);
      expect(empty.container.querySelector('.due-field')).toBeNull();
      empty.unmount();
      const dated = drawer({ ...graph, tasks: [{ ...graph.tasks[0]!, dueDate: '2028-02-29' }] }, save);
      expect(screen.getByText('截止日期 2028-02-29')).toBeVisible();
      expect(screen.queryByText('清除')).toBeNull();
      dated.unmount();
    }
    const head = drawer(makeGraph({ tasks: [makeTask({ nodeKind: 'head' })] }), save);
    expect(head.container.querySelector('.due-field')).toBeNull();
  });
  it('retains newer edits from a reopened drawer while the previous save finishes', async () => {
    vi.useFakeTimers();
    const g = makeGraph();
    let finish!: (value: unknown) => void;
    const update = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const ui = drawer(g, update);
    fireEvent.change(screen.getByDisplayValue(g.tasks[0]!.title), { target: { value: 'old' } });
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    ui.unmount();
    drawer(g, update);
    fireEvent.change(screen.getByDisplayValue('old'), { target: { value: 'newer' } });
    await act(async () => finish({ revision: 2 }));
    expect(screen.getByDisplayValue('newer')).toBeInTheDocument();
    expect(sessionStorage.getItem('sagnex:Task:' + g.tasks[0]!.id)).toContain('newer');
  });
  it('falls back to memory when storage reads, writes and removal throw', () => {
    const g = makeGraph({ tasks: [makeTask({ id: 'blocked-storage' })] });
    for (const method of ['getItem', 'setItem', 'removeItem'] as const)
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error('blocked');
      });
    const ui = drawer(g, vi.fn());
    fireEvent.change(screen.getByDisplayValue(g.tasks[0]!.title), { target: { value: 'memory draft' } });
    ui.unmount();
    drawer(g, vi.fn());
    fireEvent.change(screen.getByDisplayValue('memory draft'), { target: { value: g.tasks[0]!.title } });
    expect(screen.getByDisplayValue(g.tasks[0]!.title)).toBeInTheDocument();
    vi.restoreAllMocks();
  });
  it('offers jump and disconnect buttons for heads, prerequisites and successors', () => {
    const g = makeGraph();
    const id = g.tasks[0]!.id;
    g.tasks.push(
      makeTask({ id: 'head', title: 'Topic', nodeKind: 'head' }),
      makeTask({ id: 'before', title: 'Before' }),
      makeTask({ id: 'after', title: 'After' })
    );
    g.dependencies = [
      ['head', id],
      ['before', id],
      [id, 'after']
    ].map(([from, to], i) => ({
      id: String(i),
      sourceTaskId: from!,
      targetTaskId: to!,
      retiredAt: null,
      retirementReason: null,
      createdAt: now
    }));
    const disconnect = vi.fn();
    const { container } = drawer(g, vi.fn(), false, disconnect);
    expect(container.querySelectorAll('.dependency-chip button[type=button]')).toHaveLength(6);
    for (const title of ['Topic', 'Before', 'After'])
      fireEvent.click(screen.getByRole('button', { name: '断开依赖 ' + title }));
    expect(disconnect.mock.calls).toEqual([['0'], ['1'], ['2']]);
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

    const first = render(<TaskInspector {...commonProps} task={initialTask} />);

    // User edits ONLY description
    fireEvent.change(screen.getByDisplayValue('旧任务简介'), { target: { value: '本地新简介' } });

    first.unmount();
    const { rerender } = render(<TaskInspector {...commonProps} task={initialTask} />);
    expect(screen.getByDisplayValue('本地新简介')).toBeInTheDocument();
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
    const onUpdate = vi
      .fn()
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
    const onUpdate = vi.fn().mockRejectedValueOnce(new ApiError('Revision conflict', 409, 'REVISION_CONFLICT'));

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
    const listEventsSpy = vi
      .spyOn(api, 'listEvents')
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
    expect(listEventsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        limit: 50,
        cursor: 'rel-cursor-2'
      })
    );
  });
});
