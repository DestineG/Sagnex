import { expect, it } from 'vitest';
import { validateBackupV4Integrity } from '../src/index.js';
import { backup, event, task, dep, id, at } from './fixtures.js';
it('rejects normalized duplicate label names without modifying original text', () => {
  const b = backup();
  b.labels = [{ id: id(20), name: ' Topic ', color: 'red', icon: 'tag', createdAt: at }, { id: id(21), name: 'topic', color: 'blue', icon: 'tag', createdAt: at }];
  expect(validateBackupV4Integrity(b).issues).toContainEqual({ path: 'labels.1', message: 'Duplicate identity' });
  expect(b.labels[0]!.name).toBe(' Topic ');
  b.labels[1]!.name = 'Other';
  expect(validateBackupV4Integrity(b).valid).toBe(true);
});
it('requires a layout for every task including archived tasks', () => {
  const b = backup(); b.tasks.push(task(11, { archivedAt: at }));
  expect(validateBackupV4Integrity(b).issues).toContainEqual({ path: 'tasks.1', message: 'Missing task layout: ' + id(11) });
  b.taskLayouts.push({ taskId: id(11), x: -10, y: 20 });
  expect(validateBackupV4Integrity(b).valid).toBe(true);
});
it('keeps event and task relation identities in separate namespaces', () => {
  const b = backup(); b.events.push(event(10));
  b.eventRelations = [
    { id: id(50), sourceEventId: id(1), targetEventId: id(10), targetTaskId: null, kind: 'contributes_to', createdAt: at },
    { id: id(51), sourceEventId: id(1), targetEventId: null, targetTaskId: id(10), kind: 'contributes_to', createdAt: at }
  ];
  expect(validateBackupV4Integrity(b).valid).toBe(true);
  b.eventRelations.push({ ...b.eventRelations[1]!, id: id(52) });
  expect(validateBackupV4Integrity(b).issues).toContainEqual({ path: 'eventRelations.2', message: 'Duplicate identity' });
});
it('reports duplicate live dependencies at original indices after retired edges', () => {
  const b = backup(); b.tasks.push(task(11)); b.taskLayouts.push({ taskId: id(11), x: 0, y: 0 });
  b.dependencies = [dep(10, 11, { id: id(30), retiredAt: at }), dep(10, 11, { id: id(31) }), dep(10, 11, { id: id(32) })];
  expect(validateBackupV4Integrity(b).issues).toEqual([{ path: 'dependencies.2', message: 'Duplicate identity' }]);
  b.dependencies.pop();
  expect(validateBackupV4Integrity(b).valid).toBe(true);
});
