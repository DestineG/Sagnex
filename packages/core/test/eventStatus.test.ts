import { describe, expect, it } from 'vitest';
import { calculateEventExecution } from '../src/index.js';
import { task } from './fixtures.js';
import type { TaskStatus } from '@sagnex/contracts';
describe('execution', () => {
  it.each<[TaskStatus[], string]>([[[], 'planning'], [['not_started'], 'ready'], [['completed'], 'completed'], [['in_progress', 'paused'], 'in_progress'], [['paused', 'not_started'], 'paused'], [['completed', 'not_started'], 'stalled']])('%j -> %s', (states, expected) => {
    expect(calculateEventExecution('project', states.map(status => task(10, { status }))).projectExecutionStatus).toBe(expected);
  });
  it.each(['domain', 'practice', 'collection'] as const)('%s is never complete or stalled', kind => {
    expect(calculateEventExecution(kind, [task(10, { status: 'completed' })])).toMatchObject({ projectExecutionStatus: null, activityState: 'idle' });
    expect(calculateEventExecution(kind, [task(10, { status: 'in_progress' })]).activityState).toBe('active');
  });
  it('excludes archived tasks from every count', () => {
    const result = calculateEventExecution('project', [task(), task(11, { status: 'in_progress', archivedAt: 'x' }), task(12, { status: 'completed' }), task(13, { status: 'paused' })]);
    expect(result.taskCounts).toEqual({ total: 3, notStarted: 1, inProgress: 0, completed: 1, paused: 1 });
    expect(result.activityState).toBe('idle');
    expect(calculateEventExecution('project', [task(10, { archivedAt: 'x' })]).projectExecutionStatus).toBe('planning');
  });
});
