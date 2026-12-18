import { expect, it } from 'vitest';
import { computeAutoLayout, computeLegacySdkLayout, placeNodesWithoutOverlap } from '../src/layout.js';
const edge = (sourceTaskId: string, targetTaskId: string) => ({ sourceTaskId, targetTaskId });
const nodes = (...ids: string[]) => ids.map((id) => ({ id }));
it('orders components by creation time and singles in a separate stable grid', () => {
  const tasks = [
    ...nodes('a', 'b', 'c', 'd', 'e', 'x', 'y', 'i', 'j', 'k', 'l', 'm'),
    { id: 'z', nodeKind: 'head', createdAt: '0001' },
    { id: 'old', archivedAt: 'then' }
  ];
  const deps = [
    edge('z', 'y'),
    edge('a', 'b'),
    edge('a', 'c'),
    edge('d', 'e'),
    edge('old', 'i'),
    { ...edge('x', 'i'), retiredAt: 'then' }
  ];
  const result = computeAutoLayout(tasks, deps);
  expect(computeAutoLayout([...tasks].reverse(), [...deps].reverse())).toEqual(result);
  const point = (id: string) => result.find((p) => p.taskId === id)!;
  expect(point('old')).toBeUndefined();
  expect(point('z')).toMatchObject({ x: 0, y: 532 });
  expect(point('y').x).toBe(348);
  expect(Math.abs(point('b').y - point('c').y)).toBe(140);
  const main = result.filter((p) => 'abcdezy'.includes(p.taskId));
  expect(point('i').y).toBe(Math.max(...main.map((n) => n.y)) + 88 + 128);
  expect(point('j').x - point('i').x).toBe(284);
  expect(point('x').y - point('i').y).toBe(128);
  for (const a of result)
    for (const b of result) if (a !== b) expect(Math.abs(a.x - b.x) >= 236 || Math.abs(a.y - b.y) >= 88).toBe(true);
});
it('uses 108px between shelves and starts isolated cards at the origin', () => {
  const packed = computeAutoLayout(nodes('a', 'b', 'c', 'd'), [edge('a', 'b'), edge('c', 'd')]);
  expect(packed[2]?.y).toBe(196);
  expect(computeAutoLayout(nodes('i'), [])).toEqual([{ taskId: 'i', x: 0, y: 0 }]);
});
it('replicates SDK layer ordering by real task IDs', () => {
  expect(computeLegacySdkLayout(nodes('c', 'b', 'a'), [edge('a', 'c')])).toEqual([
    { taskId: 'a', x: 80, y: 80 },
    { taskId: 'b', x: 80, y: 240 },
    { taskId: 'c', x: 400, y: 80 }
  ]);
});
it('places groups without moving old cards and prefers predecessor space', () => {
  const existing = [Object.freeze({ taskId: 'a', x: 30, y: 50 })];
  expect(placeNodesWithoutOverlap(existing, nodes('b'), [edge('a', 'b')])).toEqual([{ taskId: 'b', x: 378, y: 50 }]);
  const group = placeNodesWithoutOverlap(
    existing,
    [
      { id: 'x', positionX: 30, positionY: 50 },
      { id: 'y', positionX: 300, positionY: 52 }
    ],
    []
  );
  expect(group[1]!.x - group[0]!.x).toBe(270);
  expect(group[1]!.y - group[0]!.y).toBe(2);
  expect(group[0]).not.toMatchObject({ x: 30, y: 50 });
  expect(existing[0]).toMatchObject({ x: 30, y: 50 });
});
it('falls back to a deterministic bounded grid for long graphs', () => {
  const tasks = Array.from({ length: 1200 }, (_, i) => ({ id: String(i) }));
  const edges = tasks.slice(1).map((t, i) => edge(String(i), t.id));
  const grid = computeAutoLayout(tasks, edges);
  expect(grid).toEqual(computeAutoLayout(tasks.reverse(), edges.reverse()));
  expect(new Set(grid.map((p) => p.x + ',' + p.y)).size).toBe(1200);
  expect(grid[1]!.x).toBe(284);
});

it('falls back before Dagre expands 449 long-span edges on 300 tasks', () => {
  const ids = Array.from({ length: 300 }, (_, i) => String(i).padStart(3, '0'));
  const links = ids.slice(1).map((target, i) => edge(ids[i]!, target));
  links.push(...ids.slice(150).map((target, i) => edge(ids[i]!, target)));
  expect(links).toHaveLength(449);
  const result = computeAutoLayout(nodes(...ids), links);
  expect(result[1]).toEqual({ taskId: '001', x: 284, y: 0 });
  expect(computeAutoLayout(nodes(...ids.reverse()), links.reverse())).toEqual(result);
}, 1000);

it('keeps group offsets and checks fallback collisions when bounded on the right', () => {
  const limit = 10_000_000;
  const existing = Array.from({ length: 25 * 14 }, (_, i) => ({
    taskId: String(i),
    x: limit - (i % 14) * 284,
    y: (Math.floor(i / 14) - 12) * 128
  }));
  existing.push({ taskId: 'corner', x: -limit, y: -limit });
  const [a, b] = placeNodesWithoutOverlap(
    existing,
    [
      { id: 'a', positionX: limit, positionY: 0 },
      { id: 'b', positionX: limit - 284, positionY: 0 }
    ],
    []
  );
  expect(a!.x - b!.x).toBe(284);
  for (const p of [a!, b!]) {
    expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThanOrEqual(limit);
    expect(existing.some((n) => Math.abs(n.x - p.x) < 260 && Math.abs(n.y - p.y) < 112)).toBe(false);
  }
});

it('keeps empty heads among chronological components even beyond the graph budget', () => {
  const tasks = [
    { id: 'z', nodeKind: 'head', createdAt: '01' },
    { id: 'a', createdAt: '02' },
    { id: 'b', createdAt: '03' },
    { id: 'h', nodeKind: 'head', createdAt: '04' },
    ...Array.from({ length: 310 }, (_, i) => ({ id: 'i' + i, createdAt: '00' }))
  ];
  const result = computeAutoLayout(tasks, [edge('a', 'b')]);
  expect(result.slice(0, 4).map((p) => [p.taskId, p.x, p.y])).toEqual([
    ['z', 0, 0],
    ['a', 0, 196],
    ['b', 348, 196],
    ['h', 0, 392]
  ]);
  expect(result[4]!.y).toBeGreaterThan(480);
});
