import type { Dependency, Task } from '@sagnex/contracts';
import { collectHeadDescendants } from '@sagnex/core';
import type { Node, Viewport } from '@xyflow/react';
import { FLOW_NODE_HEIGHT, FLOW_NODE_WIDTH } from '../taskNodeGeometry';

export function canvasTopics(tasks: Task[], edges: Dependency[], selected: string | null) {
  const liveHeads = tasks.filter((t) => !t.archivedAt && t.nodeKind === 'head');
  const headIds = new Set(liveHeads.map((h) => h.id));
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.retiredAt || !headIds.has(edge.sourceTaskId) || !headIds.has(edge.targetTaskId)) continue;
    const list = children.get(edge.sourceTaskId) ?? [];
    list.push(edge.targetTaskId);
    children.set(edge.sourceTaskId, list);
  }
  const topics = liveHeads.map((head) => {
    const ids = new Set([head.id, ...collectHeadDescendants(head.id, tasks, edges).map((t) => t.id)]);
    // The domain collector returns normal tasks only. Include nested heads along head-only paths.
    const heads = new Set([head.id]);
    for (const id of heads)
      for (const child of children.get(id) ?? []) {
        heads.add(child);
        ids.add(child);
      }
    return { head, ids };
  });
  const topic = topics.find((t) => t.head.id === selected);
  const focus = new Set(topic?.ids);
  const links = new Set<string>();
  if (selected && tasks.some((t) => t.id === selected)) {
    focus.add(selected);
    for (const edge of edges) {
      if (
        topic
          ? topic.ids.has(edge.sourceTaskId) &&
            topic.ids.has(edge.targetTaskId) &&
            (!headIds.has(edge.targetTaskId) || headIds.has(edge.sourceTaskId))
          : edge.sourceTaskId === selected || edge.targetTaskId === selected
      ) {
        focus.add(edge.sourceTaskId);
        focus.add(edge.targetTaskId);
        links.add(edge.id);
      }
    }
  }
  return { topics, focus, links };
}

export function CanvasTopics({
  model,
  nodes,
  viewport
}: {
  model: ReturnType<typeof canvasTopics>;
  nodes: Node[];
  viewport: Viewport;
}) {
  const points = new Map(nodes.map((n) => [n.id, n.position]));
  return (
    <svg className="canvas-topics" aria-hidden="true">
      <defs>
        {['muted', 'green'].map((tone) => (
          <marker
            key={tone}
            id={'topic-dot-' + tone}
            markerUnits="userSpaceOnUse"
            refX={4}
            refY={4}
            markerWidth={8}
            markerHeight={8}
          >
            <circle cx={4} cy={4} r={3.2} fill={tone === 'green' ? '#137A55' : '#7D93A5'} />
          </marker>
        ))}
      </defs>
      <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
        {model.topics.map(({ head, ids }) => {
          const boxes = [...ids].flatMap((id) => points.get(id) ?? []);
          if (boxes.length < 2) return null;
          const x = Math.min(...boxes.map((p) => p.x)) - 20;
          const y = Math.min(...boxes.map((p) => p.y)) - 20;
          const width = Math.max(...boxes.map((p) => p.x)) + FLOW_NODE_WIDTH + 20 - x;
          const height = Math.max(...boxes.map((p) => p.y)) + FLOW_NODE_HEIGHT + 20 - y;
          return (
            <g
              key={head.id}
              data-topic={head.id}
              opacity={model.focus.size && !model.focus.has(head.id) ? 0.25 : 1}
            >
              <rect
                x={x}
                y={y}
                width={width}
                height={height}
                rx={16}
                fill="rgba(19, 122, 85, 0.055)"
                stroke="rgba(19, 122, 85, 0.13)"
                strokeWidth={1}
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
