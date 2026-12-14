import type { Dependency, EventSummary, Task } from '@sagnex/contracts';
import { describe, expect, it } from 'vitest';
import { CliError } from './config.js';
import {
  computeDagreLayout,
  computeReadyTasks,
  computeTopologicalLayers,
  detectCycle,
  FLOW_NODE_HEIGHT,
  FLOW_NODE_WIDTH
} from './graph.js';
import { matchEvents, matchTasks } from './resolver.js';

const now = '2026-12-08T10:00:00.000Z';

function makeTask(id: string, title: string, status: Task['status'], eventId = '11111111-1111-4111-8111-111111111111'): Task {
  return {
    id,
    eventId,
    title,
    description: '',
    status,
    positionX: 0,
    positionY: 0,
    createdAt: now,
    updatedAt: now,
    statusChangedAt: now
  };
}

function makeEvent(id: string, title: string): EventSummary {
  return {
    id,
    title,
    description: '',
    priority: 'medium',
    status: 'in_progress',
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    completedTasks: 0,
    inProgressTasks: 1,
    pausedTasks: 0,
    totalTasks: 1,
    labels: [],
    previewFocusTaskId: null,
    previewTasks: [],
    previewDependencies: [],
    previewLatestComments: []
  };
}

describe('graph utilities', () => {
  it('detects cycles including self-loops and passes valid DAGs', () => {
    expect(detectCycle(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']])).toBeNull();
    expect(detectCycle(['a', 'b'], [['a', 'a']])).toEqual(['a', 'a']);
    expect(detectCycle(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'a']])).toEqual(['a', 'b', 'c']);
  });

  it('computes Dagre LR layout with distinct non-overlapping positions', () => {
    const pos = computeDagreLayout(['t1', 't2', 't3'], [['t1', 't2'], ['t1', 't3']]);
    const p1 = pos.get('t1')!;
    const p2 = pos.get('t2')!;
    const p3 = pos.get('t3')!;
    expect(p2.x).toBeGreaterThan(p1.x);
    expect(p3.x).toBeGreaterThan(p1.x);
    expect(p2.y).not.toBe(p3.y);
  });

  it('packs multiple disconnected components into a widescreen 2D grid with zero overlap', () => {
    const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
    const edges: Array<[string, string]> = [
      ['k0', 'k1'],
      ['k1', 'k2'],
      ['k3', 'k4'],
      ['k5', 'k6']
    ];
    const pos = computeDagreLayout(keys, edges);
    const list = Array.from(pos.values());
    expect(list).toHaveLength(12);

    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!;
        const b = list[j]!;
        const overlaps =
          a.x < b.x + FLOW_NODE_WIDTH &&
          a.x + FLOW_NODE_WIDTH > b.x &&
          a.y < b.y + FLOW_NODE_HEIGHT &&
          a.y + FLOW_NODE_HEIGHT > b.y;
        expect(overlaps).toBe(false);
      }
    }

    const width = Math.max(...list.map((p) => p.x + FLOW_NODE_WIDTH)) - Math.min(...list.map((p) => p.x));
    const height = Math.max(...list.map((p) => p.y + FLOW_NODE_HEIGHT)) - Math.min(...list.map((p) => p.y));
    expect(width).toBeGreaterThan(height);
  });

  it('computes Ready Queue and topological layers accurately', () => {
    const t1 = makeTask('00000000-0000-4000-8000-000000000001', '前置已完成', 'completed');
    const t2 = makeTask('00000000-0000-4000-8000-000000000002', '可立即开始', 'not_started');
    const t3 = makeTask('00000000-0000-4000-8000-000000000003', '被阻塞任务', 'not_started');
    const t4 = makeTask('00000000-0000-4000-8000-000000000004', '独立无前置', 'not_started');
    const deps: Dependency[] = [
      { id: 'd1', eventId: t1.eventId, sourceTaskId: t1.id, targetTaskId: t2.id, createdAt: now },
      { id: 'd2', eventId: t1.eventId, sourceTaskId: t2.id, targetTaskId: t3.id, createdAt: now }
    ];

    const ready = computeReadyTasks([t1, t2, t3, t4], deps);
    expect(ready.map((t) => t.title)).toEqual(['可立即开始', '独立无前置']);

    const layers = computeTopologicalLayers([t1, t2, t3, t4], deps);
    expect(layers).toHaveLength(3);
    expect(layers[0]!.map((t) => t.id)).toEqual([t1.id, t4.id]);
    expect(layers[1]!.map((t) => t.id)).toEqual([t2.id]);
    expect(layers[2]!.map((t) => t.id)).toEqual([t3.id]);
  });
});

describe('resolver', () => {
  const ev1 = makeEvent('aaaaaaaa-1111-4111-8111-111111111111', '论文写作');
  const ev2 = makeEvent('aaaaabbb-2222-4222-8222-222222222222', '论文投稿');

  it('resolves by full UUID, unique short prefix, exact title, and rejects ambiguity', () => {
    expect(matchEvents([ev1, ev2], ev1.id).id).toBe(ev1.id);
    expect(matchEvents([ev1, ev2], 'aaaaaa').id).toBe(ev1.id);
    expect(matchEvents([ev1, ev2], '论文投稿').id).toBe(ev2.id);

    // Ambiguous short prefix
    expect(() => matchEvents([ev1, ev2], 'aaaa')).toThrowError(CliError);
    // Ambiguous substring
    try {
      matchEvents([ev1, ev2], '论文');
      expect.unreachable('should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe('AMBIGUOUS_EVENT');
    }
  });

  it('resolves tasks and rejects ambiguous matches without guessing', () => {
    const t1 = makeTask('11111111-0000-4000-8000-000000000001', '写初稿', 'not_started', ev1.id);
    const t2 = makeTask('22222222-0000-4000-8000-000000000002', '改初稿', 'in_progress', ev2.id);
    const entries = [
      { task: t1, event: ev1 },
      { task: t2, event: ev2 }
    ];

    expect(matchTasks(entries, '11111111').task.id).toBe(t1.id);
    expect(matchTasks(entries, '写初稿').task.id).toBe(t1.id);
    expect(() => matchTasks(entries, '初稿')).toThrowError(CliError);
  });
});
