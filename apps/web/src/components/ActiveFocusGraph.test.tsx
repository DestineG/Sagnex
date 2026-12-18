import type { Dependency, Task } from '@sagnex/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ActiveFocusGraph, calculateCommentPopupPosition } from './ActiveFocusGraph';

const focus: Task = {
  id: '00000000-0000-4000-8000-000000000001',
  eventId: '00000000-0000-4000-8000-000000000002',
  title: '当前任务',
  description: '当前任务简介',
  status: 'in_progress',
  archivedAt: null,
  revision: 1,
  positionX: 280,
  positionY: 100,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  statusChangedAt: '2026-01-01T00:00:00.000Z'
};
const predecessor: Task = { ...focus, id: '00000000-0000-4000-8000-000000000003', title: '前置任务', status: 'completed', positionX: 0 };
const successor: Task = { ...focus, id: '00000000-0000-4000-8000-000000000004', title: '后续任务', status: 'paused', positionX: 560 };
const dependencies: Dependency[] = [
  { id: '00000000-0000-4000-8000-000000000005', sourceTaskId: predecessor.id, targetTaskId: focus.id, createdAt: focus.createdAt, retiredAt: null, retirementReason: null },
  { id: '00000000-0000-4000-8000-000000000006', sourceTaskId: focus.id, targetTaskId: successor.id, createdAt: focus.createdAt, retiredAt: null, retirementReason: null }
];

function luminance(hex: string) {
  const linear = (offset: number) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

describe('ActiveFocusGraph', () => {
  it('places comment panels beside the focus only when enough right-side space exists', () => {
    const roomy = calculateCommentPopupPosition(
      { left: 0, right: 600, top: 0, bottom: 238, width: 600, height: 238 },
      { left: 200, right: 356, top: 80, bottom: 158, width: 156, height: 78 }
    );
    expect(roomy).toEqual({ left: 364, top: 52, width: 220, placement: 'right' });

    const narrow = calculateCommentPopupPosition(
      { left: 0, right: 420, top: 0, bottom: 238, width: 420, height: 238 },
      { left: 132, right: 288, top: 80, bottom: 158, width: 156, height: 78 }
    );
    expect(narrow).toEqual({ left: 30, top: 52, width: 360, placement: 'sheet' });
  });

  it('renders one detailed focus and all direct neighbors', () => {
    const { container } = render(<ActiveFocusGraph tasks={[focus, predecessor, successor]} dependencies={dependencies} focusTaskId={focus.id} />);
    expect(container.querySelectorAll('.active-focus-node')).toHaveLength(1);
    expect(container.querySelectorAll('.active-compact-node')).toHaveLength(2);
    expect(container.querySelectorAll('.active-focus-edges path')).toHaveLength(2);
    expect(screen.getByText('当前任务简介')).toBeInTheDocument();
  });

  it('renders the focus title, preview and status without a date, and distinguishes crowns from side rails', () => {
    const { container, rerender } = render(<ActiveFocusGraph tasks={[focus]} dependencies={[]} focusTaskId={focus.id} />);
    const node = () => container.querySelector('.active-focus-node')!;
    expect([...node().querySelectorAll('text')].map((text) => text.textContent)).toEqual(['当前任务', '当前任务简介', '进行中']);
    expect(node().querySelector('rect[width="156"][height="78"]')).toHaveAttribute('rx', '9');
    expect(node().querySelector('rect[width="3"][height="62"]')).toHaveAttribute('pointer-events', 'none');
    expect(node().querySelector('rect[height="3.5"]')).toBeNull();

    rerender(<ActiveFocusGraph tasks={[{ ...focus, nodeKind: 'head', headProgress: null }]} dependencies={[]} focusTaskId={focus.id} />);
    expect(node().querySelector('rect[height="3.5"]')).toHaveAttribute('fill', '#137A55');
    expect(node().querySelector('rect[width="3"]')).toBeNull();

    rerender(<ActiveFocusGraph tasks={[{ ...focus, status: 'not_started' }]} dependencies={[]} focusTaskId={focus.id} />);
    expect(node().querySelector('rect[width="3"]')).toBeNull();
    expect(node().querySelector('rect[width="156"]')).toHaveAttribute('fill', '#FFFFFF');
  });

  it('opens compact and detailed tasks independently', async () => {
    const onTaskClick = vi.fn();
    const { container } = render(<ActiveFocusGraph tasks={[focus, predecessor, successor]} dependencies={dependencies} focusTaskId={focus.id} onTaskClick={onTaskClick} />);
    await userEvent.click(within(container).getByRole('button', { name: '前置任务，已完成' }));
    await userEvent.click(within(container).getByRole('button', { name: '当前任务，进行中' }));
    expect(onTaskClick).toHaveBeenNthCalledWith(1, predecessor.id);
    expect(onTaskClick).toHaveBeenNthCalledWith(2, focus.id);
  });

  it('shows the latest comments from the focus marker without opening the task', async () => {
    const onTaskClick = vi.fn();
    const { container } = render(<ActiveFocusGraph
      tasks={[focus, predecessor, successor]}
      dependencies={dependencies}
      focusTaskId={focus.id}
      latestComments={[
        { id: '00000000-0000-4000-8000-000000000010', taskId: focus.id, content: '第二条评论 👍', kind: 'note', createdAt: '2026-01-02T00:00:00.000Z' },
        { id: '00000000-0000-4000-8000-000000000011', taskId: focus.id, content: '第一条评论', kind: 'note', createdAt: '2026-01-01T00:00:00.000Z' }
      ]}
      onTaskClick={onTaskClick}
    />);
    const marker = within(container).getByRole('button', { name: `查看${focus.title}的最近评论` });
    expect(marker).not.toHaveAttribute('title');
    expect(marker).toHaveAttribute('transform', 'translate(260 83)');
    expect(marker.querySelector('.active-comment-hit')).toHaveAttribute('width', '28');
    expect(marker.querySelector('.active-comment-hit')).toHaveAttribute('height', '28');
    expect(marker.querySelector('.active-comment-icon-dots')).toBeInTheDocument();
    expect(marker.querySelector('.active-comment-dot')).not.toBeInTheDocument();
    expect(container.querySelector('foreignObject')).not.toBeInTheDocument();
    await userEvent.hover(marker);
    expect(screen.getByRole('dialog', { name: '最近评论' })).toHaveTextContent('第二条评论 👍');
    expect(screen.getByRole('button', { name: '添加评论' })).toBeInTheDocument();
    await userEvent.click(marker);
    expect(onTaskClick).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '最近评论' })).toHaveTextContent('第一条评论');
    await userEvent.click(screen.getByRole('button', { name: '关闭评论' }));
  });

  it('offers a detail link when the focus task has no comments', async () => {
    const onTaskClick = vi.fn();
    const { container } = render(<ActiveFocusGraph tasks={[focus]} dependencies={[]} focusTaskId={focus.id} onTaskClick={onTaskClick} />);
    await userEvent.click(within(container).getByRole('button', { name: `查看${focus.title}的评论` }));
    const dialog = screen.getByRole('dialog', { name: '最近评论' });
    await userEvent.click(within(dialog).getByRole('button', { name: '添加评论' }));
    expect(onTaskClick).toHaveBeenCalledWith(focus.id);
  });

  it('cycles through running and paused tasks without opening the event', async () => {
    const onTaskClick = vi.fn();
    const cardClick = vi.fn();
    const { container } = render(<div onClick={cardClick}><ActiveFocusGraph tasks={[focus, predecessor, successor]} dependencies={dependencies} focusTaskId={focus.id} onTaskClick={onTaskClick} /></div>);

    await userEvent.click(within(container).getByRole('button', { name: '下一个活跃任务' }));
    expect(within(container).getByText('后续任务')).toBeInTheDocument();
    expect(container.querySelector('.active-focus-node')).toHaveAttribute('aria-label', '后续任务，已暂停');
    expect(container.querySelector('.active-focus-layer-current')).toHaveClass('active-focus-enter-next');
    expect(container.querySelector('.active-focus-layer-outgoing')).toHaveClass('active-focus-exit-next');
    expect(within(container).getByRole('button', { name: '下一个活跃任务' })).toBeDisabled();
    expect(onTaskClick).not.toHaveBeenCalled();
    expect(cardClick).not.toHaveBeenCalled();

    fireEvent.animationEnd(container.querySelector('.active-focus-layer-outgoing')!);
    await userEvent.click(within(container).getByRole('button', { name: '下一个活跃任务' }));
    expect(container.querySelector('.active-focus-node')).toHaveAttribute('aria-label', '当前任务，进行中');
    fireEvent.animationEnd(container.querySelector('.active-focus-layer-outgoing')!);
    await userEvent.click(within(container).getByRole('button', { name: '上一个活跃任务' }));
    expect(container.querySelector('.active-focus-node')).toHaveAttribute('aria-label', '后续任务，已暂停');
    expect(container.querySelector('.active-focus-layer-current')).toHaveClass('active-focus-enter-previous');
  });

  it('selects a task from the position dots and hides controls for a single active task', async () => {
    const { container, rerender } = render(<ActiveFocusGraph tasks={[focus, predecessor, successor]} dependencies={dependencies} focusTaskId={focus.id} />);
    await userEvent.click(within(container).getByRole('button', { name: '查看活跃任务 2：后续任务' }));
    expect(container.querySelector('.active-focus-node')).toHaveAttribute('aria-label', '后续任务，已暂停');
    fireEvent.animationEnd(container.querySelector('.active-focus-layer-outgoing')!);

    rerender(<ActiveFocusGraph tasks={[focus, predecessor]} dependencies={dependencies.slice(0, 1)} focusTaskId={focus.id} />);
    expect(within(container).queryByRole('button', { name: '下一个活跃任务' })).not.toBeInTheDocument();
    expect(container.querySelector('.active-carousel-dots')).not.toBeInTheDocument();
  });

  it('keeps long carousel indicators compact', () => {
    const activeTasks = Array.from({ length: 9 }, (_, index): Task => ({
      ...focus,
      id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`,
      title: `活跃任务 ${index + 1}`,
      statusChangedAt: `2026-01-${String(10 - index).padStart(2, '0')}T00:00:00.000Z`
    }));
    const { container } = render(<ActiveFocusGraph tasks={activeTasks} dependencies={[]} focusTaskId={activeTasks[0]!.id} />);
    expect(container.querySelectorAll('.active-carousel-dot')).toHaveLength(5);
    expect(container.querySelectorAll('.active-carousel-more')).toHaveLength(1);
  });

  it('opens the event from blank canvas space without changing node navigation', async () => {
    const onCanvasClick = vi.fn();
    const onTaskClick = vi.fn();
    const { container } = render(<ActiveFocusGraph tasks={[focus, predecessor, successor]} dependencies={dependencies} focusTaskId={focus.id} onCanvasClick={onCanvasClick} onTaskClick={onTaskClick} />);

    fireEvent.click(container.querySelector('.active-focus-graph-svg')!);
    expect(onCanvasClick).toHaveBeenCalledOnce();
    await userEvent.click(within(container).getByRole('button', { name: '当前任务，进行中' }));
    expect(onTaskClick).toHaveBeenCalledWith(focus.id);
    expect(onCanvasClick).toHaveBeenCalledOnce();
  });

  it.each(['default', 'paused'] as const)('keeps edges, arrows and idle outlines at 3:1 on the %s canvas', (tone) => {
    const { container } = render(
      <ActiveFocusGraph
        tasks={[focus, { ...successor, status: 'not_started' }]}
        dependencies={dependencies}
        focusTaskId={focus.id}
        tone={tone}
      />
    );
    const background = luminance(container.querySelector('svg > rect')!.getAttribute('fill')!);
    const outline = container.querySelector('.active-compact-node rect')!.getAttribute('stroke')!;
    expect(outline).toBe('#778C80');
    const edge = container.querySelector('.active-focus-edges path')!.getAttribute('stroke')!;
    const arrow = container.querySelector('marker path')!.getAttribute('fill')!;
    expect(arrow).toBe(edge);
    for (const color of [edge, arrow, outline]) {
      const foreground = luminance(color);
      const ratio = (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
      expect(ratio).toBeGreaterThanOrEqual(3);
    }
  });

  it('switches canvas and dot tones for paused cards without altering node interactions', async () => {
    const onTaskClick = vi.fn();
    const { container, rerender } = render(
      <ActiveFocusGraph tasks={[focus, predecessor, successor]} dependencies={dependencies} focusTaskId={focus.id} onTaskClick={onTaskClick} />
    );

    const defaultGraph = container.querySelector('.active-focus-graph');
    expect(defaultGraph).toHaveClass('tone-default');
    expect(container.querySelector('svg > rect')).toHaveAttribute('fill', '#F4F7F5');
    expect(container.querySelector('pattern circle')).toHaveAttribute('fill', '#CFE0D7');

    rerender(
      <ActiveFocusGraph tasks={[predecessor, successor]} dependencies={[]} focusTaskId={successor.id} tone="paused" onTaskClick={onTaskClick} />
    );

    const pausedGraph = container.querySelector('.active-focus-graph');
    expect(pausedGraph).toHaveClass('tone-paused');
    expect(container.querySelector('svg > rect')).toHaveAttribute('fill', '#F9F5EE');
    expect(container.querySelector('pattern circle')).toHaveAttribute('fill', '#DDD5C7');
    expect(container.querySelector('.active-focus-node')).toHaveAttribute('aria-label', '后续任务，已暂停');

    await userEvent.click(within(container).getByRole('button', { name: '后续任务，已暂停' }));
    expect(onTaskClick).toHaveBeenCalledWith(successor.id);
  });
});
