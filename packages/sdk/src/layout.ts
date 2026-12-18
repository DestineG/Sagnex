import { layoutActionInputSchema, type EventGraph } from '@sagnex/contracts';
import { computeAutoLayout } from '@sagnex/core/layout';

/** Local preview only. It deliberately carries no write preconditions. */
export function layoutEvent(graph: Pick<EventGraph, 'tasks' | 'dependencies'>) {
  return { positions: computeAutoLayout(graph.tasks, graph.dependencies) };
}

/** Apply via client.layoutAction so manual layouts are protected by default. */
export function reflowInput(graph: Pick<EventGraph, 'layoutRevision' | 'epoch'>, force = false) {
  return layoutActionInputSchema.parse({
    intent: 'reflow', force, epoch: graph.epoch, expectedLayoutRevision: graph.layoutRevision
  });
}
