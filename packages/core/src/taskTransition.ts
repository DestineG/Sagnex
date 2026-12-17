import type { ApiErrorCode, Dependency, TaskRecord, TaskStatus } from '@sagnex/contracts';
export class DomainError extends Error {
  constructor(public readonly code: ApiErrorCode, message: string, public readonly details: Record<string, unknown> = {}, public readonly statusCode = 409) { super(message); this.name = 'DomainError'; }
}
const allowed: Record<TaskStatus, readonly TaskStatus[]> = { not_started: ['in_progress', 'completed'], in_progress: ['paused', 'completed'], paused: ['in_progress', 'completed'], completed: ['in_progress'] };
export function validateTaskTransition(task: TaskRecord, toStatus: TaskStatus, tasks: readonly TaskRecord[], dependencies: readonly Dependency[], confirmSoftDependencies = false): { noOp: boolean; blockingTaskIds: string[] } {
  if (task.archivedAt !== null) throw new DomainError('ARCHIVED_ENTITY', 'Archived task cannot transition');
  if (task.status === toStatus) return { noOp: true, blockingTaskIds: [] };
  if (!allowed[task.status].includes(toStatus)) throw new DomainError('INVALID_TRANSITION', 'Invalid task transition');
  const predecessors = new Set(dependencies.filter(d => !d.retiredAt && d.targetTaskId === task.id).map(d => d.sourceTaskId));
  const blockingTaskIds = tasks.filter(t => predecessors.has(t.id) && !t.archivedAt && t.status !== 'completed').map(t => t.id).sort();
  if ((toStatus === 'in_progress' || task.status === 'not_started' && toStatus === 'completed') && blockingTaskIds.length && !confirmSoftDependencies) throw new DomainError('SOFT_DEPENDENCY_CONFIRMATION', 'Unfinished prerequisites require confirmation', { blockingTaskIds });
  return { noOp: false, blockingTaskIds };
}
