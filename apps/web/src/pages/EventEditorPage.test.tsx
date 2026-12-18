/// <reference types="node" />
import { readFileSync } from 'node:fs';
import type { EventGraph, EventSummary, MoveTasksPreviewResult, Task } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api';
import { runBatch } from '../components/editor/batch';
import type { ReactFlowProps, Node } from '@xyflow/react';
let flow: ReactFlowProps;
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      flow = props;
      return <actual.ReactFlow {...props} />;
    }
  };
});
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

function renderEditor(
  initialEntry: string,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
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

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  function canvas() {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const id = '11111111-1111-4111-8111-111111111111';
    const tasks = ['h', 'a', 'b', 'gate', 'x'].map((key, i) => ({
      ...makeTask(id, key, key),
      positionX: i * 348,
      nodeKind: key === 'h' || key === 'gate' ? ('head' as const) : ('task' as const)
    }));
    const graph: EventGraph = {
      ...makeEventSummary(id, 'Canvas'),
      layoutMode: 'manual',
      layoutRevision: 7,
      epoch: crypto.randomUUID(),
      tasks,
      dependencies: tasks.slice(1).map((t, i) => ({
        id: 'edge' + i,
        sourceTaskId: tasks[i]!.id,
        targetTaskId: t.id,
        createdAt: now,
        retiredAt: null,
        retirementReason: null
      })),
      relations: [],
      eventComments: []
    };
    vi.spyOn(api, 'getEvent').mockResolvedValue(graph);
    return graph;
  }
  it.each(['task', 'event'])(
    'freezes %s inline revision through a refresh and keeps a rejected rename',
    async (kind) => {
      const graph = canvas();
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const conflict = new ApiError('stale', 409, 'REVISION_CONFLICT');
      const taskSave = vi.spyOn(api, 'updateTask').mockRejectedValue(conflict);
      const eventSave = vi.spyOn(api, 'updateEvent').mockRejectedValue(conflict);
      const { container } = renderEditor('/events/' + graph.id, client);
      await screen.findByText('重新排版');
      if (kind === 'task') fireEvent.doubleClick(container.querySelector('.task-node strong')!);
      const input = screen.getByLabelText(kind === 'task' ? '修改标题' : '事件标题');
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: 'my title' } });
      const newer = {
        ...graph,
        title: 'external',
        revision: 21,
        tasks: graph.tasks.map((t) => ({ ...t, title: 'new ' + t.id, revision: 15 }))
      };
      await act(async () => {
        client.setQueryData(['event', graph.id], newer);
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(input).toHaveValue('my title');
      vi.mocked(api.getEvent).mockRejectedValue(new Error('offline'));
      fireEvent.blur(input);
      await screen.findByText(/标题版本冲突/);
      await screen.findByText(/刷新失败/);
      expect(screen.getByLabelText(kind === 'task' ? '修改标题' : '事件标题')).toHaveValue('my title');
      if (kind === 'task') expect(taskSave).toHaveBeenCalledWith('h', { title: 'my title', expectedRevision: 1 });
      else expect(eventSave).toHaveBeenCalledWith(graph.id, { title: 'my title', expectedRevision: 2 });
    }
  );
  it('keeps handles mounted for archived events', async () => {
    const graph = canvas();
    graph.archivedAt = now;
    const { container } = renderEditor('/events/' + graph.id);
    await screen.findByText(/该事件已归档/);
    expect(container.querySelectorAll('.task-node .react-flow__handle')).toHaveLength(10);
    expect(container.querySelectorAll('.react-flow__handle.connectable')).toHaveLength(0);
    expect(flow.edges).toHaveLength(4);
  });
  it('offers explicit auto reflow and an active event details toggle', async () => {
    const graph = canvas();
    graph.layoutMode = 'auto';
    const action = vi
      .spyOn(api, 'layoutAction')
      .mockResolvedValue({ layoutMode: 'auto', layoutRevision: 8, epoch: graph.epoch!, positions: [], skipped: false });
    renderEditor('/events/' + graph.id);
    fireEvent.click(await screen.findByText('重新排版'));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith(
        graph.id,
        expect.objectContaining({ intent: 'reflow', expectedLayoutRevision: 7 })
      )
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '重新排版' })).toBeEnabled());
    expect(screen.queryByText('撤销')).toBeNull();
    const toggle = screen.getByRole('button', { name: '事件详情' });
    fireEvent.click(toggle);
    expect(toggle).toHaveClass('active');
    fireEvent.click(toggle);
    expect(toggle).not.toHaveClass('active');
  });
  it('keeps the selected successor button visible and usable after pointer exit', async () => {
    const graph = canvas();
    const { container } = renderEditor('/events/' + graph.id);
    await screen.findByText('重新排版');
    const measured = { width: 236, height: 96 };
    act(() => flow.onNodesChange!(flow.nodes!.map((n) => ({ id: n.id, type: 'dimensions', dimensions: measured }))));
    const card = container.querySelector('.task-node')!;
    const grow = card.querySelector<HTMLButtonElement>('.grow-task')!;
    render(<style>{readFileSync('src/styles.css', 'utf8')}</style>);
    expect(grow).not.toBeVisible();
    fireEvent.click(card.closest('.react-flow__node')!);
    await waitFor(() => expect(card).toHaveClass('selected'));
    fireEvent.mouseLeave(card);
    expect(grow).toBeVisible();
    grow.focus();
    expect(grow).toHaveFocus();
    fireEvent.click(grow);
    expect(screen.getByLabelText('后继任务标题')).toHaveFocus();
  });
  it('places the draft below occupied successors and survives failed 409 refresh', async () => {
    const graph = canvas();
    vi.spyOn(api, 'createSuccessorTask').mockRejectedValue(new ApiError('conflict', 409));
    const { container } = renderEditor('/events/' + graph.id);
    await screen.findByText('重新排版');
    vi.mocked(api.getEvent).mockRejectedValue(new Error('offline'));
    fireEvent.click(container.querySelector('.grow-task')!);
    expect(container.querySelector('.draft-card')).toHaveStyle({ left: '348px', top: '228px' });
    const input = screen.getByLabelText('后继任务标题');
    fireEvent.change(input, { target: { value: 'keep me' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText(/刷新失败/);
    expect(screen.getByLabelText('后继任务标题')).toHaveValue('keep me');
  });
  it('deduplicates shared children and keeps checkbox selection separate from the list inspector', async () => {
    const g = canvas();
    g.kind = 'collection';
    g.dependencies.push({ ...g.dependencies[0]!, id: 'shared', sourceTaskId: 'h', targetTaskId: 'x' });
    const add = vi.spyOn(api, 'setFocus').mockResolvedValue({} as Awaited<ReturnType<typeof api.setFocus>>);
    const { container } = renderEditor('/events/' + g.id);
    const checkbox = await screen.findByLabelText('选择任务「x」用于批量操作');
    fireEvent.click(checkbox);
    expect(container.querySelector('.inspector')).toBeNull();
    expect(screen.getByText(/已选 1 项/)).toBeVisible();
    expect(screen.getByRole('button', { name: '恢复' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '加入 Focus' }));
    const result = await screen.findByText(/成功 1/);
    expect(result.closest('.canvas-error')).toBeNull();
    expect(add).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('x'));
    expect(container.querySelector('.inspector')).toBeVisible();
  });
  it('disables actions with no eligible selection and warns before retiring dependencies', async () => {
    const graph = canvas();
    graph.kind = 'collection';
    graph.tasks.forEach((t) => {
      t.nodeKind = 'task';
    });
    graph.tasks[0]!.archivedAt = now;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { container } = renderEditor('/events/' + graph.id);
    fireEvent.click(await screen.findByRole('button', { name: '事件操作' }));
    fireEvent.click(screen.getByText(/显示归档任务/));
    fireEvent.click(screen.getByLabelText('选择任务「h」用于批量操作'));
    const tools = container.querySelector('.batch-tools')!;
    const button = (text: string) => Array.from(tools.querySelectorAll('button')).find((b) => b.textContent === text)!;
    for (const label of ['归档', '迁移', '开始', '暂停', '完成']) expect(button(label)).toBeDisabled();
    expect(button('恢复')).toBeEnabled();
    fireEvent.click(screen.getByLabelText('选择任务「a」用于批量操作'));
    expect(screen.getByLabelText('挂到头节点')).toBeDisabled();
    fireEvent.click(button('归档'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('归档1 项？将退回关联依赖并移除 Focus 关注'));
    expect(container.querySelector('.inspector')).toBeNull();
  });
  it('stops on an uncertain write and verifies the original request before continuing', async () => {
    const graph = canvas();
    const send = vi
      .spyOn(api, 'archiveTask')
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValue(graph.tasks[0]!);
    const report = await runBatch(graph, ['h', 'a'], 'archive');
    expect(send).toHaveBeenCalledOnce();
    expect(report.items).toMatchObject([
      { title: 'h', status: '待核验', reason: 'network down' },
      { title: 'a', status: '未执行' }
    ]);
    graph.tasks[0]!.revision = 100;
    const verified = await report.retry!();
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(send.mock.calls[2]![0]).toBe('a');
    expect(verified.summary).toContain('成功 2');
  });
  it('keeps dimensions and viewport through head, task, pane, Shift selection and stale group drag', async () => {
    const graph = canvas();
    const action = vi.spyOn(api, 'layoutAction').mockRejectedValue(new ApiError('stale', 409, 'REVISION_CONFLICT'));
    const { container } = renderEditor('/events/' + graph.id);
    await screen.findByText('重新排版');
    const measured = { width: 236, height: 96 };
    act(() => flow.onNodesChange!(flow.nodes!.map((n) => ({ id: n.id, type: 'dimensions', dimensions: measured }))));
    const viewport = container.querySelector('.react-flow__viewport')!;
    const before = viewport.getAttribute('style');
    const check = () => {
      expect(flow.nodes).toHaveLength(5);
      expect(flow.edges).toHaveLength(4);
      for (const n of flow.nodes!) expect(n.measured).toEqual(measured);
      expect(viewport.getAttribute('style')).toEqual(before);
    };
    for (const id of ['h', 'a', 'gate', 'b']) {
      fireEvent.click(container.querySelector('[data-id="' + id + '"]')!);
      check();
    }
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    check();
    expect(flow.selectionKeyCode).toBe('Shift');
    act(() => flow.onNodesChange!(['h', 'a'].map((id) => ({ id, type: 'select', selected: true }))));
    expect(screen.getByText(/已选 2 项/)).toBeInTheDocument();
    expect(container.querySelector('.inspector')).toBeNull();
    const selected = flow.nodes!.filter((n) => n.selected);
    const moved: Node[] = selected.map((n) => ({ ...n, position: { x: n.position.x + 30, y: 20 } }));
    const e = new MouseEvent('mousemove');
    act(() => flow.onNodeDragStart!(e, selected[0]!, selected));
    act(() =>
      flow.onNodesChange!(moved.map((n) => ({ type: 'position', id: n.id, position: n.position, dragging: false })))
    );
    act(() => flow.onNodeDragStop!(e, moved[0]!, moved));
    await screen.findByText(/布局已被其他操作更新/);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(graph.id, {
      intent: 'drag',
      epoch: graph.epoch,
      expectedLayoutRevision: 7,
      positions: [
        { taskId: 'h', x: 30, y: 20 },
        { taskId: 'a', x: 378, y: 20 }
      ]
    });
    expect(flow.nodes!.slice(0, 2).map((n) => n.position.x)).toEqual([0, 348]);
    check();
  });
  it('isolates successor drafts, protects composition and retries identical requests until the title changes', async () => {
    const graph = canvas();
    const create = vi
      .spyOn(api, 'createSuccessorTask')
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValue(new ApiError('retry', 409, 'REVISION_CONFLICT'));
    const update = vi.spyOn(api, 'updateTask').mockResolvedValue(graph.tasks[0]!);
    const { container } = renderEditor('/events/' + graph.id);
    await screen.findByText('重新排版');
    fireEvent.click(container.querySelector('.grow-task')!);
    const input = await screen.findByLabelText('后继任务标题');
    expect(flow.nodes).toHaveLength(5);
    fireEvent.change(input, { target: { value: 'next' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(create).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('offline');
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('retry');
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(input).toHaveValue('next');
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'));
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'));
    expect(create.mock.calls[2]![2]).not.toEqual(create.mock.calls[0]![2]);
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.doubleClick(container.querySelector('.task-node strong')!);
    const title = screen.getByLabelText('修改标题');
    fireEvent.change(title, { target: { value: 'renamed' } });
    fireEvent.keyDown(title, { key: 'Enter', isComposing: true });
    expect(update).not.toHaveBeenCalled();
    fireEvent.keyDown(title, { key: 'Enter' });
    await waitFor(() => expect(update).toHaveBeenCalledWith('h', { title: 'renamed', expectedRevision: 1 }));
  });
  it('sends successor idempotency keys as HTTP headers', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetcher);
    await api.createSuccessorTask('a', { title: 'next', description: '', expectedRevision: 1 }, 'draft-key');
    expect(fetcher.mock.calls[0]![1].headers.get('Idempotency-Key')).toBe('draft-key');
  });
  it('shares Ctrl selection with list checkboxes and clears on empty canvas', async () => {
    const graph = canvas();
    const { container } = renderEditor('/events/' + graph.id);
    await screen.findByText('重新排版');
    fireEvent.click(container.querySelector('[data-id="h"]')!);
    fireEvent.click(container.querySelector('[data-id="a"]')!, { ctrlKey: true });
    expect(screen.getByText(/已选 2 项/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '列表' }));
    expect(screen.getByLabelText('选择任务「a」用于批量操作')).toBeChecked();
    fireEvent.click(screen.getByRole('tab', { name: '画布' }));
    fireEvent.click(container.querySelector('.react-flow__pane')!);
    expect(screen.queryByText(/已选 2 项/)).toBeNull();
  });
  it('stops archive on stale CAS and restores only archived rows', async () => {
    const g = canvas();
    g.tasks[1]!.archivedAt = now;
    const request = vi
      .spyOn(api, 'archiveTask')
      .mockResolvedValue(g.tasks[0]!)
      .mockResolvedValueOnce(g.tasks[0]!)
      .mockRejectedValueOnce(new ApiError('stale', 409, 'REVISION_CONFLICT'));
    expect((await runBatch(g, ['h', 'a', 'b', 'x'], 'archive')).summary).toBe('成功 1 / 跳过 1 / 失败 1 / 未执行 1');
    expect((await runBatch(g, ['h', 'a'], 'restore')).summary).toContain('成功 1 / 跳过 1');
    expect(request).toHaveBeenLastCalledWith('a', { archived: false, expectedRevision: 1 }, expect.any(String));
    expect(new Set(request.mock.calls.map((c) => c[2])).size).toBe(3);
  });
  it('transitions topologically, confirms blockers with fresh keys and skips derived heads', async () => {
    const g = canvas();
    g.tasks[0]!.headProgress = { isDerived: true } as Task['headProgress'];
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const send = vi
      .spyOn(api, 'transitionTask')
      .mockRejectedValueOnce(new ApiError('blocked', 409, 'SOFT_DEPENDENCY_CONFIRMATION'))
      .mockResolvedValue({ focusRemoved: true, suggestedNextTasks: [g.tasks[4]!] } as Awaited<
        ReturnType<typeof api.transitionTask>
      >);
    const result = await runBatch(g, ['b', 'a', 'h'], 'completed');
    expect(result.summary).toContain('成功 2 / 跳过 1');
    expect(result.suggestions).toHaveLength(1);
    expect(send.mock.calls.map((c) => [c[0], c[1].confirmSoftDependencies])).toEqual([
      ['a', false],
      ['a', true],
      ['b', false]
    ]);
    expect(send.mock.calls[0]![2]).not.toEqual(send.mock.calls[1]![2]);
  });
  it('skips duplicate and cyclic links, advances event CAS and focuses individual tasks', async () => {
    const g = canvas();
    const link = vi
      .spyOn(api, 'createDependency')
      .mockResolvedValueOnce(g.dependencies[0]!)
      .mockRejectedValueOnce(new ApiError('cycle', 409, 'CYCLE_DETECTED'))
      .mockRejectedValueOnce(new ApiError('duplicate', 409, 'CONFLICT'));
    expect((await runBatch(g, ['h', 'a', 'b', 'gate', 'x'], 'attach', 'h')).summary).toContain('成功 1 / 跳过 4');
    expect(link.mock.calls.map((c) => c[1].expectedRevision)).toEqual([2, 3, 3]);
    const add = vi.spyOn(api, 'setFocus').mockResolvedValue({} as Awaited<ReturnType<typeof api.setFocus>>);
    const remove = vi.spyOn(api, 'removeFocus').mockResolvedValue({} as Awaited<ReturnType<typeof api.removeFocus>>);
    await runBatch(g, ['a', 'b'], 'focus');
    g.focusedTaskIds = ['a', 'b'];
    await runBatch(g, ['a', 'b'], 'unfocus');
    expect(add).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls.map((c) => c[0])).toEqual(
      ['a', 'b'].map((taskId) => ({ target: { type: 'task', taskId } }))
    );
  });
  it('focuses only the selected head topic and stops before a task-to-head stage gate', async () => {
    const graph = canvas();
    const { container } = renderEditor('/events/' + graph.id + '?task=h');
    await screen.findByText('重新排版');
    await waitFor(() => expect(container.querySelector('[data-topic="h"] rect')).toHaveAttribute('width', '972'));
    expect(container.querySelector('[data-topic="gate"] rect')).toHaveAttribute('width', '624');
    expect(flow.edges!.find((e) => e.source === 'h')!.style?.opacity).toBe(1);
    expect(flow.edges!.find((e) => e.target === 'gate')!.style?.opacity).toBe(0.25);
    expect(container.querySelector('#topic-dot-green circle')).toHaveAttribute('r', '3.2');
  });
  it.each([true, false])('reflows a manual canvas and allows five seconds to undo (restore %s)', async (restore) => {
    const graph = canvas();
    const positions = graph.tasks.map((t) => ({ taskId: t.id, x: t.positionX, y: t.positionY }));
    const action = vi
      .spyOn(api, 'layoutAction')
      .mockResolvedValueOnce({
        positions: positions.map((p) => ({ ...p, y: 0 })),
        layoutMode: 'auto',
        layoutRevision: 8,
        epoch: graph.epoch!,
        skipped: false
      })
      .mockResolvedValueOnce({
        positions,
        layoutMode: 'manual',
        layoutRevision: 9,
        epoch: graph.epoch!,
        skipped: false
      });
    renderEditor('/events/' + graph.id);
    const button = await screen.findByText('重新排版');
    expect(screen.getByText(/已固定手工位置/)).toBeInTheDocument();
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(button);
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(action).toHaveBeenCalledWith(graph.id, {
      intent: 'reflow',
      force: true,
      expectedLayoutRevision: 7,
      epoch: graph.epoch
    });
    expect(screen.getByText('自动排版中')).toHaveAttribute('title', '结构变化自动整理；拖动卡片可固定手工位置');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4997);
    });
    const undo = screen.getByText('撤销');
    await act(async () => {
      if (restore) fireEvent.click(undo);
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(screen.queryByText('撤销')).toBeNull();
    if (restore) {
      expect(action).toHaveBeenLastCalledWith(graph.id, {
        intent: 'restore',
        expectedLayoutRevision: 8,
        epoch: graph.epoch,
        positions
      });
      expect(screen.getByText(/已固定手工位置/)).toBeInTheDocument();
    } else expect(action).toHaveBeenCalledOnce();
  });
  it('refreshes conflicting layouts without retrying stale coordinates', async () => {
    const graph = canvas();
    const action = vi.spyOn(api, 'layoutAction').mockRejectedValue(new ApiError('Conflict', 409));
    renderEditor('/events/' + graph.id);
    fireEvent.click(await screen.findByText('重新排版'));
    expect(await screen.findByText(/布局已被其他操作更新/)).toBeInTheDocument();
    expect(action).toHaveBeenCalledOnce();
    expect(api.getEvent).toHaveBeenCalledTimes(2);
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
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          sourceTaskId: taskA.id,
          targetTaskId: taskB.id,
          createdAt: now,
          retiredAt: null,
          retirementReason: null
        }
      ],
      relations: [],
      eventComments: []
    };

    const previewResult: MoveTasksPreviewResult = {
      sourceEventId: sourceId,
      targetEventId: targetId,
      tasks: [taskA],
      retainedDependencies: [],
      boundaryDependencies: [
        {
          dependency: graph.dependencies[0]!,
          sourceTask: taskA,
          targetTask: taskB
        }
      ],
      sourceRevision: 2,
      targetRevision: 3,
      offset: { x: 260, y: 0 },
      layouts: [{ taskId: taskA.id, x: 340, y: 80 }],
      planHash: 'abc123planhash'
    };

    vi.spyOn(api, 'getEvent').mockResolvedValue(graph);
    vi.spyOn(api, 'listEvents').mockResolvedValue({
      events: [
        makeEventSummary(sourceId, '课题组报销', 'collection'),
        makeEventSummary(targetId, 'Someday', 'collection')
      ],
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
        projects: [],
        domainsAndCollections: [],
        practices: [],
        inboxEventId: null,
        inboxPendingCount: 0,
        stalledProjectCount: 0,
        readyToArchiveProjectCount: 0,
        activeUnfocusedCount: 0
      },
      changed: true
    });

    renderEditor(`/events/${sourceId}`);
    await waitFor(() => expect(screen.getByRole('region', { name: '任务清单视图' })).toBeInTheDocument());

    // Collection defaults to list tab selected
    expect(screen.getByRole('tab', { name: '列表' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('AUTODL 报销')).toBeInTheDocument();

    // Complete focused task -> non-blocking successor Focus banner appears
    fireEvent.click(screen.getByRole('button', { name: '完成任务：AUTODL 报销' }));
    await waitFor(() =>
      expect(transitionSpy).toHaveBeenCalledWith(taskA.id, {
        toStatus: 'completed',
        confirmSoftDependencies: false,
        comment: '',
        expectedRevision: 1
      })
    );
    await waitFor(() => expect(screen.getByRole('status', { name: '后继任务关注推荐' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '加入关注：快递报销' }));
    await waitFor(() =>
      expect(setFocusSpy).toHaveBeenCalledWith({
        target: { type: 'task', taskId: taskB.id },
        focused: true
      })
    );

    // Batch select task and open MoveTasksDialog
    fireEvent.click(screen.getByLabelText('选择任务「AUTODL 报销」用于批量操作'));
    fireEvent.click(screen.getByRole('button', { name: '迁移' }));

    await waitFor(() => expect(screen.getByRole('option', { name: /Someday/ })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('选择目标事件'), { target: { value: targetId } });

    await waitFor(() =>
      expect(previewSpy).toHaveBeenCalledWith({
        sourceEventId: sourceId,
        targetEventId: targetId,
        taskIds: [taskA.id]
      })
    );

    // Confirm submit button disabled until boundary retirement checkbox checked
    const confirmBtn = screen.getByRole('button', { name: '确认迁移' });
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /我确认将上述 1 条边界依赖标记为退役留痕/ }));
    expect(confirmBtn).not.toBeDisabled();

    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith({
        sourceEventId: sourceId,
        targetEventId: targetId,
        taskIds: [taskA.id],
        planHash: 'abc123planhash',
        expectedSourceRevision: 2,
        expectedTargetRevision: 3,
        retireDependencyIds: [graph.dependencies[0]!.id],
        retirementReason: '跨事件无损迁移，边界依赖退役留痕'
      })
    );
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
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          sourceTaskId: taskA.id,
          targetTaskId: taskB.id,
          createdAt: now,
          retiredAt: null,
          retirementReason: null
        }
      ],
      relations: [],
      eventComments: []
    };

    const previewA: MoveTasksPreviewResult = {
      sourceEventId: sourceId,
      targetEventId: targetAId,
      tasks: [taskA],
      retainedDependencies: [],
      boundaryDependencies: [
        {
          dependency: graph.dependencies[0]!,
          sourceTask: taskA,
          targetTask: taskB
        }
      ],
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
    const deferredA = new Promise<MoveTasksPreviewResult>((resolve) => {
      resolveA = resolve;
    });
    const deferredB = new Promise<MoveTasksPreviewResult>((resolve) => {
      resolveB = resolve;
    });

    vi.spyOn(api, 'getEvent').mockResolvedValue(graph);
    const listEventsSpy = vi
      .spyOn(api, 'listEvents')
      .mockResolvedValueOnce({
        events: [
          makeEventSummary(sourceId, '源事件', 'collection'),
          makeEventSummary(targetAId, '慢响应目标 A', 'project')
        ],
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
    fireEvent.click(screen.getByLabelText('选择任务「待迁任务」用于批量操作'));
    fireEvent.click(screen.getByRole('button', { name: '迁移' }));

    // Page 1 loaded -> load page 2 via cursor
    await waitFor(() => expect(screen.getByRole('option', { name: /慢响应目标 A/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '加载更多目标事件' }));
    await waitFor(() => expect(screen.getByRole('option', { name: /快响应目标 B/ })).toBeInTheDocument());
    expect(listEventsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        archived: false,
        limit: 50,
        cursor: 'move-page-2'
      })
    );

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
    await waitFor(() =>
      expect(applySpy).toHaveBeenCalledWith({
        sourceEventId: sourceId,
        targetEventId: targetBId,
        taskIds: [taskA.id],
        planHash: 'fresh-hash-B',
        expectedSourceRevision: 2,
        expectedTargetRevision: 20,
        retireDependencyIds: []
      })
    );

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['task-redirect'] });
  });
});
