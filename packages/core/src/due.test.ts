import { expect, it } from 'vitest';
import { dueDateSchema, upcomingDueSchema, type EventRecord, type Task, type Dependency } from '@sagnex/contracts';
import { addCalendarDays, shanghaiDate, upcomingDue } from './due.js';

const day = '2027-01-19';
const events: EventRecord[] = (['project', 'practice', 'collection', 'domain'] as const).map((kind, index) => ({
  id: crypto.randomUUID(), kind, priority: index === 0 ? 'high' : index === 1 ? 'low' : 'medium',
  title: kind, revision: 1, archivedAt: null, summary: null, description: '', createdAt: day, updatedAt: day,
}));
function task(delta: number, overrides: Partial<Task> = {}): Task {
  return { id: crypto.randomUUID(), eventId: events[0]!.id, status: 'not_started', title: 'test', description: '',
    archivedAt: null, positionX: 0, positionY: 0, revision: 1, createdAt: day, updatedAt: day,
    statusChangedAt: day, dueDate: addCalendarDays(day, delta), ...overrides };
}
it('S02 strict dates and Shanghai month clamping', () => {
  for (const value of ['0001-01-01','9999-12-31','2000-02-29']) expect(dueDateSchema.parse(value)).toBe(value);
  for (const value of ['',' ','0000-01-01','10000-01-01','1900-02-29','2027-02-29','2027-04-31',
    '2027-1-01','01-01',' 2027-01-01','2027-01-01T00:00:00Z','2027-01-01+08:00'])
    expect(dueDateSchema.safeParse(value).success).toBe(false);
  expect(addCalendarDays('2027-01-31', 'month')).toBe('2027-02-28');
  expect(addCalendarDays('2028-01-31', 'month')).toBe('2028-02-29');
  expect(addCalendarDays('2027-12-31', 'month')).toBe('2028-01-31');
});
it('S03 changes at Shanghai midnight, independent of paper day', () => {
  expect(['15:59','16:00','19:59','20:00'].map(time => shanghaiDate(new Date('2026-12-31T' + time + ':00Z'))))
    .toEqual(['2026-12-31','2027-01-01','2027-01-01','2027-01-01']);
});
it('S03 five bands across all event kinds, transparent heads and off-list blockers', () => {
  const tasks = [14,-4,13,7,6,1,-3,-1,0].map((d,i) => task(d, { eventId: events[i%4]!.id }));
  const paused = tasks[8]!;
  paused.status = 'paused';
  const head = task(0,{ nodeKind: 'head', dueDate: null });
  const retired = task(25);
  const edge = (from: Task, to: Task, retiredAt: string | null = null): Dependency => ({
    id: crypto.randomUUID(), sourceTaskId: from.id, targetTaskId: to.id, createdAt: day, retiredAt, retirementReason: null,
  });
  const result = upcomingDue(events, [...tasks, paused, head, retired, task(0,{ archivedAt: day }),task(0,{ status:'completed' })],
    [edge(tasks[0]!,head),edge(head,paused),edge(retired,paused,day)], day);
  expect(result).toMatchObject({ total: 8, overdueTotal: 3 });
  expect(result.items.map(t => t.dueDate)).toEqual([0,-1,-3,1,6,7,13,-4].map(n => addCalendarDays(day,n)));
  expect(result.items[0]).toMatchObject({ status: 'paused', blockerCount: 1 });
  expect(upcomingDueSchema.parse(result)).toEqual(result);
});
it('S03 orders by status, priority then code point before truncation', () => {
  const low = task(0,{ eventId: events[1]!.id });
  const medium = task(0,{ eventId: events[2]!.id });
  const active = task(0,{ ...low, id: crypto.randomUUID(), status: 'in_progress' });
  const paused = task(0,{ status: 'paused' });
  const high = [task(0), task(0)].sort((a,b) => a.id < b.id ? -1 : 1);
  const ordered = [active,...high,medium,low,paused];
  expect(upcomingDue(events, [...ordered].reverse(), [], day).items.map(i => i.taskId)).toEqual(ordered.map(t => t.id));
  for (const total of [0,3,4,15,16]) {
    const due = upcomingDue(events, Array.from({ length: total }, () => task(-8)), [], day);
    expect(due).toMatchObject({ total, overdueTotal: total });
    expect(due.items).toHaveLength(Math.min(15,total));
  }
});
