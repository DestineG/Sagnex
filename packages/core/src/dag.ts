import type { Dependency, TaskRecord } from '@sagnex/contracts';
import { DomainError } from './taskTransition.js';
import { isHeadNode, resolveEffectivePrerequisites } from './headNodes.js';

type Edge = Pick<Dependency, 'sourceTaskId' | 'targetTaskId' | 'retiredAt'>;

export function computeTopologicalLayers(taskIds: readonly string[], dependencies: readonly Edge[]): string[][] {
  const ids = new Set(taskIds), indegree = new Map([...ids].map(id => [id, 0])), outgoing = new Map<string, string[]>();
  for (const e of dependencies) {
    if (e.retiredAt != null || !ids.has(e.sourceTaskId) || !ids.has(e.targetTaskId)) continue;
    indegree.set(e.targetTaskId, indegree.get(e.targetTaskId)! + 1);
    outgoing.set(e.sourceTaskId, [...(outgoing.get(e.sourceTaskId) ?? []), e.targetTaskId]);
  }
  let ready = [...ids].filter(id => indegree.get(id) === 0).sort();
  const layers: string[][] = []; let seen = 0;
  while (ready.length) {
    layers.push(ready); seen += ready.length; const next: string[] = [];
    for (const id of ready) for (const to of outgoing.get(id) ?? []) { const n = indegree.get(to)! - 1; indegree.set(to, n); if (!n) next.push(to); }
    ready = next.sort();
  }
  if (seen !== ids.size) throw new DomainError('CYCLE_DETECTED', 'Dependency graph contains a cycle');
  return layers;
}

export function detectCycle(taskIds: readonly string[], dependencies: readonly Edge[]): boolean {
  try { computeTopologicalLayers(taskIds, dependencies); return false; } catch (e) { if (e instanceof DomainError && e.code === 'CYCLE_DETECTED') return true; throw e; }
}

/** Supply the expanded Focus task IDs; excludes head nodes and uses transparent head pass-through prerequisites. */
export function computeReadyTasks<T extends TaskRecord>(tasks: readonly T[], dependencies: readonly Edge[], focusedTaskIds: ReadonlySet<string>): T[] {
  return tasks.filter(
    t =>
      t.archivedAt == null &&
      !isHeadNode(t) &&
      t.status === 'not_started' &&
      focusedTaskIds.has(t.id) &&
      resolveEffectivePrerequisites(t.id, tasks, dependencies).every(p => p.status === 'completed'),
  );
}
