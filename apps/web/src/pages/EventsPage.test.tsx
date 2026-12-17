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

  it('filters by EventKind tabs, hides progress bars on non-projects, and toggles focus pin', async () => {
    const events: EventSummary[] = [
      makeEvent({ id: '11111111-1111-4111-8111-111111111111', title: 'VLM 台风课题', kind: 'project', priority: 'high', isFocused: true }),
      makeEvent({ id: '22222222-2222-4222-8222-222222222222', title: 'CUDA 算子与编译器', kind: 'domain', isFocused: false }),
      makeEvent({ id: '33333333-3333-4333-8333-333333333333', title: '课题组报销', kind: 'collection', activityState: 'idle', isFocused: false })
    ];

    vi.spyOn(api, 'listEvents').mockResolvedValue({ events, cursor: null });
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

    // Filter to 能力领域 tab
    fireEvent.click(screen.getByRole('tab', { name: '能力领域' }));
    expect(screen.getByText('CUDA 算子与编译器')).toBeInTheDocument();
    expect(screen.queryByText('VLM 台风课题')).not.toBeInTheDocument();
    expect(screen.queryByText('课题组报销')).not.toBeInTheDocument();

    // One-click Focus toggle
    fireEvent.click(screen.getByRole('button', { name: '加入关注：CUDA 算子与编译器' }));
    await waitFor(() => {
      expect(setFocusSpy).toHaveBeenCalledWith({
        target: { type: 'event', eventId: '22222222-2222-4222-8222-222222222222' },
        focused: true
      });
    });

    // Switch back to 全部 and test 仅已关注 filter
    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    fireEvent.click(screen.getByRole('button', { name: '仅已关注' }));
    expect(screen.getByText('VLM 台风课题')).toBeInTheDocument();
    expect(screen.queryByText('CUDA 算子与编译器')).not.toBeInTheDocument();
  });
});
