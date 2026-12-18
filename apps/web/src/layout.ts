import { computeAutoLayout as layout } from '@sagnex/core/layout';
export function computeAutoLayout(ids: readonly string[], edges: ReadonlyArray<readonly [string, string]>) {
  return new Map(
    layout(
      ids.map((id) => ({ id })),
      edges.map(([sourceTaskId, targetTaskId]) => ({ sourceTaskId, targetTaskId }))
    ).map(({ taskId, x, y }) => [taskId, { x, y }])
  );
}
