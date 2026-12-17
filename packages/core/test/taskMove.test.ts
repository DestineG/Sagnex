import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { planTaskMove, type TaskMoveContext } from '../src/index.js';
import { event, task, dep, id } from './fixtures.js';
const input = { sourceEventId: id(1), targetEventId: id(2), taskIds: [id(10), id(11)] };
function context(): TaskMoveContext { return { source: event(), target: event(2), tasks: [task(), task(11), task(12), task(13, { eventId: id(2) })], dependencies: [dep(), dep(11, 12), dep(12, 10)], canvas: [{ taskId: id(10), x: -300, y: -100, width: 200, height: 100 }, { taskId: id(11), x: 0, y: 0, width: 300, height: 100 }, { taskId: id(13), x: 500, y: 100, width: 700, height: 200 }] }; }
it('preserves internal edges and identities, details both boundary directions, translates measured bounds', () => {
  const c = context(), result = planTaskMove(input, c);
  expect(result.retainedDependencies).toEqual([dep()]);
  expect(result.boundaryDependencies.map(b => b.dependency)).toEqual([dep(12, 10), dep(11, 12)]);
  expect(result.offset).toEqual({ x: 1580, y: 200 });
  expect(result.layouts[0]).toEqual({ taskId: id(10), x: 1280, y: 100 });
  expect(result.tasks).toEqual([task(), task(11)]);
  expect(c.canvas[0]!.x).toBe(-300);
});
it('hash is stable under reordered collections and changes with layout/revision/content', () => {
  const c = context(), original = planTaskMove(input, c).planHash;
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  expect(planTaskMove({ ...input, taskIds: [...input.taskIds].reverse() }, { ...c, tasks: [...c.tasks].reverse(), canvas: [...c.canvas].reverse(), dependencies: [...c.dependencies].reverse() }).planHash).toBe(original);
  expect(planTaskMove(input, { ...c, target: event(2, { revision: 2 }) }).planHash).not.toBe(original);
  expect(planTaskMove(input, { ...c, canvas: c.canvas.map(n => ({ ...n, width: n.width + 1 })) }).planHash).not.toBe(original);
  expect(planTaskMove(input, { ...c, tasks: c.tasks.map(t => ({ ...t, title: 'changed' })) }).planHash).not.toBe(original);
});
it('portable plan hash agrees with SHA-256 from Node', () => {
  const c = context(), { planHash, ...plan } = planTaskMove(input, c);
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, value]) => [k, sorted(value)])) : v;
  expect(planHash).toBe(createHash('sha256').update(JSON.stringify(sorted({ plan, canvas: c.canvas }))).digest('hex'));
});
it('ignores retired edges and leaves placement on an empty target', () => {
  const c = context(); c.tasks = c.tasks.filter(t => t.eventId !== id(2)); c.dependencies = c.dependencies.map(d => ({ ...d, retiredAt: 'x' }));
  const result = planTaskMove(input, c);
  expect(result.boundaryDependencies).toEqual([]); expect(result.retainedDependencies).toEqual([]); expect(result.offset).toEqual({ x: 0, y: 0 });
});
it('rejects stale membership, archived endpoints, missing dimensions and duplicate IDs', () => {
  expect(() => planTaskMove({ ...input, taskIds: [id(13)] }, context())).toThrow();
  expect(() => planTaskMove(input, { ...context(), target: event(2, { archivedAt: 'x' }) })).toThrow();
  expect(() => planTaskMove(input, { ...context(), canvas: [] })).toThrow();
  expect(() => planTaskMove({ ...input, taskIds: [id(10), id(10)] }, context())).toThrow();
});
