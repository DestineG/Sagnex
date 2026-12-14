import dagre from '@dagrejs/dagre';
import { FLOW_NODE_HEIGHT, FLOW_NODE_WIDTH, type FlowPosition } from './components/taskNodeGeometry';

export const DAGRE_RANKDIR = 'LR';
export const DAGRE_RANKSEP = 90;
export const DAGRE_NODESEP = 50;
export const COMPONENT_GAP_X = 90;
export const COMPONENT_GAP_Y = 70;
export const TARGET_ASPECT_RATIO = 1.6;

interface LaidOutComponent {
  width: number;
  height: number;
  nodeCount: number;
  originalIndex: number;
  positions: Array<{ id: string; x: number; y: number }>;
}

function layoutSingleComponent(
  nodeIds: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): Array<{ id: string; x: number; y: number }> {
  const layout = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  layout.setGraph({
    rankdir: DAGRE_RANKDIR,
    ranksep: DAGRE_RANKSEP,
    nodesep: DAGRE_NODESEP
  });
  for (const id of nodeIds) {
    layout.setNode(id, { width: FLOW_NODE_WIDTH, height: FLOW_NODE_HEIGHT });
  }
  for (const [source, target] of edges) {
    layout.setEdge(source, target);
  }
  dagre.layout(layout);
  return nodeIds.map((id) => {
    const point = layout.node(id);
    return {
      id,
      x: Math.round(point.x - FLOW_NODE_WIDTH / 2),
      y: Math.round(point.y - FLOW_NODE_HEIGHT / 2)
    };
  });
}

export function computeAutoLayout(
  nodeIds: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): Map<string, FlowPosition> {
  const result = new Map<string, FlowPosition>();
  if (nodeIds.length === 0) return result;

  const nodeSet = new Set(nodeIds);
  const validEdges = edges.filter(([s, t]) => nodeSet.has(s) && nodeSet.has(t));

  // Partition into weakly connected components via BFS
  const adjacency = new Map<string, string[]>();
  for (const id of nodeIds) adjacency.set(id, []);
  for (const [source, target] of validEdges) {
    adjacency.get(source)!.push(target);
    adjacency.get(target)!.push(source);
  }

  const visited = new Set<string>();
  const components: string[][] = [];
  for (const startId of nodeIds) {
    if (visited.has(startId)) continue;
    const component: string[] = [];
    const queue = [startId];
    visited.add(startId);
    while (queue.length > 0) {
      const current = queue.shift()!;
      component.push(current);
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    components.push(component);
  }

  // Single connected component: keep exact Dagre LR behavior
  if (components.length === 1) {
    for (const item of layoutSingleComponent(components[0]!, validEdges)) {
      result.set(item.id, { x: item.x, y: item.y });
    }
    return result;
  }

  // Multiple connected components: layout each independently, normalize, then 2D shelf-pack
  const laidOut: LaidOutComponent[] = components.map((compNodes, originalIndex) => {
    const compSet = new Set(compNodes);
    const compEdges = validEdges.filter(([s, t]) => compSet.has(s) && compSet.has(t));
    const raw = layoutSingleComponent(compNodes, compEdges);
    const minX = Math.min(...raw.map((p) => p.x));
    const minY = Math.min(...raw.map((p) => p.y));
    const maxX = Math.max(...raw.map((p) => p.x + FLOW_NODE_WIDTH));
    const maxY = Math.max(...raw.map((p) => p.y + FLOW_NODE_HEIGHT));
    return {
      width: Math.round(maxX - minX),
      height: Math.round(maxY - minY),
      nodeCount: compNodes.length,
      originalIndex,
      positions: raw.map((p) => ({
        id: p.id,
        x: Math.round(p.x - minX),
        y: Math.round(p.y - minY)
      }))
    };
  });

  laidOut.sort(
    (a, b) =>
      b.height - a.height ||
      b.nodeCount - a.nodeCount ||
      b.width - a.width ||
      a.originalIndex - b.originalIndex
  );

  const maxCompWidth = Math.max(...laidOut.map((c) => c.width));
  const totalArea = laidOut.reduce(
    (sum, c) => sum + (c.width + COMPONENT_GAP_X) * (c.height + COMPONENT_GAP_Y),
    0
  );
  const targetWidth = Math.max(maxCompWidth, Math.sqrt(totalArea * TARGET_ASPECT_RATIO));

  const rows: Array<{ y: number; height: number; cursorX: number }> = [];

  for (const comp of laidOut) {
    let targetRow = rows.find((row) => row.cursorX + comp.width <= targetWidth);
    if (!targetRow) {
      const prev = rows[rows.length - 1];
      const y = prev ? prev.y + prev.height + COMPONENT_GAP_Y : 0;
      targetRow = { y, height: comp.height, cursorX: 0 };
      rows.push(targetRow);
    }
    for (const node of comp.positions) {
      result.set(node.id, {
        x: targetRow.cursorX + node.x,
        y: targetRow.y + node.y
      });
    }
    targetRow.cursorX += comp.width + COMPONENT_GAP_X;
  }

  return result;
}
