import { expect, it } from 'vitest';
import { collectFocusWorkspace } from '../src/index.js';
import { event, task, id, at } from './fixtures.js';
it('expands event and task unions with UUID dedup, independent of state', () => {
  const tasks = [task(), task(11, { status: 'completed' })];
  const f = collectFocusWorkspace([event()], tasks, [{ id: id(30), eventId: id(1), taskId: null, createdAt: at }, { id: id(31), eventId: null, taskId: id(10), createdAt: at }]);
  expect([...f.taskIds]).toEqual([id(10), id(11)]);
  expect(f.projects[0]!.tasks).toHaveLength(2);
  expect(tasks[0]!.status).toBe('not_started');
});
it('sorts priority, focus time, id and partitions kinds', () => {
  const events = [event(1), event(2, { kind: 'domain', priority: 'high' }), event(3, { kind: 'practice' }), event(4, { kind: 'collection' })];
  const items = events.map((e, i) => ({ id: id(30 + i), eventId: e.id, taskId: null, createdAt: i === 3 ? '2020' : at }));
  const result = collectFocusWorkspace(events, [], items.reverse());
  expect(result.groups.map(g => g.event.id)).toEqual([id(2), id(4), id(1), id(3)]);
  expect(result.domainsAndCollections).toHaveLength(2); expect(result.practices).toHaveLength(1);
});
it('ignores archived targets and follows current task ownership', () => {
  const item = { id: id(30), eventId: null, taskId: id(10), createdAt: at };
  expect(collectFocusWorkspace([event(1), event(2)], [task(10, { eventId: id(2) })], [item]).groups[0]!.event.id).toBe(id(2));
  expect(collectFocusWorkspace([event(1, { archivedAt: at })], [task()], [item]).groups).toEqual([]);
  expect(collectFocusWorkspace([event()], [task(10, { archivedAt: at })], [item]).groups).toEqual([]);
});
