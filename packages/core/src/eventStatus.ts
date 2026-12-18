import type { EventKind, TaskNodeKind, TaskRecord, TaskCounts, ProjectExecutionStatus, EventActivityState } from '@sagnex/contracts';
export function calculateEventExecution(
  kind: EventKind,
  tasks: readonly (Pick<TaskRecord, 'status' | 'archivedAt'> & { nodeKind?: TaskNodeKind })[],
): { projectExecutionStatus: ProjectExecutionStatus | null; activityState: EventActivityState; taskCounts: TaskCounts } {
  const live = tasks.filter(t => t.archivedAt == null && (t.nodeKind ?? 'task') === 'task');
  const taskCounts = { total: live.length, notStarted: 0, inProgress: 0, paused: 0, completed: 0 };
  for (const t of live) taskCounts[({ not_started: 'notStarted', in_progress: 'inProgress', paused: 'paused', completed: 'completed' } as const)[t.status]]++;
  const c = taskCounts;
  const status = !c.total ? 'planning' : c.completed === c.total ? 'completed' : c.inProgress ? 'in_progress' : c.paused ? 'paused' : c.completed ? 'stalled' : 'ready';
  return { projectExecutionStatus: kind === 'project' ? status : null, activityState: c.inProgress ? 'active' : 'idle', taskCounts };
}
