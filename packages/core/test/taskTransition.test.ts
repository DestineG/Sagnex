import { expect, it } from 'vitest';
import { validateTaskTransition } from '../src/index.js';
import { task, dep } from './fixtures.js';
import type { TaskStatus } from '@sagnex/contracts';
const statuses: TaskStatus[] = ['not_started', 'in_progress', 'paused', 'completed'];
const allowed = ['not_started/in_progress', 'not_started/completed', 'in_progress/paused', 'in_progress/completed', 'paused/in_progress', 'paused/completed', 'completed/in_progress'];
for (const from of statuses) for (const to of statuses) it(from + ' -> ' + to, () => {
  const run = () => validateTaskTransition(task(10, { status: from }), to, [], []);
  if (from === to) expect(run().noOp).toBe(true);
  else if (allowed.includes(from + '/' + to)) expect(run().noOp).toBe(false);
  else expect(run).toThrow(expect.objectContaining({ code: 'INVALID_TRANSITION' }));
});
it.each(['in_progress', 'completed'] as const)('requires explicit soft confirmation for direct %s', to => {
  const t = task(11), tasks = [task(), t], dependencies = [dep()];
  expect(() => validateTaskTransition(t, to, tasks, dependencies)).toThrow(expect.objectContaining({ code: 'SOFT_DEPENDENCY_CONFIRMATION', statusCode: 409, details: { blockingTaskIds: [task().id] } }));
  expect(validateTaskTransition(t, to, tasks, dependencies, true).noOp).toBe(false);
  expect(t.status).toBe('not_started');
});
it('ignores archived predecessors, completed predecessors and retired edges', () => {
  for (const predecessor of [task(10, { archivedAt: 'x' }), task(10, { status: 'completed' })]) expect(validateTaskTransition(task(11), 'completed', [predecessor], [dep()]).blockingTaskIds).toEqual([]);
  expect(validateTaskTransition(task(11), 'in_progress', [task()], [dep(10, 11, { retiredAt: 'x' })]).blockingTaskIds).toEqual([]);
});
it('rejects archive and permits no-op without prerequisite confirmation', () => {
  expect(() => validateTaskTransition(task(10, { archivedAt: 'x' }), 'completed', [], [])).toThrow(expect.objectContaining({ code: 'ARCHIVED_ENTITY' }));
  expect(validateTaskTransition(task(11), 'not_started', [task()], [dep()]).noOp).toBe(true);
});
