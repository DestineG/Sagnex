import dagre from '@dagrejs/dagre';
import { computeTopologicalLayers } from './dag.js';
import type { TaskLayout } from '@sagnex/contracts';
const FLOW_NODE_WIDTH = 180,
  FLOW_NODE_HEIGHT = 90;
type FlowPosition = { x: number; y: number };
type Item = { id: string; nodeKind?: string; archivedAt?: string | null; positionX?: number; positionY?: number };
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

interface LaidOutComponent {
  width: number;
  height: number;
  nodeCount: number;
  originalIndex: number;
  head: boolean;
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
  const live = tasks.filter((t) => !t.archivedAt).sort((a, b) => compare(a.id, b.id));
  const nodeIds = live.map((t) => t.id);
  if (!nodeIds.length) return [];
  const heads = new Set(live.filter((t) => t.nodeKind === 'head').map((t) => t.id));
  const result = new Map<string, FlowPosition>();
  const nodeSet = new Set(nodeIds);
  const links = dependencies.filter(
    (d) => !d.retiredAt && nodeSet.has(d.sourceTaskId) && nodeSet.has(d.targetTaskId)
  );
  if (live.length > 300 || links.length > 900 || exceedsLayerBudget(nodeIds, links)) {
    const columns = Math.ceil(Math.sqrt((live.length * 1.6 * 130) / 228));
    return nodeIds.map((taskId, i) => ({ taskId, x: (i % columns) * 228, y: Math.floor(i / columns) * 130 }));
  }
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

  const singles = components.filter((c) => c.length === 1).flat();
  const laidOut: LaidOutComponent[] = components
    .filter((c) => c.length > 1)
    .map((compNodes, originalIndex) => {
      compNodes.sort(compare);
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
        head: compNodes.some((id) => heads.has(id)),
        positions: raw.map((p) => ({
          id: p.id,
          x: Math.round(p.x - minX),
          y: Math.round(p.y - minY)
        }))
      };
    });

  laidOut.sort(
    (a, b) =>
      Number(b.head) - Number(a.head) ||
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
    let targetRow = rows.find((row) => row.height >= comp.height && row.cursorX + comp.width <= targetWidth);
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

  const width = Math.max(0, ...rows.map((row) => row.cursorX - COMPONENT_GAP_X));
  const top = rows.length ? Math.max(...rows.map((row) => row.y + row.height)) + 128 : 0;
  const columns = width >= 1092 ? 5 : 4;
  singles.forEach((id, i) => result.set(id, { x: (i % columns) * 228, y: top + Math.floor(i / columns) * 130 }));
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
    Math.abs(a.x - b.x) < 180 + pad && Math.abs(a.y - b.y) < 90 + pad;
  const existing = new Map(existingNodes.map((n) => [n.taskId, n]));
  const ids = new Set(incoming.map((t) => t.id));
  const predecessor = dependencies
    .filter((d) => !d.retiredAt && ids.has(d.targetTaskId) && existing.has(d.sourceTaskId))
    .map((d) => existing.get(d.sourceTaskId)!)
    .sort((a, b) => compare(a.taskId, b.taskId))[0];
  const right = existingNodes.reduce((x, n) => Math.max(x, n.x + 228), 0);
  const first = incoming[0]!;
  const anchor =
    options ??
    (first.positionX != null && first.positionY != null
      ? { x: first.positionX, y: first.positionY }
      : predecessor
        ? { x: predecessor.x + 292, y: predecessor.y }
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
    const key = Math.floor(n.x / 204) + ',' + Math.floor(n.y / 114);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key)!.push(n);
  }
  const blocked = (n: TaskLayout) => {
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const key = Math.floor(n.x / 204) + i + ',' + (Math.floor(n.y / 114) + j);
        if (cells.get(key)?.some((b) => overlaps(n, b, 24))) return true;
      }
    return false;
  };
  for (let r = 0; r <= 12; r++)
    for (let dx = r; dx >= -r; dx--)
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const candidate = shift(anchor.x + dx * 228, anchor.y + dy * 130);
        if (!candidate.some(blocked)) return candidate;
      }
  const outside = shift(right + origin.x - minX, anchor.y);
  if (!outside.some(blocked)) return outside;
  // At the right boundary scan legal translations, including both endpoints.
  for (let y = -limit - minY; ; y = Math.min(y + 130, limit - maxY)) {
    for (let x = -limit - minX; ; x = Math.min(x + 228, limit - maxX)) {
      const candidate = shift(origin.x + x, origin.y + y);
      if (!candidate.some(blocked)) return candidate;
      if (x >= limit - maxX) break;
    }
    if (y >= limit - maxY) break;
  }
  throw new RangeError('No available layout position');
}
