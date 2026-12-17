import type { EventGraph, UpdateLayoutInput } from '@sagnex/contracts';
import { computeTopologicalLayers } from '@sagnex/core';
/** Deterministic layered layout; execution facts and revisions remain server-owned. */
export function layoutEvent(graph: EventGraph): UpdateLayoutInput {
  return { positions: computeTopologicalLayers(graph.tasks.filter(t => !t.archivedAt).map(t => t.id), graph.dependencies)
    .flatMap((layer, column) => layer.map((taskId, row) => ({ taskId, x: 80 + column * 320, y: 80 + row * 160 }))) };
}
