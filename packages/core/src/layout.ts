import dagre from '@dagrejs/dagre';
import { computeTopologicalLayers } from './dag.js';
import type { TaskLayout } from '@sagnex/contracts';
const FLOW_NODE_WIDTH = 236,
  FLOW_NODE_HEIGHT = 96;
const GRID_STEP_Y = FLOW_NODE_HEIGHT + 40;
const BUCKET_HEIGHT = FLOW_NODE_HEIGHT + 24;
type FlowPosition = { x: number; y: number };
type Item = {
  id: string;
  createdAt?: string;
  nodeKind?: string;
  archivedAt?: string | null;
  positionX?: number;
  positionY?: number;
};
type Link = { sourceTaskId: string; targetTaskId: string; retiredAt?: string | null };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function computeLegacySdkLayout(tasks: readonly Item[], dependencies: readonly Link[]): TaskLayout[] {
  return computeTopologicalLayers(
    tasks.filter((t) => !t.archivedAt).map((t) => t.id),
    dependencies.map((d) => ({ ...d, retiredAt: d.retiredAt ?? null }))
  ).flatMap((layer, column) => layer.map((taskId, row) => ({ taskId, x: 80 + column * 320, y: 80 + row * 160 })));
}

export const DAGRE_RANKDIR = 'LR';
export const DAGRE_RANKSEP = 112;
export const DAGRE_NODESEP = 52;
export const COMPONENT_GAP_X = 110;
export const COMPONENT_GAP_Y = 108;
export const TARGET_ASPECT_RATIO = 1.6;

function layoutSingleComponent(
  nodeIds: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): Array<{ id: string; x: number; y: number }> {
  const layout = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  layout.setGraph({
    rankdir: DAGRE_RANKDIR,
    ranksep: DAGRE_RANKSEP,
    edgesep: 24,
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

// Dagre inserts dummy nodes across long edges, even in sparse graphs.
function exceedsLayerBudget(ids: string[], links: Link[]) {
  const layers = computeTopologicalLayers(
    ids,
    links.map((d) => ({ ...d, retiredAt: null }))
  );
  const rank = new Map<string, number>();
  layers.forEach((layer, i) => layer.forEach((id) => rank.set(id, i)));
  let span = 0;
  for (const d of links) {
    span += rank.get(d.targetTaskId)! - rank.get(d.sourceTaskId)!;
    if (span > 600) return true;
  }
  return false;
}

export function computeAutoLayout(tasks: readonly Item[], dependencies: readonly Link[]): TaskLayout[] {
  const live = tasks
    .filter((t) => !t.archivedAt)
    .sort((a, b) => compare(a.createdAt ?? '', b.createdAt ?? '') || compare(a.id, b.id));
  const nodeIds = live.map((t) => t.id);
  if (!nodeIds.length) return [];
  const heads = new Set(live.filter((t) => t.nodeKind === 'head').map((t) => t.id));
  const result = new Map<string, FlowPosition>();
  const nodeSet = new Set(nodeIds);
  const links = dependencies.filter((d) => !d.retiredAt && nodeSet.has(d.sourceTaskId) && nodeSet.has(d.targetTaskId));
  const validEdges = links
    .map((d) => [d.sourceTaskId, d.targetTaskId] as const)
    .sort(([a, b], [c, d]) => compare(a, c) || compare(b, d));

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
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]!;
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

  const outgoing = new Map<string, Array<readonly [string, string]>>();
  for (const pair of validEdges) {
    const list = outgoing.get(pair[0]) ?? [];
    list.push(pair);
    outgoing.set(pair[0], list);
  }
  const singles: string[] = [];
  let top = 0;
  let width = 0;
  // BFS seeds follow creation order, so every component inherits its earliest member.
  for (const ids of components) {
    if (ids.length === 1 && !heads.has(ids[0]!)) {
      singles.push(ids[0]!);
      continue;
    }
    const edges = ids.flatMap((id) => outgoing.get(id) ?? []);
    const columns = Math.ceil(Math.sqrt((ids.length * TARGET_ASPECT_RATIO * GRID_STEP_Y) / 284));
    const grid =
      ids.length === 1 ||
      ids.length > 300 ||
      edges.length > 900 ||
      exceedsLayerBudget(
        ids,
        edges.map(([sourceTaskId, targetTaskId]) => ({ sourceTaskId, targetTaskId }))
      );
    const points = grid
      ? ids.map((id, i) => ({ id, x: (i % columns) * 284, y: Math.floor(i / columns) * GRID_STEP_Y }))
      : layoutSingleComponent(ids, edges);
    let bottom = top;
    for (const { id, x, y } of points) {
      result.set(id, { x, y: top + y });
      bottom = Math.max(bottom, top + y + FLOW_NODE_HEIGHT);
      width = Math.max(width, x + FLOW_NODE_WIDTH);
    }
    top = bottom + COMPONENT_GAP_Y;
  }
  if (top) top += 128 - COMPONENT_GAP_Y;
  const columns = width >= 1092 ? 5 : 4;
  singles.forEach((id, i) =>
    result.set(id, { x: (i % columns) * 284, y: top + Math.floor(i / columns) * GRID_STEP_Y })
  );
  return [...result].map(([taskId, point]) => ({ taskId, ...point }));
}

export function placeNodesWithoutOverlap(
  existingNodes: readonly TaskLayout[],
  incomingTasks: readonly Item[],
  dependencies: readonly Link[],
  options?: { x: number; y: number }
): TaskLayout[] {
  const incoming = incomingTasks.filter((t) => !t.archivedAt).sort((a, b) => compare(a.id, b.id));
  if (!incoming.length) return [];
  const overlaps = (a: FlowPosition, b: FlowPosition, pad = 0) =>
    Math.abs(a.x - b.x) < FLOW_NODE_WIDTH + pad && Math.abs(a.y - b.y) < FLOW_NODE_HEIGHT + pad;
  const existing = new Map(existingNodes.map((n) => [n.taskId, n]));
  const ids = new Set(incoming.map((t) => t.id));
  const predecessor = dependencies
    .filter((d) => !d.retiredAt && ids.has(d.targetTaskId) && existing.has(d.sourceTaskId))
    .map((d) => existing.get(d.sourceTaskId)!)
    .sort((a, b) => compare(a.taskId, b.taskId))[0];
  const right = existingNodes.reduce((x, n) => Math.max(x, n.x + 284), 0);
  const first = incoming[0]!;
  const anchor =
    options ??
    (first.positionX != null && first.positionY != null
      ? { x: first.positionX, y: first.positionY }
      : predecessor
        ? { x: predecessor.x + 348, y: predecessor.y }
        : { x: right, y: 0 });
  let group = incoming.map((t) => ({ taskId: t.id, x: t.positionX ?? 0, y: t.positionY ?? 0 }));
  if (group.some((a, i) => group.slice(0, i).some((b) => overlaps(a, b))))
    group = computeAutoLayout(incoming, dependencies);
  const origin = group.find((n) => n.taskId === first.id)!;
  // Clamp the translation, not individual cards, to preserve relative offsets.
  const limit = 10_000_000;
  const minX = Math.min(...group.map((n) => n.x)),
    maxX = Math.max(...group.map((n) => n.x));
  const minY = Math.min(...group.map((n) => n.y)),
    maxY = Math.max(...group.map((n) => n.y));
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
  const shift = (x: number, y: number) => {
    const dx = clamp(x - origin.x, -limit - minX, limit - maxX);
    const dy = clamp(y - origin.y, -limit - minY, limit - maxY);
    return group.map((n) => ({
      taskId: n.taskId,
      x: clamp(n.x + dx, -limit, limit),
      y: clamp(n.y + dy, -limit, limit)
    }));
  };
  const cells = new Map<string, TaskLayout[]>();
  for (const n of existingNodes) {
    const key = Math.floor(n.x / 260) + ',' + Math.floor(n.y / BUCKET_HEIGHT);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key)!.push(n);
  }
  const blocked = (n: TaskLayout) => {
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const key = Math.floor(n.x / 260) + i + ',' + (Math.floor(n.y / BUCKET_HEIGHT) + j);
        if (cells.get(key)?.some((b) => overlaps(n, b, 24))) return true;
      }
    return false;
  };
  for (let r = 0; r <= 12; r++)
    for (let dx = r; dx >= -r; dx--)
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const candidate = shift(anchor.x + dx * 284, anchor.y + dy * GRID_STEP_Y);
        if (!candidate.some(blocked)) return candidate;
      }
  const outside = shift(right + origin.x - minX, anchor.y);
  if (!outside.some(blocked)) return outside;
  // At the right boundary scan legal translations, including both endpoints.
  for (let y = -limit - minY; ; y = Math.min(y + GRID_STEP_Y, limit - maxY)) {
    for (let x = -limit - minX; ; x = Math.min(x + 284, limit - maxX)) {
      const candidate = shift(origin.x + x, origin.y + y);
      if (!candidate.some(blocked)) return candidate;
      if (x >= limit - maxX) break;
    }
    if (y >= limit - maxY) break;
  }
  throw new RangeError('No available layout position');
}
