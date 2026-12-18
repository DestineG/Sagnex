import type { Dependency, EventRecord, FocusItem, TaskRecord } from '@sagnex/contracts';
import { collectHeadDescendants, isHeadNode } from './headNodes.js';

export interface FocusGroup<T extends TaskRecord = TaskRecord, E extends EventRecord = EventRecord> {
  event: E;
  tasks: T[];
  focusItems: FocusItem[];
  focusedAt: string;
}

const weight = { high: 0, medium: 1, low: 2 };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function collectFocusWorkspace<T extends TaskRecord, E extends EventRecord>(
  events: readonly E[],
  tasks: readonly T[],
  items: readonly FocusItem[],
  dependencies: readonly Pick<Dependency, 'sourceTaskId' | 'targetTaskId' | 'retiredAt'>[] = [],
) {
  const liveEvents = new Map(events.filter(e => e.archivedAt == null).map(e => [e.id, e]));
  const liveTasks = new Map(tasks.filter(t => t.archivedAt == null && liveEvents.has(t.eventId)).map(t => [t.id, t]));
  const liveTaskList = [...liveTasks.values()];
  const groups = new Map<string, FocusGroup<T, E>>();
  const taskEarliestFocusedAt = new Map<string, string>();

  const recordTaskTime = (taskId: string, createdAt: string) => {
    const cur = taskEarliestFocusedAt.get(taskId);
    if (!cur || compare(createdAt, cur) < 0) taskEarliestFocusedAt.set(taskId, createdAt);
  };

  for (const item of items) {
    if ((item.eventId != null) === (item.taskId != null)) continue;
    const eventId = item.eventId ?? liveTasks.get(item.taskId!)?.eventId;
    const event = eventId ? liveEvents.get(eventId) : undefined;
    if (!event) continue;

    const group = groups.get(event.id) ?? { event, tasks: [], focusItems: [], focusedAt: item.createdAt };
    if (!group.focusItems.some(i => i.id === item.id)) group.focusItems.push(item);
    if (compare(item.createdAt, group.focusedAt) < 0) group.focusedAt = item.createdAt;

    let selected: T[];
    if (item.eventId) {
      selected = liveTaskList.filter(t => t.eventId === event.id && !isHeadNode(t));
    } else {
      const target = liveTasks.get(item.taskId!)!;
      if (isHeadNode(target)) {
        const descendants = collectHeadDescendants(target.id, liveTaskList, dependencies);
        selected = descendants.length > 0 ? descendants : [target];
      } else {
        selected = [target];
      }
    }

    for (const t of selected) {
      recordTaskTime(t.id, item.createdAt);
      if (!group.tasks.some(existing => existing.id === t.id)) group.tasks.push(t);
    }
    groups.set(event.id, group);
  }

  const sorted = [...groups.values()].sort(
    (a, b) => weight[a.event.priority] - weight[b.event.priority] || compare(a.focusedAt, b.focusedAt) || compare(a.event.id, b.event.id),
  );
  for (const group of sorted) {
    group.tasks.sort((a, b) => {
      const atA = taskEarliestFocusedAt.get(a.id) ?? group.focusedAt;
      const atB = taskEarliestFocusedAt.get(b.id) ?? group.focusedAt;
      return compare(atA, atB) || compare(a.id, b.id);
    });
  }
  return {
    projects: sorted.filter(g => g.event.kind === 'project'),
    domainsAndCollections: sorted.filter(g => g.event.kind === 'domain' || g.event.kind === 'collection'),
    practices: sorted.filter(g => g.event.kind === 'practice'),
    groups: sorted,
    taskIds: new Set(sorted.flatMap(g => g.tasks.map(t => t.id))),
  };
}
