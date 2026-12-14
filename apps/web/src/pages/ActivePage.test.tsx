import type { EventSummary, Task } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { ActivePage } from './ActivePage';

const now = '2026-12-14T10:00:00.000Z';

function makeTask(eventId: string, id: string, status: Task['status']): Task {
  return {
    id,
    eventId,
    title: status === 'paused' ? '暂停任务' : '推进任务',
    description: '',
    status,
    positionX: 120,
    positionY: 80,
    createdAt: now,
    updatedAt: now,
    statusChangedAt: now
  };
}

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

describe('ActivePage unified grid, status, and priority visuals', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'listLabels').mockResolvedValue([]);
  });

  it('renders a single active grid in backend order with status classes, footer indicators, tone wiring, summary counts, and priority badges', async () => {
    const runningTask = makeTask('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'in_progress');
    const pausedTask = makeTask('33333333-3333-4333-8333-333333333333', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'paused');

    vi.spyOn(api, 'listEvents').mockResolvedValue([
      makeEvent({
        id: '11111111-1111-4111-8111-111111111111',
        title: '高优进行中',
        status: 'in_progress',
        priority: 'high',
        previewFocusTaskId: runningTask.id,
        previewTasks: [runningTask]
      }),
      makeEvent({
        id: '22222222-2222-4222-8222-222222222222',
        title: '普通进行中',
        status: 'in_progress',
        priority: 'medium'
      }),
      makeEvent({
        id: '33333333-3333-4333-8333-333333333333',
        title: '低优暂停中',
        status: 'paused',
        priority: 'low',
        previewFocusTaskId: pausedTask.id,
        previewTasks: [pausedTask]
      })
    ]);

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('高优进行中')).toBeInTheDocument());

    // Single continuous grid without vertical group sections or group headers
    expect(container.querySelectorAll('.active-grid')).toHaveLength(1);
    expect(container.querySelectorAll('.active-group')).toHaveLength(0);
    expect(container.querySelectorAll('.active-group-head')).toHaveLength(0);

    // Lightweight summary count appears in both page header and snapshot heading
    expect(container.querySelector('.active-page-summary')).toHaveTextContent('进行中 2 · 已暂停 1');
    expect(container.querySelector('.snapshot-heading-summary')).toHaveTextContent('进行中 2 · 已暂停 1');

    // High priority has badge and priority-high class; medium is silent; low has badge
    expect(screen.getByLabelText('高优先级')).toBeInTheDocument();
    expect(screen.getByLabelText('低优先级')).toBeInTheDocument();
    expect(screen.queryByLabelText('中优先级')).not.toBeInTheDocument();

    const cards = Array.from(container.querySelectorAll('.event-card'));
    expect(cards).toHaveLength(3);
    expect(cards.map((card) => card.querySelector('h2')?.textContent)).toEqual(['高优进行中', '普通进行中', '低优暂停中']);

    expect(cards[0]!.className).toContain('status-in_progress');
    expect(cards[0]!.className).toContain('priority-high');
    expect(cards[1]!.className).toContain('status-in_progress');
    expect(cards[1]!.className).toContain('priority-medium');
    expect(cards[2]!.className).toContain('status-paused');
    expect(cards[2]!.className).toContain('priority-low');

    // Graph tone syncs with event status
    expect(cards[0]!.querySelector('.active-focus-graph')?.className).toContain('tone-default');
    expect(cards[2]!.querySelector('.active-focus-graph')?.className).toContain('tone-paused');

    // Footer shows explicit status anchor on the left and "更新于 ..." timestamp on the right
    expect(cards[0]!.querySelector('.event-card-status')).toHaveTextContent('进行中');
    expect(cards[0]!.querySelector('.event-card-status')?.className).toContain('status-in_progress');
    expect(cards[2]!.querySelector('.event-card-status')).toHaveTextContent('已暂停');
    expect(cards[2]!.querySelector('.event-card-status')?.className).toContain('status-paused');
    cards.forEach((card) => {
      expect(card.querySelector('.event-card-foot time')?.textContent).toMatch(/^更新于 /);
    });
    expect(screen.queryByText('最近更新')).not.toBeInTheDocument();
  });

  it('omits zero segments from summary counts when only one status exists', async () => {
    vi.spyOn(api, 'listEvents').mockResolvedValue([
      makeEvent({ id: '11111111-1111-4111-8111-111111111111', title: '唯一进行中', status: 'in_progress', priority: 'medium' })
    ]);

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('唯一进行中')).toBeInTheDocument());
    expect(container.querySelector('.active-page-summary')).toHaveTextContent('进行中 1');
    expect(container.querySelector('.active-page-summary')?.textContent).not.toContain('已暂停');
    expect(container.querySelector('.snapshot-heading-summary')).toHaveTextContent('进行中 1');
    expect(container.querySelector('.event-card-status')).toHaveTextContent('进行中');
  });

  it('shows paused status summary and footer badge when all active events are paused', async () => {
    vi.spyOn(api, 'listEvents').mockResolvedValue([
      makeEvent({ id: '33333333-3333-4333-8333-333333333333', title: '唯一暂停中', status: 'paused', priority: 'high' })
    ]);

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('唯一暂停中')).toBeInTheDocument());
    expect(container.querySelector('.active-page-summary')).toHaveTextContent('已暂停 1');
    expect(container.querySelector('.active-page-summary')?.textContent).not.toContain('进行中');
    expect(container.querySelector('.snapshot-heading-summary')).toHaveTextContent('已暂停 1');
    expect(container.querySelector('.event-card')?.className).toContain('status-paused');
    expect(container.querySelector('.event-card-status')).toHaveTextContent('已暂停');
  });

  it('hides summary counts when there are no active events', async () => {
    vi.spyOn(api, 'listEvents').mockResolvedValue([]);

    const { container } = renderActivePage();
    await waitFor(() => expect(screen.getByText('没有活跃事件')).toBeInTheDocument());
    expect(container.querySelector('.active-page-summary')).toBeNull();
  });
});
