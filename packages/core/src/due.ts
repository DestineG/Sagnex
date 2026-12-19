import type { Dependency, EventRecord, Task, UpcomingDue } from '@sagnex/contracts';
import { resolveEffectivePrerequisites } from './headNodes.js';

const shanghai = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export const shanghaiDate = (now = new Date()) => shanghai.format(now);

// UTC is only a coordinate system for arithmetic on already selected civil dates.
const midnight = (day: string) => new Date(day + 'T00:00:00Z');
export const dayDifference = (day: string, base: string) =>
  (midnight(day).getTime() - midnight(base).getTime()) / 86400000;

export function addCalendarDays(base: string, days: number | 'month') {
  const d = midnight(base);
  if (days === 'month') {
    const original = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + 2, 0);
    d.setUTCDate(Math.min(original, d.getUTCDate()));
  } else d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function band(delta: number) {
  if (delta === 0) return 0;
  if (delta < 0) return delta >= -3 ? 1 : 4;
  return delta <= 6 ? 2 : 3;
}
const statusRank = { in_progress: 0, not_started: 1, paused: 2 };
const priorityRank = { high: 0, medium: 1, low: 2 };

export function upcomingDue(events: EventRecord[], tasks: Task[], deps: Dependency[], asOfDate: string): UpcomingDue {
  const live = new Map(events.filter(e => !e.archivedAt).map(e => [e.id, e]));
  const candidates = [...new Map(tasks.map(t => [t.id, t])).values()].flatMap(t => {
    const event = live.get(t.eventId);
    if (!event || t.archivedAt || t.nodeKind === 'head' || !t.dueDate || t.status === 'completed') return [];
    const delta = dayDifference(t.dueDate, asOfDate);
    if (delta > 13) return [];
    const item = { taskId: t.id, eventId: event.id, title: t.title, eventTitle: event.title,
      dueDate: t.dueDate, status: t.status };
    return [{ item, delta, priority: priorityRank[event.priority] }];
  });
  candidates.sort((a, b) => band(a.delta) - band(b.delta)
    || Math.abs(a.delta) - Math.abs(b.delta)
    || statusRank[a.item.status] - statusRank[b.item.status]
    || a.priority - b.priority
    || (a.item.taskId < b.item.taskId ? -1 : a.item.taskId > b.item.taskId ? 1 : 0));
  return {
    asOfDate, total: candidates.length, overdueTotal: candidates.filter(c => c.delta < 0).length,
    items: candidates.slice(0, 15).map(({ item }) => ({
      ...item,
      blockerCount: resolveEffectivePrerequisites(item.taskId, tasks, deps).filter(p => p.status !== 'completed').length,
    })),
  };
}
