import { describe, expect, it } from 'vitest';
import { FLOW_NODE_HEIGHT, FLOW_NODE_WIDTH } from './components/taskNodeGeometry';
import { computeAutoLayout } from './layout';

function assertNoOverlap(positions: Array<{ x: number; y: number }>) {
  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const a = positions[i]!;
      const b = positions[j]!;
      const overlaps =
        a.x < b.x + FLOW_NODE_WIDTH &&
        a.x + FLOW_NODE_WIDTH > b.x &&
        a.y < b.y + FLOW_NODE_HEIGHT &&
        a.y + FLOW_NODE_HEIGHT > b.y;
      expect(overlaps).toBe(false);
    }
  }
}

describe('computeAutoLayout', () => {
  it('lays out a single connected component left-to-right without overlap', () => {
    const pos = computeAutoLayout(['a', 'b', 'c'], [['a', 'b'], ['a', 'c']]);
    expect(pos.size).toBe(3);
    expect(pos.get('b')!.x).toBeGreaterThan(pos.get('a')!.x);
    expect(pos.get('c')!.x).toBeGreaterThan(pos.get('a')!.x);
    expect(pos.get('b')!.y).not.toBe(pos.get('c')!.y);
    assertNoOverlap(Array.from(pos.values()));
  });

  it('packs multiple disconnected components into a widescreen 2D grid with zero overlap', () => {
    const nodeIds = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const edges: Array<[string, string]> = [
      ['n0', 'n1'],
      ['n1', 'n2'],
      ['n3', 'n4'],
      ['n5', 'n6']
    ];
    const pos = computeAutoLayout(nodeIds, edges);
    const list = Array.from(pos.values());
    expect(list).toHaveLength(12);
    assertNoOverlap(list);

    const minX = Math.min(...list.map((p) => p.x));
    const maxX = Math.max(...list.map((p) => p.x + FLOW_NODE_WIDTH));
    const minY = Math.min(...list.map((p) => p.y));
    const maxY = Math.max(...list.map((p) => p.y + FLOW_NODE_HEIGHT));
    const width = maxX - minX;
    const height = maxY - minY;
    // Widescreen packing: width must be larger than height (not a tall 1-column strip)
    expect(width).toBeGreaterThan(height);
  });
});
