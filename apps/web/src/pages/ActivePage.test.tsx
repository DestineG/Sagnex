import type { Comment, EventSummary, FocusWorkspace, Task } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { ActivePage } from './ActivePage';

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
    positionX: 120,
    positionY: 80,
    createdAt: now,
    updatedAt: now,
    statusChangedAt: now
  };
}

function makeEvent(overrides: Partial<EventSummary> & { id: string; title: string }): EventSummary {
  const kind = overrides.kind ?? 'project';
  return {
    description: '',
    kind,
    priority: 'medium',
    summary: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    projectExecutionStatus: kind === 'project' ? 'in_progress' : null,
    activityState: 'active',
    taskCounts: { total: 2, notStarted: 0, inProgress: 1, paused: 0, completed: 1 },
    labels: [],
    isFocused: true,
    isEventFocused: true,
    focusedTaskIds: [],
    previewFocusTaskId: null,
    previewTasks: [],
    previewDependencies: [],
    previewLatestComments: [],
    ...overrides
  };
}

function renderActivePage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ActivePage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ActivePage v10 Focus Workbench', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'listLabels').mockResolvedValue([]);
  });

  it('renders 3-tier Focus sections, governance strip, blockers, DAG toggle, and active-unfocused drawer', async () => {
    const projectEvent = makeEvent({
      id: '11111111-1111-4111-8111-111111111111',
      title: '2027 暑期实习 · 大模型推理优化',
      kind: 'project',
      priority: 'high',
      projectExecutionStatus: 'in_progress'
    });
    const projectTask = makeTask(projectEvent.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '完成 CUDA 性能案例', 'in_progress');
    projectEvent.previewFocusTaskId = projectTask.id;
    projectEvent.previewTasks = [projectTask];

    const domainEvent = makeEvent({
      id: '22222222-2222-4222-8222-222222222222',
      title: 'CUDA 算子与编译器',
      kind: 'domain',
      priority: 'medium',
      isEventFocused: false,
      focusedTaskIds: ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
    });
    const domainTask = makeTask(domainEvent.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'GPU 算子深度优化 + NCU', 'not_started');
    const prereqTask = makeTask(domainEvent.id, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', '理解 GPU 显存访问', 'in_progress');
    const domainComment: Comment = {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      eventId: null,
      taskId: domainTask.id,
      kind: 'milestone',
      content: '完成 Warp Stall Sampling 剖析',
      createdAt: now,
      eventIdAtRecord: domainEvent.id
    };

    const practiceEvent = makeEvent({
      id: '33333333-3333-4333-8333-333333333333',
      title: '英语',
      kind: 'practice',
      priority: 'medium'
    });
    const practiceTask = makeTask(practiceEvent.id, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '英语口语交流', 'in_progress');
    const practiceComment: Comment = {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      eventId: null,
      taskId: practiceTask.id,
      kind: 'note',
      content: '与 AI 进行 15 分钟英文技术交流',
      createdAt: now,
      eventIdAtRecord: practiceEvent.id
    };

    const workspace: FocusWorkspace = {
      projects: [{
        event: projectEvent,
        focusItems: [{ id: '10000000-0000-4000-8000-000000000001', eventId: projectEvent.id, taskId: null, createdAt: now }],
        tasks: [projectTask],
        latestComments: [],
        blockers: []
      }],
      domainsAndCollections: [{
        event: domainEvent,
        focusItems: [{ id: '10000000-0000-4000-8000-000000000002', eventId: null, taskId: domainTask.id, createdAt: now }],
        tasks: [domainTask],
        latestComments: [domainComment],
        blockers: [{ taskId: domainTask.id, prerequisites: [prereqTask] }]
      }],
      practices: [{
        event: practiceEvent,
        focusItems: [{ id: '10000000-0000-4000-8000-000000000003', eventId: practiceEvent.id, taskId: null, createdAt: now }],
        tasks: [practiceTask],
        latestComments: [practiceComment],
        blockers: []
      }],
      inboxEventId: '44444444-4444-4444-8444-444444444444',
      inboxPendingCount: 3,
      stalledProjectCount: 1,
      readyToArchiveProjectCount: 1,
      activeUnfocusedCount: 1
    };

    const unfocusedEvent = makeEvent({
      id: '55555555-5555-4555-8555-555555555555',
      title: '操作系统',
      kind: 'domain',
      isFocused: false,
      isEventFocused: false
    });

    vi.spyOn(api, 'getFocus').mockResolvedValue(workspace);
    vi.spyOn(api, 'listEvents').mockResolvedValue({ events: [unfocusedEvent], cursor: null });
    const setFocusSpy = vi.spyOn(api, 'setFocus').mockResolvedValue({ workspace, changed: true });

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('2027 暑期实习 · 大模型推理优化')).toBeInTheDocument());

    // Header summary counts
    expect(container.querySelector('.active-page-summary')).toHaveTextContent('阶段战役 1 · 聚焦专项 1 · 持续修炼 1');

    // Governance strip
    expect(screen.getByText(/Inbox 待分流/)).toBeInTheDocument();
    expect(screen.getByText(/卡滞\/待归档战役/)).toBeInTheDocument();
    expect(screen.getByText(/活跃未关注/)).toBeInTheDocument();

    // 3 sections present
    expect(screen.getByRole('region', { name: '阶段战役' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '聚焦专项' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '持续修炼' })).toBeInTheDocument();

    // Domain compact card shows blocker and latest comment, no progress bar
    expect(screen.getByText('GPU 算子深度优化 + NCU')).toBeInTheDocument();
    expect(screen.getByText(/阻塞：理解 GPU 显存访问/)).toBeInTheDocument();
    expect(screen.getByText('完成 Warp Stall Sampling 剖析')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '聚焦专项' }).querySelector('.progress')).toBeNull();

    // Expand DAG on domain card
    fireEvent.click(screen.getByRole('button', { name: '展开 DAG' }));
    expect(screen.getByRole('button', { name: '收起 DAG' })).toBeInTheDocument();

    // Practice strip shows latest log without progress bar
    expect(screen.getByText('与 AI 进行 15 分钟英文技术交流')).toBeInTheDocument();

    // Open active-unfocused drawer and add focus
    fireEvent.click(screen.getByRole('button', { name: /活跃未关注/ }));
    await waitFor(() => expect(screen.getByText('操作系统')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '加入关注' }));
    await waitFor(() => {
      expect(setFocusSpy).toHaveBeenCalledWith({
        target: { type: 'event', eventId: unfocusedEvent.id },
        focused: true
      });
    });
  });

  it('S05 refreshes at Shanghai midnight and on resume, with no timer after unmount', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T15:59:59.500Z'));
      const get = vi.spyOn(api, 'getFocus').mockResolvedValue({
        projects: [], domainsAndCollections: [], practices: [], inboxEventId: null, inboxPendingCount: 0,
        stalledProjectCount: 0, readyToArchiveProjectCount: 0, activeUnfocusedCount: 0,
      });
      const view = renderActivePage();
      await act(async () => { await vi.advanceTimersByTimeAsync(450); });
      expect(get).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('最近截止')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(get).toHaveBeenCalledTimes(2);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(get).toHaveBeenCalledTimes(3);
      view.unmount();
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(86401000);
      expect(get).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, 3, 4, 15, 16])('S05 shows at most three of %i dates without governance or Focus', async total => {
    vi.spyOn(api, 'getFocus').mockResolvedValue({
      projects: [], domainsAndCollections: [], practices: [], inboxEventId: null, inboxPendingCount: 0,
      stalledProjectCount: 0, readyToArchiveProjectCount: 0, activeUnfocusedCount: 0,
      upcomingDue: { total, asOfDate: '2026-12-31', overdueTotal: 0,
        items: Array.from({ length: Math.min(15,total) }, (_,i) => ({
          taskId: String(i), eventId: 'project', title: '任务' + i, eventTitle: '计划',
          status: 'not_started', dueDate: '2027-01-01', blockerCount: 0,
        })) },
    });
    const { container } = renderActivePage();
    expect(await screen.findByText('当前工作集为空')).toBeVisible();
    expect(container.querySelector('.governance-strip')).toBeNull();
    expect(container.querySelectorAll('.due-strip')).toHaveLength(total ? 1 : 0);
    expect(container.querySelectorAll('.due-row')).toHaveLength(Math.min(total, 3));
    if (total) expect(screen.getAllByText('2027-01-01')).toHaveLength(3);
    const toggle = screen.queryByRole('button', { name: /展开 .* 项/ });
    if (total <= 3) expect(toggle).toBeNull();
    else {
      fireEvent.click(toggle!);
      expect(container.querySelectorAll('.due-row')).toHaveLength(Math.min(total,15));
    }
  });

  it('shows empty guidance when no focus items exist', async () => {
    vi.spyOn(api, 'getFocus').mockResolvedValue({
      projects: [],
      domainsAndCollections: [],
      practices: [],
      inboxEventId: null,
      inboxPendingCount: 0,
      stalledProjectCount: 0,
      readyToArchiveProjectCount: 0,
      activeUnfocusedCount: 0
    });

    renderActivePage();
    await waitFor(() => expect(screen.getByText('当前工作集为空')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '前往主存全景挑选' })).toBeInTheDocument();
  });

  it('shows retryable error state when getFocus fails and supports pagination in active-unfocused drawer', async () => {
    const unfocusedPage1 = makeEvent({
      id: '66666666-6666-4666-8666-666666666666',
      title: '活跃未关注事件一',
      kind: 'domain',
      isFocused: false,
      isEventFocused: false
    });
    const unfocusedPage2 = makeEvent({
      id: '77777777-7777-4777-8777-777777777777',
      title: '活跃未关注事件二',
      kind: 'domain',
      isFocused: false,
      isEventFocused: false
    });

    vi.spyOn(api, 'getFocus')
      .mockRejectedValueOnce(new Error('服务暂时不可达'))
      .mockResolvedValueOnce({
        projects: [],
        domainsAndCollections: [],
        practices: [],
        inboxEventId: null,
        inboxPendingCount: 0,
        stalledProjectCount: 0,
        readyToArchiveProjectCount: 0,
        activeUnfocusedCount: 2
      });

    const listEventsSpy = vi.spyOn(api, 'listEvents')
      .mockResolvedValueOnce({ events: [unfocusedPage1], cursor: 'unfocused-cursor-2' })
      .mockResolvedValueOnce({ events: [unfocusedPage2], cursor: null });

    renderActivePage();

    // Must NOT show empty state when getFocus fails
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('服务暂时不可达'));
    expect(screen.queryByText('当前工作集为空')).not.toBeInTheDocument();

    // Retry recovers
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^活跃未关注/ })).toBeInTheDocument());

    // Open drawer and load page 2 via cursor
    fireEvent.click(screen.getByRole('button', { name: /^活跃未关注/ }));
    await waitFor(() => expect(screen.getByText('活跃未关注事件一')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    await waitFor(() => expect(screen.getByText('活跃未关注事件二')).toBeInTheDocument());
    expect(listEventsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      active: true,
      focused: false,
      archived: false,
      cursor: 'unfocused-cursor-2',
      limit: 50
    }));
  });
});
