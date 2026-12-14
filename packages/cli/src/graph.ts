import dagre from '@dagrejs/dagre';
import type { Dependency, Task } from '@sagnex/contracts';

export const FLOW_NODE_WIDTH = 180;
export const FLOW_NODE_HEIGHT = 90;
export const DAGRE_RANKDIR = 'LR';
export const DAGRE_RANKSEP = 90;
export const DAGRE_NODESEP = 50;
export const COMPONENT_GAP_X = 90;
export const COMPONENT_GAP_Y = 70;
export const TARGET_ASPECT_RATIO = 1.6;

export interface NodePosition {
  x: number;
  y: number;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function detectCycle(
  nodeKeys: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): string[] | null {
  for (const [source, target] of edges) {
    if (source === target) {
      return [source, target];
    }
  }
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const key of nodeKeys) {
    inDegree.set(key, 0);
    outgoing.set(key, []);
  }
  for (const [source, target] of edges) {
    outgoing.get(source)?.push(target);
    inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [key, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(key);
  }
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited += 1;
    for (const next of outgoing.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  if (visited === nodeKeys.length) return null;
  return nodeKeys.filter((key) => (inDegree.get(key) ?? 0) > 0);
}

function layoutSingleComponent(
  nodeKeys: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): Array<{ key: string; x: number; y: number }> {
  const layout = new dagre.graphlib.Graph();
  layout.setDefaultEdgeLabel(() => ({}));
  layout.setGraph({
    rankdir: DAGRE_RANKDIR,
    ranksep: DAGRE_RANKSEP,
    nodesep: DAGRE_NODESEP
  });

  for (const key of nodeKeys) {
    layout.setNode(key, { width: FLOW_NODE_WIDTH, height: FLOW_NODE_HEIGHT });
  }
  for (const [source, target] of edges) {
    layout.setEdge(source, target);
  }

  dagre.layout(layout);

  return nodeKeys.map((key) => {
    const point = layout.node(key);
    return {
      key,
      x: Math.round(point.x - FLOW_NODE_WIDTH / 2),
      y: Math.round(point.y - FLOW_NODE_HEIGHT / 2)
    };
  });
}

export function computeDagreLayout(
  nodeKeys: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  if (nodeKeys.length === 0) return positions;

  const nodeSet = new Set(nodeKeys);
  const validEdges = edges.filter(([s, t]) => nodeSet.has(s) && nodeSet.has(t));

  // Partition into weakly connected components via BFS
  const adjacency = new Map<string, string[]>();
  for (const key of nodeKeys) adjacency.set(key, []);
  for (const [source, target] of validEdges) {
    adjacency.get(source)!.push(target);
    adjacency.get(target)!.push(source);
  }

  const visited = new Set<string>();
  const components: string[][] = [];
  for (const startKey of nodeKeys) {
    if (visited.has(startKey)) continue;
    const component: string[] = [];
    const queue = [startKey];
    visited.add(startKey);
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

  if (components.length === 1) {
    for (const item of layoutSingleComponent(components[0]!, validEdges)) {
      positions.set(item.key, { x: item.x, y: item.y });
    }
    return positions;
  }

  const laidOut = components.map((compKeys, originalIndex) => {
    const compSet = new Set(compKeys);
    const compEdges = validEdges.filter(([s, t]) => compSet.has(s) && compSet.has(t));
    const raw = layoutSingleComponent(compKeys, compEdges);
    const minX = Math.min(...raw.map((p) => p.x));
    const minY = Math.min(...raw.map((p) => p.y));
    const maxX = Math.max(...raw.map((p) => p.x + FLOW_NODE_WIDTH));
    const maxY = Math.max(...raw.map((p) => p.y + FLOW_NODE_HEIGHT));
    return {
      width: Math.round(maxX - minX),
      height: Math.round(maxY - minY),
      nodeCount: compKeys.length,
      originalIndex,
      positions: raw.map((p) => ({
        key: p.key,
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
      positions.set(node.key, {
        x: targetRow.cursorX + node.x,
        y: targetRow.y + node.y
      });
    }
    targetRow.cursorX += comp.width + COMPONENT_GAP_X;
  }

  return positions;
}

export function computeReadyTasks(tasks: readonly Task[], dependencies: readonly Dependency[]): Task[] {
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const incomingByTask = new Map<string, string[]>();
  for (const edge of dependencies) {
    if (!taskMap.has(edge.sourceTaskId) || !taskMap.has(edge.targetTaskId)) continue;
    const list = incomingByTask.get(edge.targetTaskId) ?? [];
    list.push(edge.sourceTaskId);
    incomingByTask.set(edge.targetTaskId, list);
  }
  return tasks.filter((task) => {
    if (task.status !== 'not_started') return false;
    const predecessors = incomingByTask.get(task.id) ?? [];
    return predecessors.every((predId) => taskMap.get(predId)?.status === 'completed');
  });
}

export function computeTopologicalLayers(
  tasks: readonly Task[],
  dependencies: readonly Dependency[]
): Task[][] {
  if (tasks.length === 0) return [];
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const layer = new Map<string, number>();

  for (const t of tasks) {
    inDegree.set(t.id, 0);
    outgoing.set(t.id, []);
    layer.set(t.id, 0);
  }

  for (const edge of dependencies) {
    if (!taskMap.has(edge.sourceTaskId) || !taskMap.has(edge.targetTaskId)) continue;
    outgoing.get(edge.sourceTaskId)!.push(edge.targetTaskId);
    inDegree.set(edge.targetTaskId, (inDegree.get(edge.targetTaskId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const t of tasks) {
    if ((inDegree.get(t.id) ?? 0) === 0) queue.push(t.id);
  }

  const processed = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    processed.add(id);
    const currentLayer = layer.get(id) ?? 0;
    for (const nextId of outgoing.get(id) ?? []) {
      layer.set(nextId, Math.max(layer.get(nextId) ?? 0, currentLayer + 1));
      const nextDeg = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) queue.push(nextId);
    }
  }

  const maxLayer = Math.max(0, ...Array.from(layer.values()));
  const layers: Task[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const t of tasks) {
    const idx = processed.has(t.id) ? (layer.get(t.id) ?? 0) : maxLayer;
    layers[idx]!.push(t);
  }
  return layers.filter((group) => group.length > 0);
}
