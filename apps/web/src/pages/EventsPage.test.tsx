import type { EventSummary } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { EventsPage } from './EventsPage';

const now = '2026-12-17T10:00:00.000Z';

function makeEvent(overrides: Partial<EventSummary> & { id: string; title: string; kind: EventSummary['kind'] }): EventSummary {
  return {
    description: '',
    priority: 'medium',
    summary: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    projectExecutionStatus: overrides.kind === 'project' ? 'in_progress' : null,
    activityState: 'active',
    taskCounts: { total: 4, notStarted: 2, inProgress: 1, paused: 0, completed: 1 },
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

function renderEventsPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/memory']}>
        <EventsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('EventsPage (主存全景) kind tabs and focus toggles', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'listLabels').mockResolvedValue([]);
  });

  it('delegates EventKind/focus filters to server query, hides progress bars on non-projects, and toggles focus pin', async () => {
    const events: EventSummary[] = [
      makeEvent({ id: '11111111-1111-4111-8111-111111111111', title: 'VLM 台风课题', kind: 'project', priority: 'high', isFocused: true }),
      makeEvent({ id: '22222222-2222-4222-8222-222222222222', title: 'CUDA 算子与编译器', kind: 'domain', isFocused: false }),
      makeEvent({ id: '33333333-3333-4333-8333-333333333333', title: '课题组报销', kind: 'collection', activityState: 'idle', isFocused: false })
    ];

    const listEventsSpy = vi.spyOn(api, 'listEvents').mockImplementation(async (query) => {
      const filtered = events.filter((event) => {
        if (query?.kind && event.kind !== query.kind) return false;
        if (query?.focused && !event.isFocused) return false;
        if (query?.active && event.activityState !== 'active') return false;
        if (query?.priority && event.priority !== query.priority) return false;
        if (query?.search && !event.title.includes(query.search)) return false;
        return true;
      });
      return { events: filtered, cursor: null };
    });
    const setFocusSpy = vi.spyOn(api, 'setFocus').mockResolvedValue({
      workspace: {
        projects: [], domainsAndCollections: [], practices: [],
        inboxEventId: null, inboxPendingCount: 0, stalledProjectCount: 0, readyToArchiveProjectCount: 0, activeUnfocusedCount: 0
      },
      changed: true
    });

    const { container } = renderEventsPage();
    await waitFor(() => expect(screen.getByText('VLM 台风课题')).toBeInTheDocument());

    // Only project tile has a progress bar
    expect(container.querySelectorAll('.event-tile.kind-project .progress')).toHaveLength(1);
    expect(container.querySelectorAll('.event-tile.kind-domain .progress')).toHaveLength(0);
    expect(container.querySelectorAll('.event-tile.kind-collection .progress')).toHaveLength(0);

    // Filter to 能力领域 tab -> triggers server-side kind=domain query
    fireEvent.click(screen.getByRole('tab', { name: '能力领域' }));
    await waitFor(() => expect(listEventsSpy).toHaveBeenCalledWith(expect.objectContaining({
      archived: false,
      kind: 'domain',
      preview: true,
      limit: 50
    })));
    await waitFor(() => expect(screen.queryByText('VLM 台风课题')).not.toBeInTheDocument());
    expect(screen.getByText('CUDA 算子与编译器')).toBeInTheDocument();
    expect(screen.queryByText('课题组报销')).not.toBeInTheDocument();

    // One-click Focus toggle
    fireEvent.click(screen.getByRole('button', { name: '加入关注：CUDA 算子与编译器' }));
    await waitFor(() => {
      expect(setFocusSpy).toHaveBeenCalledWith({
        target: { type: 'event', eventId: '22222222-2222-4222-8222-222222222222' },
        focused: true
      });
    });

    // Switch back to 全部 and test 仅已关注 filter -> triggers server-side focused=true query
    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    fireEvent.click(screen.getByRole('button', { name: '仅已关注' }));
    await waitFor(() => expect(listEventsSpy).toHaveBeenCalledWith(expect.objectContaining({
      archived: false,
      focused: true,
      preview: true,
      limit: 50
    })));
    await waitFor(() => expect(screen.queryByText('CUDA 算子与编译器')).not.toBeInTheDocument());
    expect(screen.getByText('VLM 台风课题')).toBeInTheDocument();
  });

  it('supports cursor pagination (加载更多) and displays retryable error state on fetch failure', async () => {
    const page1 = makeEvent({ id: '44444444-4444-4444-8444-444444444444', title: '第一页战役', kind: 'project' });
    const page2 = makeEvent({ id: '55555555-5555-4555-8555-555555555555', title: '第二页战役', kind: 'project' });

    const listEventsSpy = vi.spyOn(api, 'listEvents')
      .mockRejectedValueOnce(new Error('网络暂时不可用'))
      .mockResolvedValueOnce({ events: [page1], cursor: 'next-cursor-2' })
      .mockResolvedValueOnce({ events: [page2], cursor: null });

    renderEventsPage();

    // Error state instead of misleading empty state
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('网络暂时不可用'));
    expect(screen.queryByText('没有符合条件的事件')).not.toBeInTheDocument();

    // Retry loads page 1
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await waitFor(() => expect(screen.getByText('第一页战役')).toBeInTheDocument());

    // Load page 2 via cursor
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    await waitFor(() => expect(screen.getByText('第二页战役')).toBeInTheDocument());
    expect(listEventsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      cursor: 'next-cursor-2',
      limit: 50
    }));
  });
});
