import type { Dependency, HeadProgress, TaskNodeKind, TaskRecord, TaskStatus } from '@sagnex/contracts';

type Edge = Pick<Dependency, 'sourceTaskId' | 'targetTaskId' | 'retiredAt'>;
type NodeLike = Pick<TaskRecord, 'id' | 'status' | 'archivedAt' | 'statusChangedAt'> & {
  nodeKind?: TaskNodeKind;
};

export function isHeadNode(task: { nodeKind?: TaskNodeKind }): boolean {
  return (task.nodeKind ?? 'task') === 'head';
}

/**
 * Collect unique live normal tasks downstream of a head node.
 * Traversal rules (Stage-Gate Truncation):
 * - head -> task | head: continue
 * - task -> task: continue
 * - task -> head: STOP (stage gate into next phase, not containment!)
 */
export function collectHeadDescendants<T extends NodeLike>(
  headId: string,
  tasks: readonly T[],
  dependencies: readonly Edge[],
): T[] {
  const live = new Map<string, T>();
  for (const t of tasks) {
    if (t.archivedAt == null) live.set(t.id, t);
  }
  const outgoing = new Map<string, string[]>();
  for (const e of dependencies) {
    if (e.retiredAt != null) continue;
    if (!live.has(e.targetTaskId)) continue;
    if (e.sourceTaskId !== headId && !live.has(e.sourceTaskId)) continue;
    const list = outgoing.get(e.sourceTaskId);
    if (list) list.push(e.targetTaskId);
    else outgoing.set(e.sourceTaskId, [e.targetTaskId]);
  }

  const visited = new Set<string>([headId]);
  const queue: string[] = [headId];
  const collected: T[] = [];
  const collectedIds = new Set<string>();

  while (queue.length > 0) {
    const curId = queue.shift()!;
    const curNode = live.get(curId);
    const curIsHead = curId === headId ? true : curNode ? isHeadNode(curNode) : false;

    for (const nextId of outgoing.get(curId) ?? []) {
      const nextNode = live.get(nextId);
      if (!nextNode) continue;
      // Stage-Gate Truncation: task -> head stops traversal!
      if (!curIsHead && isHeadNode(nextNode)) continue;

      if (!isHeadNode(nextNode) && !collectedIds.has(nextId)) {
        collectedIds.add(nextId);
        collected.push(nextNode);
      }
      if (!visited.has(nextId)) {
        visited.add(nextId);
        queue.push(nextId);
      }
    }
  }

  return collected;
}

/**
 * Unified effective prerequisite resolution (reverse BFS):
 * - Encounter live normal `task`: collect and STOP along that branch.
 * - Encounter live unarchived `head`: transparent pass-through (continue upstream).
 * - Encounter archived node: STOP.
 */
export function resolveEffectivePrerequisites<T extends NodeLike>(
  taskId: string,
  tasks: readonly T[],
  dependencies: readonly Edge[],
): T[] {
  const live = new Map<string, T>();
  for (const t of tasks) {
    if (t.archivedAt == null) live.set(t.id, t);
  }

  const incoming = new Map<string, string[]>();
  for (const e of dependencies) {
    if (e.retiredAt != null) continue;
    if (!live.has(e.sourceTaskId)) continue;
    if (e.targetTaskId !== taskId && !live.has(e.targetTaskId)) continue;
    const list = incoming.get(e.targetTaskId);
    if (list) list.push(e.sourceTaskId);
    else incoming.set(e.targetTaskId, [e.sourceTaskId]);
  }

  const visitedHeads = new Set<string>();
  const queue: string[] = [taskId];
  const prereqIds = new Set<string>();
  const prereqs: T[] = [];

  while (queue.length > 0) {
    const curId = queue.shift()!;
    for (const srcId of incoming.get(curId) ?? []) {
      const src = live.get(srcId);
      if (!src) continue;
      if (isHeadNode(src)) {
        if (!visitedHeads.has(srcId)) {
          visitedHeads.add(srcId);
          queue.push(srcId);
        }
      } else if (!prereqIds.has(srcId)) {
        prereqIds.add(srcId);
        prereqs.push(src);
      }
    }
  }

  return prereqs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Unified effective successor resolution (forward BFS):
 * - Encounter live normal `task`: collect and STOP along that branch.
 * - Encounter live unarchived `head`: transparent pass-through (continue downstream).
 */
export function resolveEffectiveSuccessors<T extends NodeLike>(
  taskId: string,
  tasks: readonly T[],
  dependencies: readonly Edge[],
): T[] {
  const live = new Map<string, T>();
  for (const t of tasks) {
    if (t.archivedAt == null) live.set(t.id, t);
  }

  const outgoing = new Map<string, string[]>();
  for (const e of dependencies) {
    if (e.retiredAt != null) continue;
    if (!live.has(e.targetTaskId)) continue;
    if (e.sourceTaskId !== taskId && !live.has(e.sourceTaskId)) continue;
    const list = outgoing.get(e.sourceTaskId);
    if (list) list.push(e.targetTaskId);
    else outgoing.set(e.sourceTaskId, [e.targetTaskId]);
  }

  const visitedHeads = new Set<string>();
  const queue: string[] = [taskId];
  const succIds = new Set<string>();
  const succs: T[] = [];

  while (queue.length > 0) {
    const curId = queue.shift()!;
    for (const dstId of outgoing.get(curId) ?? []) {
      const dst = live.get(dstId);
      if (!dst) continue;
      if (isHeadNode(dst)) {
        if (!visitedHeads.has(dstId)) {
          visitedHeads.add(dstId);
          queue.push(dstId);
        }
      } else if (!succIds.has(dstId)) {
        succIds.add(dstId);
        succs.push(dst);
      }
    }
  }

  return succs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function deriveHeadNodeStatus<T extends NodeLike>(
  head: T,
  tasks: readonly T[],
  dependencies: readonly Edge[],
): { status: TaskStatus; statusChangedAt: string; progress: HeadProgress } {
  const descendants = collectHeadDescendants(head.id, tasks, dependencies);
  let notStarted = 0;
  let inProgress = 0;
  let paused = 0;
  let completed = 0;
  let latestChangedAt = head.statusChangedAt;

  for (const t of descendants) {
    if (t.status === 'not_started') notStarted++;
    else if (t.status === 'in_progress') inProgress++;
    else if (t.status === 'paused') paused++;
    else if (t.status === 'completed') completed++;
    if (t.statusChangedAt > latestChangedAt) latestChangedAt = t.statusChangedAt;
  }

  const total = descendants.length;
  if (total === 0) {
    return {
      status: head.status,
      statusChangedAt: head.statusChangedAt,
      progress: {
        total: 0,
        notStarted: 0,
        inProgress: 0,
        paused: 0,
        completed: 0,
        isDerived: false,
        isStalled: false,
      },
    };
  }

  let status: TaskStatus;
  let isStalled = false;
  if (completed === total) {
    status = 'completed';
  } else if (inProgress > 0) {
    status = 'in_progress';
  } else if (paused > 0) {
    status = 'paused';
  } else if (completed > 0) {
    // Mixed completed + not_started -> derived in_progress with isStalled=true ("待续 1/3")
    status = 'in_progress';
    isStalled = true;
  } else {
    status = 'not_started';
  }

  return {
    status,
    statusChangedAt: latestChangedAt,
    progress: {
      total,
      notStarted,
      inProgress,
      paused,
      completed,
      isDerived: true,
      isStalled,
    },
  };
}

export function hydrateDerivedTasks<
  T extends NodeLike & { storedStatus?: TaskStatus; headProgress?: HeadProgress | null },
>(tasks: readonly T[], dependencies: readonly Edge[]): T[] {
  return tasks.map((t) => {
    if (!isHeadNode(t) || t.archivedAt != null) {
      return {
        ...t,
        nodeKind: t.nodeKind ?? 'task',
        headProgress: null,
      };
    }
    const derived = deriveHeadNodeStatus(t, tasks, dependencies);
    return {
      ...t,
      nodeKind: 'head',
      storedStatus: t.status,
      status: derived.status,
      statusChangedAt: derived.statusChangedAt,
      headProgress: derived.progress,
    };
  });
}
