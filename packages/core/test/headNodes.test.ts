import { describe, expect, it } from 'vitest';
import type { Dependency, EventRecord, FocusItem, TaskRecord } from '@sagnex/contracts';
import {
  calculateEventExecution,
  collectFocusWorkspace,
  collectHeadDescendants,
  computeReadyTasks,
  deriveHeadNodeStatus,
  hydrateDerivedTasks,
  resolveEffectivePrerequisites,
  resolveEffectiveSuccessors,
  validateTaskTransition,
} from '../src/index.js';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-12-18T00:00:00.000Z';

function makeEvent(n = 1): EventRecord {
  return {
    id: uid(n),
    title: `Event ${n}`,
    description: '',
    kind: 'project',
    priority: 'high',
    summary: null,
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    revision: 1,
  };
}

function makeTask(n: number, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: uid(n),
    eventId: uid(1),
    title: `Node ${n}`,
    description: '',
    nodeKind: 'task',
    status: 'not_started',
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    statusChangedAt: at,
    revision: 1,
    ...overrides,
  };
}

function makeDep(src: number, dst: number, retiredAt: string | null = null): Dependency {
  return {
    id: uid(src * 100 + dst),
    sourceTaskId: uid(src),
    targetTaskId: uid(dst),
    createdAt: at,
    retiredAt,
    retirementReason: null,
  };
}

describe('Sagnex v11 optional head nodes', () => {
  it('derives head status across all 6 truth-table cases and excludes head from Event counts', () => {
    const h = makeTask(10, { nodeKind: 'head', status: 'paused' });
    const a = makeTask(11, { status: 'not_started' });
    const b = makeTask(12, { status: 'not_started' });
    const deps = [makeDep(10, 11), makeDep(10, 12)];

    // 0 children -> keeps manual status
    const empty = deriveHeadNodeStatus(h, [h], []);
    expect(empty.status).toBe('paused');
    expect(empty.progress.isDerived).toBe(false);

    // All not_started -> not_started
    expect(deriveHeadNodeStatus(h, [h, a, b], deps).status).toBe('not_started');

    // Mixed completed + not_started -> in_progress with isStalled=true ("待续 1/2")
    const mixed = deriveHeadNodeStatus(h, [h, { ...a, status: 'completed' }, b], deps);
    expect(mixed.status).toBe('in_progress');
    expect(mixed.progress.isStalled).toBe(true);
    expect(mixed.progress.completed).toBe(1);
    expect(mixed.progress.total).toBe(2);

    // Any paused (no in_progress) -> paused
    expect(deriveHeadNodeStatus(h, [h, { ...a, status: 'completed' }, { ...b, status: 'paused' }], deps).status).toBe('paused');

    // Any in_progress -> in_progress (takes precedence over paused)
    const active = deriveHeadNodeStatus(h, [h, { ...a, status: 'in_progress' }, { ...b, status: 'paused' }], deps);
    expect(active.status).toBe('in_progress');
    expect(active.progress.isStalled).toBe(false);

    // All completed -> completed
    expect(deriveHeadNodeStatus(h, [h, { ...a, status: 'completed' }, { ...b, status: 'completed' }], deps).status).toBe('completed');

    // Event execution counts exclude head nodes (total=2, not 3; mixed state yields event stalled/idle!)
    const hydrated = hydrateDerivedTasks([h, { ...a, status: 'completed' }, b], deps);
    const exec = calculateEventExecution('project', hydrated);
    expect(exec.taskCounts.total).toBe(2);
    expect(exec.taskCounts.completed).toBe(1);
    expect(exec.projectExecutionStatus).toBe('stalled');
    expect(exec.activityState).toBe('idle');
  });

  it('truncates downstream collection at task -> head stage gates while traversing head -> head', () => {
    const h1 = makeTask(10, { nodeKind: 'head' });
    const a = makeTask(11, { status: 'completed' });
    const b = makeTask(12, { status: 'completed' });
    const h2 = makeTask(20, { nodeKind: 'head' });
    const c = makeTask(21, { status: 'not_started' });
    const hSub = makeTask(15, { nodeKind: 'head' });
    const subTask = makeTask(16, { status: 'completed' });

    // H1 -> A -> B -> H2 -> C, plus H1 -> HSub -> SubTask
    const tasks = [h1, a, b, h2, c, hSub, subTask];
    const deps = [
      makeDep(10, 11),
      makeDep(11, 12),
      makeDep(12, 20), // task -> head stage gate: truncates H1!
      makeDep(20, 21),
      makeDep(10, 15), // head -> head: traverses!
      makeDep(15, 16),
    ];

    const d1 = collectHeadDescendants(h1.id, tasks, deps).map(t => t.id).sort();
    expect(d1).toEqual([a.id, b.id, subTask.id].sort());
    expect(deriveHeadNodeStatus(h1, tasks, deps).status).toBe('completed');

    const d2 = collectHeadDescendants(h2.id, tasks, deps).map(t => t.id);
    expect(d2).toEqual([c.id]);
    expect(deriveHeadNodeStatus(h2, tasks, deps).status).toBe('not_started');
  });

  it('transparently passes through heads for prerequisites, successors, 409 transitions, and readyTasks', () => {
    const x = makeTask(1, { status: 'not_started' });
    const h = makeTask(10, { nodeKind: 'head' });
    const a = makeTask(11, { status: 'not_started' });
    const b = makeTask(12, { status: 'not_started' });

    // Case 1: Head -> {A, B} (no upstream task): A and B are immediately unblocked and ready!
    const tasks1 = [h, a, b];
    const deps1 = [makeDep(10, 11), makeDep(10, 12)];
    expect(resolveEffectivePrerequisites(a.id, tasks1, deps1)).toEqual([]);
    expect(validateTaskTransition(a, 'in_progress', tasks1, deps1).blockingTaskIds).toEqual([]);
    // Non-empty head refuses manual transition with HEAD_STATUS_DERIVED
    expect(() => validateTaskTransition(h, 'in_progress', tasks1, deps1)).toThrow(
      expect.objectContaining({ code: 'HEAD_STATUS_DERIVED', statusCode: 409 }),
    );
    // Ready queue excludes head and includes both A and B
    const ready1 = computeReadyTasks(tasks1, deps1, new Set([h.id, a.id, b.id])).map(t => t.id).sort();
    expect(ready1).toEqual([a.id, b.id].sort());

    // Case 2: X -> Head -> {A, B} (stage gate): X blocks A & B until completed, and completing X suggests A & B!
    const tasks2 = [x, h, a, b];
    const deps2 = [makeDep(1, 10), makeDep(10, 11), makeDep(10, 12)];
    expect(resolveEffectivePrerequisites(a.id, tasks2, deps2).map(t => t.id)).toEqual([x.id]);
    expect(() => validateTaskTransition(a, 'in_progress', tasks2, deps2)).toThrow(
      expect.objectContaining({ code: 'SOFT_DEPENDENCY_CONFIRMATION', details: { blockingTaskIds: [x.id] } }),
    );
    expect(resolveEffectiveSuccessors(x.id, tasks2, deps2).map(t => t.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('expands focused head node to its downstream normal tasks in collectFocusWorkspace', () => {
    const ev = makeEvent(1);
    const h = makeTask(10, { nodeKind: 'head' });
    const a = makeTask(11);
    const b = makeTask(12);
    const other = makeTask(13);
    const deps = [makeDep(10, 11), makeDep(10, 12)];
    const items: FocusItem[] = [{ id: uid(90), eventId: null, taskId: h.id, createdAt: at }];

    const ws = collectFocusWorkspace([ev], [h, a, b, other], items, deps);
    expect(ws.groups).toHaveLength(1);
    expect(ws.groups[0]!.tasks.map(t => t.id).sort()).toEqual([a.id, b.id].sort());
    expect(ws.taskIds.has(other.id)).toBe(false);
  });
});
