import type { TaskDetail } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { TaskRedirectPage } from './TaskRedirectPage';

const now = '2026-12-17T10:00:00.000Z';

function DestinationEcho() {
  const location = useLocation();
  return <div data-testid="dest">{location.pathname}{location.search}</div>;
}

describe('TaskRedirectPage (/tasks/:taskId)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves current task eventId and redirects to /events/:eventId?task=:taskId', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const taskId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const detail: TaskDetail = {
      task: {
        id: taskId,
        eventId,
        title: '移动后的任务',
        description: '',
        status: 'in_progress',
        archivedAt: null,
        revision: 2,
        positionX: 0,
        positionY: 0,
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now
      },
      event: {
        id: eventId,
        title: '目标战役',
        description: '',
        kind: 'project',
        priority: 'high',
        summary: null,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        revision: 2,
        projectExecutionStatus: 'in_progress',
        activityState: 'active',
        taskCounts: { total: 1, notStarted: 0, inProgress: 1, paused: 0, completed: 0 },
        labels: [],
        isFocused: true,
        isEventFocused: true,
        focusedTaskIds: [],
        previewFocusTaskId: taskId,
        previewTasks: [],
        previewDependencies: [],
        previewLatestComments: []
      },
      comments: [],
      stateChanges: [],
      moves: []
    };

    vi.spyOn(api, 'getTask').mockResolvedValue(detail);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/tasks/${taskId}`]}>
          <Routes>
            <Route path="/tasks/:taskId" element={<TaskRedirectPage />} />
            <Route path="/events/:eventId" element={<DestinationEcho />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('dest')).toHaveTextContent(`/events/${eventId}?task=${taskId}`);
    });
  });

  it('waits for fresh getTask refetch instead of redirecting to stale cached eventId after a task move', async () => {
    const oldEventId = '11111111-1111-4111-8111-111111111111';
    const newEventId = '22222222-2222-4222-8222-222222222222';
    const taskId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    const makeDetail = (eventId: string, title: string): TaskDetail => ({
      task: {
        id: taskId,
        eventId,
        title: '被迁移的任务',
        description: '',
        status: 'in_progress',
        archivedAt: null,
        revision: 3,
        positionX: 0,
        positionY: 0,
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now
      },
      event: {
        id: eventId,
        title,
        description: '',
        kind: 'project',
        priority: 'high',
        summary: null,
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
        previewFocusTaskId: taskId,
        previewTasks: [],
        previewDependencies: [],
        previewLatestComments: []
      },
      comments: [],
      stateChanges: [],
      moves: []
    });

    let resolveFresh!: (detail: TaskDetail) => void;
    const deferredFresh = new Promise<TaskDetail>((resolve) => { resolveFresh = resolve; });
    vi.spyOn(api, 'getTask').mockReturnValue(deferredFresh);

    // Seed stale cache pointing to oldEventId
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['task-redirect', taskId], makeDetail(oldEventId, '旧事件'));

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/tasks/${taskId}`]}>
          <Routes>
            <Route path="/tasks/:taskId" element={<TaskRedirectPage />} />
            <Route path="/events/:eventId" element={<DestinationEcho />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Must wait while refetching, NOT jump to oldEventId
    expect(screen.getByText('正在定位任务所属事件...')).toBeInTheDocument();
    expect(screen.queryByTestId('dest')).not.toBeInTheDocument();

    resolveFresh(makeDetail(newEventId, '新目标事件'));

    await waitFor(() => {
      expect(screen.getByTestId('dest')).toHaveTextContent(`/events/${newEventId}?task=${taskId}`);
    });
  });

  it('shows error recovery UI instead of redirecting when stale cache refetch fails', async () => {
    const oldEventId = '11111111-1111-4111-8111-111111111111';
    const taskId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    vi.spyOn(api, 'getTask').mockRejectedValue(new Error('任务不存在'));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['task-redirect', taskId], {
      task: {
        id: taskId,
        eventId: oldEventId,
        title: '已删除任务',
        description: '',
        status: 'not_started',
        archivedAt: null,
        revision: 1,
        positionX: 0,
        positionY: 0,
        createdAt: now,
        updatedAt: now,
        statusChangedAt: now
      },
      event: {
        id: oldEventId,
        title: '旧事件',
        description: '',
        kind: 'project',
        priority: 'medium',
        summary: null,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        revision: 1,
        projectExecutionStatus: 'not_started',
        activityState: 'idle',
        taskCounts: { total: 1, notStarted: 1, inProgress: 0, paused: 0, completed: 0 },
        labels: [],
        isFocused: false,
        isEventFocused: false,
        focusedTaskIds: [],
        previewFocusTaskId: null,
        previewTasks: [],
        previewDependencies: [],
        previewLatestComments: []
      },
      comments: [],
      stateChanges: [],
      moves: []
    });

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/tasks/${taskId}`]}>
          <Routes>
            <Route path="/tasks/:taskId" element={<TaskRedirectPage />} />
            <Route path="/events/:eventId" element={<DestinationEcho />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByText('无法找到该任务')).toBeInTheDocument());
    expect(screen.queryByTestId('dest')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
