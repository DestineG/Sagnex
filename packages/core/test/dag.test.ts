import { expect, it } from 'vitest';
import { computeReadyTasks, computeTopologicalLayers, detectCycle } from '../src/index.js';
import { dep, id, task } from './fixtures.js';
it('layers disconnected DAG deterministically', () => {
  expect(computeTopologicalLayers([id(12), id(11), id(10)], [dep()])).toEqual([[id(10), id(12)], [id(11)]]);
  expect(computeTopologicalLayers([], [])).toEqual([]);
});
it('detects cycles and ignores retired edges', () => {
  expect(detectCycle([id(10), id(11)], [dep(), dep(11, 10)])).toBe(true);
  expect(detectCycle([id(10)], [dep(10, 10)])).toBe(true);
  expect(detectCycle([id(10), id(11)], [dep(), dep(11, 10, { retiredAt: 'x' })])).toBe(false);
});
it('ready requires focus, not_started, unarchived, and no live incomplete predecessor', () => {
  const tasks = [task(), task(11), task(12, { status: 'completed' }), task(13, { archivedAt: 'x' }), task(14, { status: 'paused' })];
  expect(computeReadyTasks(tasks, [dep()], new Set(tasks.map(t => t.id))).map(t => t.id)).toEqual([id(10)]);
  expect(computeReadyTasks(tasks, [dep()], new Set())).toEqual([]);
  expect(computeReadyTasks([task(10, { archivedAt: 'x' }), task(11)], [dep()], new Set([id(11)]))).toHaveLength(1);
});
