import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase, type DatabaseContext } from "./database.js";
import { SagnexStore } from "./store.js";
import { createApp } from "./app.js";
let db: DatabaseContext, s: SagnexStore;
beforeEach(() => {
  db = createDatabase(":memory:");
  s = new SagnexStore(db);
});
afterEach(() => db.close());
const plan = {
  title: "plan",
  tasks: [
    { key: "a", title: "A" },
    { key: "b", title: "B" },
  ],
  edges: [{ sourceKey: "a", targetKey: "b" }],
};
it("flushes once for plans, dry runs, successors, copy and archive, never for metadata", () => {
  const dry = s.planEvent({ ...plan, dryRun: true });
  expect(dry.graph.layoutRevision).toBe(2);
  expect(s.all("events")).toHaveLength(0);
  const graph = s.planEvent(plan).graph;
  expect(graph.layoutMode).toBe("auto");
  expect(graph.layoutRevision).toBe(2);
  expect(graph.tasks.map((t) => t.positionX).sort()).toEqual([0, 292]);
  const rev = () => s.getEvent(graph.id).layoutRevision;
  const a = graph.tasks.find((t) => t.title === "A")!;
  s.updateTask(a.id, { title: "new" });
  s.transitionTask(a.id, { toStatus: "in_progress" });
  s.createComment({ taskId: a.id, content: "note" });
  expect(rev()).toBe(2);
  const next = s.write("next", {}, () =>
    s.createSuccessorTask(a.id, { title: "C" }),
  );
  expect(rev()).toBe(3);
  expect(next.task).toEqual(s.task(next.task.id));
  expect(s.write("next", {}, () => null)).toEqual(next);
  s.updateTask(a.id, { nodeKind: "head" });
  expect(rev()).toBe(4);
  s.updateTask(a.id, { nodeKind: "head" });
  expect(rev()).toBe(4);
  expect(
    s.copyEvent(graph.id, { title: "copy", mode: "deep" }).layoutRevision,
  ).toBe(2);
  s.archiveTask(a.id, { archived: true });
  expect(rev()).toBe(5);
  s.archiveTask(a.id, { archived: false });
  expect(rev()).toBe(6);
});
it("guards PATCH and enforces action CAS, ownership and exact restore membership", async () => {
  const graph = s.planEvent(plan).graph,
    app = createApp(db);
  const url = "/api/events/" + graph.id + "/layout";
  const [a, b] = graph.tasks;
  const positions = [{ taskId: a!.id, x: 11, y: 12 }];
  const patch = (payload: object) =>
    app.inject({ method: "PATCH", url, payload });
  const action = (payload: object) =>
    app.inject({
      method: "POST",
      url: url + "/actions",
      payload: { epoch: graph.epoch, ...payload },
    });
  try {
    expect(
      (await app.inject({ method: "GET", url: "/api/health" })).json().version,
    ).toBe(12);
    expect((await patch({ positions })).statusCode).toBe(428);
    expect(
      (
        await patch({
          positions: [{ taskId: a!.id, x: a!.positionX, y: a!.positionY }],
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await action({ intent: "drag", positions, expectedLayoutRevision: 2 })
      ).json(),
    ).toMatchObject({ layoutMode: "manual", layoutRevision: 3 });
    expect(
      (await action({ intent: "drag", positions, expectedLayoutRevision: 2 }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await action({
          intent: "drag",
          positions: [{ taskId: crypto.randomUUID(), x: 1, y: 2 }],
          expectedLayoutRevision: 3,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await action({
          intent: "drag",
          positions: [...positions, ...positions],
          expectedLayoutRevision: 3,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await action({ intent: "reflow", expectedLayoutRevision: 3 })).json(),
    ).toMatchObject({ skipped: true, layoutRevision: 3 });
    expect(
      (
        await action({
          intent: "reflow",
          force: true,
          expectedLayoutRevision: 3,
        })
      ).json(),
    ).toMatchObject({ layoutMode: "auto", layoutRevision: 4 });
    expect(
      (
        await action({
          intent: "restore",
          positions,
          expectedLayoutRevision: 4,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await action({
          intent: "restore",
          positions: [...positions, { taskId: b!.id, x: 340, y: 0 }],
          expectedLayoutRevision: 4,
        })
      ).json(),
    ).toMatchObject({ layoutMode: "manual", layoutRevision: 5 });
    expect(s.getEvent(graph.id).revision).toBe(graph.revision);
    expect(
      (
        await patch({
          positions: [{ ...positions[0], x: 99 }],
          expectedLayoutRevision: 5,
          expectedEpoch: graph.epoch,
        })
      ).statusCode,
    ).toBe(204);
    expect(s.getEvent(graph.id).layoutRevision).toBe(6);
  } finally {
    await app.close();
  }
});
it("keeps manual cards fixed for additions, restores and multi-task moves and invalidates old preview", () => {
  const src = s.planEvent(plan).graph,
    dst = s.createEvent({ title: "target" });
  const old = s.createTask(dst.id, { title: "old" });
  const pin = (rev: number) =>
    s.layoutAction(dst.id, {
      intent: "drag",
      expectedLayoutRevision: rev,
      epoch: dst.epoch!,
      positions: [{ taskId: old.id, x: 0, y: 0 }],
    });
  pin(2);
  const child = s.createSuccessorTask(old.id, { title: "child" }).task;
  expect(child.positionX).toBe(292);
  s.archiveTask(child.id, { archived: true });
  const other = s.createTask(dst.id, {
    title: "new",
    positionX: 292,
    positionY: 0,
  });
  s.archiveTask(child.id, { archived: false });
  expect(
    s.task(child.id).positionY !== other.positionY ||
      s.task(child.id).positionX !== other.positionX,
  ).toBe(true);
  const input = {
    sourceEventId: src.id,
    targetEventId: dst.id,
    taskIds: src.tasks.map((t) => t.id),
  };
  const preview = s.movePreview(input);
  const apply = {
    ...input,
    expectedSourceRevision: preview.sourceRevision,
    expectedTargetRevision: preview.targetRevision,
    planHash: preview.planHash,
  };
  pin(preview.targetLayoutRevision!);
  expect(() => s.moveApply(apply)).toThrow("stale");
  const fresh = s.movePreview(input);
  const moved = s.moveApply({ ...apply, planHash: fresh.planHash });
  expect(moved.targetLayoutRevision).toBe(fresh.targetLayoutRevision! + 1);
  expect(moved.sourceLayoutRevision).toBe(fresh.sourceLayoutRevision! + 1);
  expect(s.task(old.id)).toMatchObject({ positionX: 0, positionY: 0 });
  for (const p of fresh.layouts)
    expect(s.task(p.taskId)).toMatchObject({ positionX: p.x, positionY: p.y });
  expect(Math.abs(moved.tasks[0]!.positionX - moved.tasks[1]!.positionX)).toBe(
    292,
  );
  const copy = s.copyEvent(dst.id, { title: "copy", mode: "shallow" });
  expect(copy.layoutMode).toBe("manual");
  expect(copy.tasks.map((t) => [t.positionX, t.positionY])).toEqual(
    s.getEvent(dst.id).tasks.map((t) => [t.positionX, t.positionY]),
  );
});

it("coalesces arbitrary topology edits and caches the final positions only", () => {
  const event = s.createEvent({ title: "batch" });
  const result = s.write("batch", {}, () => {
    const a = s.createTask(event.id, { title: "A" });
    const b = s.createTask(event.id, { title: "B" });
    const edge = s.createDependency(event.id, {
      sourceTaskId: b.id,
      targetTaskId: a.id,
    });
    return { a, b, edge };
  });
  expect(result.a.positionX - result.b.positionX).toBe(292);
  expect(s.getEvent(event.id).layoutRevision).toBe(2);
  expect(s.write("batch", {}, () => null)).toEqual(result);
  s.retireDependency(result.edge.id, { retirementReason: "retire" });
  expect(s.getEvent(event.id).layoutRevision).toBe(3);
  const before = s.getEvent(event.id);
  expect(() =>
    s.write(undefined, {}, () => {
      s.createTask(event.id, { title: "rollback" });
      throw Error("stop");
    }),
  ).toThrow("stop");
  expect(s.getEvent(event.id)).toEqual(before);
  s.updateTask(result.a.id, { description: "safe" });
  expect(s.getEvent(event.id).layoutRevision).toBe(3);
});

it("rejects cyclic initial batches and lays out large plans with a single revision", () => {
  expect(() =>
    s.planEvent({
      ...plan,
      edges: [...plan.edges, { sourceKey: "b", targetKey: "a" }],
    }),
  ).toThrow("Dependency cycle");
  expect(s.all("events")).toHaveLength(0);
  const tasks = Array.from({ length: 301 }, (_, i) => ({
    key: String(i),
    title: String(i),
  }));
  const graph = s.planEvent({
    title: "large",
    tasks,
    edges: tasks
      .slice(1)
      .map((_, i) => ({ sourceKey: String(i), targetKey: String(i + 1) })),
  }).graph;
  expect(graph.layoutRevision).toBe(2);
  expect(graph.dependencies).toHaveLength(300);
  expect(
    new Set(graph.tasks.map((t) => t.positionX + "," + t.positionY)).size,
  ).toBe(301);
});

it("requires both PATCH preconditions even when import resets the revision to the same value", async () => {
  const { id, tasks } = s.planEvent(plan).graph;
  s.importBackup(s.exportBackup());
  const before = s.getEvent(id);
  s.importBackup(s.exportBackup());
  const after = s.getEvent(id);
  expect(after.layoutRevision).toBe(before.layoutRevision);
  expect(after.epoch).not.toBe(before.epoch);
  const app = createApp(db);
  const positions = [{ taskId: tasks[0]!.id, x: 21, y: 22 }];
  const patch = (input: object) =>
    app.inject({
      method: "PATCH",
      url: "/api/events/" + id + "/layout",
      payload: { positions, ...input },
    });
  try {
    expect((await patch({ expectedLayoutRevision: 1 })).statusCode).toBe(428);
    expect((await patch({ expectedEpoch: after.epoch })).statusCode).toBe(428);
    expect(
      (await patch({ expectedLayoutRevision: 1, expectedEpoch: before.epoch }))
        .statusCode,
    ).toBe(409);
    expect(
      (await patch({ expectedLayoutRevision: 2, expectedEpoch: after.epoch }))
        .statusCode,
    ).toBe(409);
    expect(s.getEvent(id)).toEqual(after);
  } finally {
    await app.close();
  }
});
it("replays refreshed reflow CAS once but rejects exported or stale receipts", async () => {
  const graph = s.planEvent(plan).graph;
  const app = createApp(db);
  const send = (
    expectedLayoutRevision: number,
    force = false,
    epoch = graph.epoch,
  ) =>
    app.inject({
      method: "POST",
      url: "/api/events/" + graph.id + "/layout/actions",
      headers: { "idempotency-key": "reflow-once" },
      payload: {
        intent: "reflow",
        expectedLayoutRevision,
        epoch,
        force,
      },
    });
  try {
    const first = await send(2);
    expect(first.statusCode).toBe(200);
    expect((await send(3)).json()).toEqual(first.json());
    expect((await send(3, true)).statusCode).toBe(409);
    expect(s.getEvent(graph.id).layoutRevision).toBe(3);
    const backup = s.exportBackup();
    s.importBackup(backup);
    expect((await send(2)).statusCode).toBe(409);
    const retry = await send(1, false, s.getEvent(graph.id).epoch);
    expect(retry.statusCode).toBe(409);
    expect(retry.json().error.code).toBe("REVISION_CONFLICT");
    db.raw
      .prepare(
        "UPDATE operation_receipts SET response_json=? WHERE operation_key=?",
      )
      .run(JSON.stringify({ status: 200, body: first.json() }), "reflow-once");
    expect((await send(2)).statusCode).toBe(409);
    expect(s.getEvent(graph.id).layoutRevision).toBe(1);
  } finally {
    await app.close();
  }
});
it("keeps outer layout and readbacks when a nested dry run rolls back", () => {
  const event = s.createEvent({ title: "outer" });
  const tasks = s.write(undefined, {}, () => {
    const pair = ["a", "b"].map((title) => s.createTask(event.id, { title }));
    expect(s.planEvent({ ...plan, dryRun: true }).graph.layoutRevision).toBe(2);
    expect(s.getEvent(event.id).layoutRevision).toBe(1);
    return pair;
  });
  expect(s.getEvent(event.id).layoutRevision).toBe(2);
  expect(new Set(tasks.map((t) => t.positionX)).size).toBe(2);
  for (const task of tasks) expect(task).toEqual(s.task(task.id));
});
it("guards explicit manual hints and archived parents near the canvas boundary", () => {
  const e = s.createEvent({ title: "edge" });
  const old = s.createTask(e.id, { title: "old" });
  const x = 10_000_000;
  s.layoutAction(e.id, {
    intent: "drag",
    expectedLayoutRevision: 2,
    epoch: e.epoch!,
    positions: [{ taskId: old.id, x, y: 0 }],
  });
  const added = s.createTask(e.id, { title: "new" });
  const hinted = s.createTask(e.id, {
    title: "hint",
    positionX: x,
    positionY: 0,
  });
  expect(s.task(old.id).positionX).toBe(x);
  const tasks = [s.task(old.id), added, hinted];
  for (const t of tasks) expect(Math.abs(t.positionX)).toBeLessThanOrEqual(x);
  expect(
    new Set(tasks.map((t) => [t.positionX, t.positionY].join())).size,
  ).toBe(3);
  s.archiveTask(added.id, { archived: true });
  s.updateEvent(e.id, { archived: true });
  expect(() => s.archiveTask(added.id, { archived: false })).toThrow();
  expect(s.task(added.id).archivedAt).toBeTruthy();
});
