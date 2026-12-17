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
});
