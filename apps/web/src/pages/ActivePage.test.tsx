import type { EventSummary } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { ActivePage } from './ActivePage';

const now = '2026-12-14T10:00:00.000Z';

function makeEvent(overrides: Partial<EventSummary> & { id: string; title: string; status: EventSummary['status'] }): EventSummary {
  return {
    description: '',
    priority: 'medium',
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    completedTasks: 0,
    inProgressTasks: overrides.status === 'in_progress' ? 1 : 0,
    pausedTasks: overrides.status === 'paused' ? 1 : 0,
    totalTasks: 1,
    labels: [],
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

describe('ActivePage grouping and priority visuals', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'listLabels').mockResolvedValue([]);
  });

  it('renders separate 进行中 and 已暂停 sections when both exist and displays priority badges appropriately', async () => {
    vi.spyOn(api, 'listEvents').mockResolvedValue([
      makeEvent({ id: '11111111-1111-4111-8111-111111111111', title: '高优进行中', status: 'in_progress', priority: 'high' }),
      makeEvent({ id: '22222222-2222-4222-8222-222222222222', title: '普通进行中', status: 'in_progress', priority: 'medium' }),
      makeEvent({ id: '33333333-3333-4333-8333-333333333333', title: '低优暂停中', status: 'paused', priority: 'low' })
    ]);

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('高优进行中')).toBeInTheDocument());

    // Both group headers appear in order: 进行中 before 已暂停
    const headers = Array.from(container.querySelectorAll('.active-group-head h2')).map((el) => el.textContent);
    expect(headers).toEqual(['进行中', '已暂停']);

    // High priority has badge and priority-high class; medium is silent; low has badge
    expect(screen.getByLabelText('高优先级')).toBeInTheDocument();
    expect(screen.getByLabelText('低优先级')).toBeInTheDocument();
    expect(screen.queryByLabelText('中优先级')).not.toBeInTheDocument();

    const cards = Array.from(container.querySelectorAll('.event-card'));
    expect(cards).toHaveLength(3);
    expect(cards[0]!.className).toContain('priority-high');
    expect(cards[1]!.className).toContain('priority-medium');
    expect(cards[2]!.className).toContain('priority-low');
  });

  it('omits group headers when only one status group is present', async () => {
    vi.spyOn(api, 'listEvents').mockResolvedValue([
      makeEvent({ id: '11111111-1111-4111-8111-111111111111', title: '唯一进行中', status: 'in_progress', priority: 'medium' })
    ]);

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('唯一进行中')).toBeInTheDocument());
    expect(container.querySelectorAll('.active-group-head')).toHaveLength(0);
  });
});
