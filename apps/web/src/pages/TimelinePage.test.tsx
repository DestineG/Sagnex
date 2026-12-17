import type { EventSummary, ReviewDigestResponse, TimelineResponse } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { TimelinePage } from './TimelinePage';

const now = '2026-12-17T10:00:00.000Z';

function makeSummary(overrides: Partial<EventSummary> & { id: string; title: string }): EventSummary {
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
    activityState: 'idle',
    taskCounts: { total: 4, notStarted: 0, inProgress: 0, paused: 0, completed: 4 },
    labels: [],
    isFocused: false,
    isEventFocused: false,
    focusedTaskIds: [],
    previewFocusTaskId: null,
    previewTasks: [],
    previewDependencies: [],
    previewLatestComments: [],
    ...overrides
  };
}

function renderTimeline(initialEntry = '/timeline') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <TimelinePage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('TimelinePage dual tabs (周期复盘 & 人生时间轴)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Review digest diagnostics, completed tasks, decisions, moves and switches to Life Timeline yearbook', async () => {
    const reviewData: ReviewDigestResponse = {
      since: '2026-12-10T10:00:00.000Z',
      until: now,
      cursor: null,
      referencedEvents: [
        { id: '11111111-1111-4111-8111-111111111111', title: '2027 暑期实习', kind: 'project', priority: 'high', archivedAt: null },
        { id: '22222222-2222-4222-8222-222222222222', title: '课题组横向', kind: 'project', priority: 'medium', archivedAt: null },
        { id: '33333333-3333-4333-8333-333333333333', title: 'VLM 台风课题', kind: 'project', priority: 'high', archivedAt: null }
      ],
      referencedTasks: [
        { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', eventId: '11111111-1111-4111-8111-111111111111', title: 'NCU 性能分析实战', status: 'completed', archivedAt: null },
        { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', eventId: '33333333-3333-4333-8333-333333333333', title: '台风多模态数据集', status: 'in_progress', archivedAt: null }
      ],
      completedTasks: [{
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        eventId: '11111111-1111-4111-8111-111111111111',
        title: 'NCU 性能分析实战',
        description: '',
        status: 'completed',
        archivedAt: null,
        revision: 2,
        positionX: 0,
        positionY: 0,
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now
      }],
      comments: [{
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        eventId: '11111111-1111-4111-8111-111111111111',
        taskId: null,
        kind: 'decision',
        content: '确定聚焦推理引擎与 GPU 性能优化方向',
        createdAt: now,
        eventIdAtRecord: null
      }],
      stateChanges: [],
      moves: [{
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        taskId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        fromEventId: '22222222-2222-4222-8222-222222222222',
        toEventId: '33333333-3333-4333-8333-333333333333',
        movedAt: now,
        operationKey: null
      }],
      readyToArchiveProjects: [
        makeSummary({ id: '44444444-4444-4444-8444-444444444444', title: '全球降雨数据集标注', projectExecutionStatus: 'completed' })
      ],
      stalledProjects: [
        makeSummary({ id: '55555555-5555-4555-8555-555555555555', title: 'ml-colab 架构优化', projectExecutionStatus: 'stalled', taskCounts: { total: 3, notStarted: 2, inProgress: 0, paused: 0, completed: 1 } })
      ]
    };

    const timelineData: TimelineResponse = {
      since: '2025-01-01T00:00:00.000Z',
      until: now,
      cursor: null,
      referencedEvents: [],
      referencedTasks: [],
      events: [
        makeSummary({
          id: '66666666-6666-4666-8666-666666666666',
          title: '硕士阶段实习',
          archivedAt: '2026-11-30T10:00:00.000Z',
          summary: '完成大模型推理优化核心链路，沉淀 NCU 与量化方法论。',
          taskCounts: { total: 15, notStarted: 0, inProgress: 0, paused: 0, completed: 15 }
        }),
        // Empty retired shell must be hidden in yearbook
        makeSummary({
          id: '77777777-7777-4777-8777-777777777777',
          title: '已合并旧空壳',
          archivedAt: '2026-12-01T10:00:00.000Z',
          summary: null,
          taskCounts: { total: 0, notStarted: 0, inProgress: 0, paused: 0, completed: 0 }
        })
      ],
      comments: [{
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        eventId: '66666666-6666-4666-8666-666666666666',
        taskId: null,
        kind: 'milestone',
        content: '成功上线首批优化算子，吞吐提升 35%',
        createdAt: '2026-11-20T10:00:00.000Z',
        eventIdAtRecord: null
      }],
      stateChanges: [],
      moves: [],
      relations: [{
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        sourceEventId: '66666666-6666-4666-8666-666666666666',
        targetEventId: null,
        targetTaskId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        kind: 'contributes_to',
        createdAt: now,
        sourceEventTitle: '硕士阶段实习',
        targetEvent: null,
        targetTask: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          eventId: '88888888-8888-4888-8888-888888888888',
          eventTitle: 'CUDA 算子与编译器',
          title: 'NCU 性能分析实战',
          status: 'completed',
          archivedAt: null
        }
      }]
    };

    vi.spyOn(api, 'getReview').mockResolvedValue(reviewData);
    vi.spyOn(api, 'getTimeline').mockResolvedValue(timelineData);

    renderTimeline();
    await waitFor(() => expect(screen.getByText('全球降雨数据集标注')).toBeInTheDocument());

    expect(screen.getByText('ml-colab 架构优化')).toBeInTheDocument();
    expect(screen.getAllByText('确定聚焦推理引擎与 GPU 性能优化方向').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('NCU 性能分析实战')).toBeInTheDocument();
    expect(screen.getByText('台风多模态数据集')).toBeInTheDocument();
    expect(screen.getByText('课题组横向')).toBeInTheDocument();

    // Switch to 人生时间轴 tab
    fireEvent.click(screen.getByRole('tab', { name: '人生时间轴' }));
    await waitFor(() => expect(screen.getAllByText('硕士阶段实习').length).toBeGreaterThanOrEqual(2));

    expect(screen.getByText(/完成大模型推理优化核心链路/)).toBeInTheDocument();
    expect(screen.getByText(/反哺：CUDA 算子与编译器 · NCU 性能分析实战/)).toBeInTheDocument();
    expect(screen.getByText('成功上线首批优化算子，吞吐提升 35%')).toBeInTheDocument();
    expect(screen.queryByText('已合并旧空壳')).not.toBeInTheDocument();
  });

  it('supports cursor pagination and retryable error recovery on Review and Timeline tabs', async () => {
    const reviewPage1: ReviewDigestResponse = {
      since: '2026-12-10T10:00:00.000Z',
      until: now,
      cursor: 'rev-cursor-2',
      referencedEvents: [],
      referencedTasks: [],
      completedTasks: [],
      comments: [{
        id: '11111111-1111-4111-8111-111111111111',
        eventId: '99999999-9999-4999-8999-999999999999',
        taskId: null,
        kind: 'decision',
        content: '第一页关键决策',
        createdAt: now,
        eventIdAtRecord: null
      }],
      stateChanges: [],
      moves: [],
      readyToArchiveProjects: [],
      stalledProjects: []
    };
    const reviewPage2: ReviewDigestResponse = {
      ...reviewPage1,
      cursor: null,
      comments: [{
        id: '22222222-2222-4222-8222-222222222222',
        eventId: '99999999-9999-4999-8999-999999999999',
        taskId: null,
        kind: 'milestone',
        content: '第二页里程碑',
        createdAt: '2026-12-11T10:00:00.000Z',
        eventIdAtRecord: null
      }]
    };

    const timelinePage1: TimelineResponse = {
      since: '2025-01-01T00:00:00.000Z',
      until: now,
      cursor: 'tl-cursor-2',
      referencedEvents: [],
      referencedTasks: [],
      events: [makeSummary({
        id: '33333333-3333-4333-8333-333333333333',
        title: '第一页结项战役',
        archivedAt: '2026-11-30T10:00:00.000Z',
        summary: '第一页复盘总结'
      })],
      comments: [],
      stateChanges: [],
      moves: [],
      relations: []
    };
    const timelinePage2: TimelineResponse = {
      ...timelinePage1,
      cursor: null,
      events: [makeSummary({
        id: '44444444-4444-4444-8444-444444444444',
        title: '第二页更早战役',
        archivedAt: '2025-10-15T10:00:00.000Z',
        summary: '更早阶段的沉淀'
      })]
    };

    const reviewSpy = vi.spyOn(api, 'getReview')
      .mockRejectedValueOnce(new Error('复盘接口异常'))
      .mockResolvedValueOnce(reviewPage1)
      .mockResolvedValueOnce(reviewPage2);
    const timelineSpy = vi.spyOn(api, 'getTimeline')
      .mockResolvedValueOnce(timelinePage1)
      .mockResolvedValueOnce(timelinePage2);

    renderTimeline();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('复盘接口异常'));

    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await waitFor(() => expect(screen.getAllByText('第一页关键决策').length).toBeGreaterThanOrEqual(1));

    fireEvent.click(screen.getByRole('button', { name: '加载更多复盘记录' }));
    await waitFor(() => expect(screen.getAllByText('第二页里程碑').length).toBeGreaterThanOrEqual(1));
    expect(reviewSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      cursor: 'rev-cursor-2',
      limit: 50
    }));

    fireEvent.click(screen.getByRole('tab', { name: '人生时间轴' }));
    await waitFor(() => expect(screen.getByText('第一页结项战役')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '加载更早记录' }));
    await waitFor(() => expect(screen.getByText('第二页更早战役')).toBeInTheDocument());
    expect(timelineSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      cursor: 'tl-cursor-2',
      limit: 50
    }));
  });
});
