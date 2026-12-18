import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as C from "@sagnex/contracts";
import { createDatabase, type DatabaseContext } from "./database.js";
import { SagnexStore } from "./store.js";
describe("v10 transactional kernel", () => {
  let db: DatabaseContext, s: SagnexStore;
  beforeEach(() => {
    db = createDatabase(":memory:");
    s = new SagnexStore(db);
  });
  afterEach(() => db.close());
  const tx = <T>(f: () => T) => s.write(undefined, {}, f);
  it("keeps Focus separate from execution and completes directly with successor suggestion", () => {
    const e = s.createEvent({ title: "Domain", kind: "domain" }),
      a = s.createTask(e.id, { title: "a" }),
      b = s.createTask(e.id, { title: "b" });
    s.createDependency(e.id, { sourceTaskId: a.id, targetTaskId: b.id });
    s.setFocus({ target: { type: "task", taskId: a.id } });
    expect(s.task(a.id)).toEqual(a);
    expect(s.getEvent(e.id).projectExecutionStatus).toBeNull();
    expect(() =>
      tx(() => s.transitionTask(b.id, { toStatus: "completed" })),
    ).toThrow();
    expect(s.getTaskHistory(b.id)).toHaveLength(0);
    const result = tx(() => s.transitionTask(a.id, { toStatus: "completed" }));
    expect(result.focusRemoved).toBe(true);
    expect(result.suggestedNextTasks.map((t) => t.id)).toEqual([b.id]);
    expect(s.getTaskHistory(a.id)).toHaveLength(1);
    tx(() => s.transitionTask(a.id, { toStatus: "completed" }));
    expect(s.getTaskHistory(a.id)).toHaveLength(1);
    expect(s.all("focus_items")).toHaveLength(0);
    s.setFocus({ target: { type: "event", eventId: e.id } });
    tx(() => s.transitionTask(b.id, { toStatus: "completed" }));
    expect(s.all("focus_items")).toHaveLength(1);
  });
  it("preserves execution timestamps/revisions during layout edits and applies CAS", () => {
    const e = s.createEvent({ title: "e" }),
      t = s.createTask(e.id, { title: "t" });
    s.updateLayout(e.id, {
      expectedLayoutRevision: s.getEvent(e.id).layoutRevision,
      expectedEpoch: s.getEvent(e.id).epoch,
      positions: [{ taskId: t.id, x: -12.75, y: 900 }],
    });
    expect(s.task(t.id)).toEqual({ ...t, positionX: -12.75, positionY: 900 });
    expect(() =>
      s.updateTask(t.id, { title: "bad", expectedRevision: 2 }),
    ).toThrow("Revision conflict");
    expect(s.task(t.id).title).toBe("t");
    const at = s.task(t.id).updatedAt;
    s.createComment({ taskId: t.id, content: "note" });
    expect(s.task(t.id).updatedAt).toBe(at);
  });
  it("enforces XOR and rejects archived Focus without changing task state", () => {
    const e = s.createEvent({ title: "e" }),
      t = s.createTask(e.id, { title: "t" });
    for (const table of ["focus_items", "comments"])
      expect(() =>
        s.insert(table, {
          id: crypto.randomUUID(),
          eventId: e.id,
          taskId: t.id,
          createdAt: new Date().toISOString(),
          ...(table === "comments" ? { kind: "note", content: "x" } : {}),
        }),
      ).toThrow();
    s.setFocus({ target: { type: "task", taskId: t.id } });
    tx(() => s.setArchived(e.id, true));
    expect(s.all("focus_items")).toHaveLength(0);
    expect(s.task(t.id).status).toBe("not_started");
    expect(() =>
      s.setFocus({ target: { type: "task", taskId: t.id } }),
    ).toThrow();
    s.setArchived(e.id, false);
    expect(s.all("focus_items")).toHaveLength(0);
  });
  it("moves UUIDs, comments, history, focus, relations and internal edges; rejects stale plans and unconfirmed boundary", () => {
    const a = s.createEvent({ title: "a" }),
      b = s.createEvent({ title: "b" }),
      x = s.createTask(a.id, { title: "x" }),
      y = s.createTask(a.id, { title: "y" }),
      z = s.createTask(a.id, { title: "z" });
    const internal = s.createDependency(a.id, {
        sourceTaskId: x.id,
        targetTaskId: y.id,
      }),
      boundary = s.createDependency(a.id, {
        sourceTaskId: y.id,
        targetTaskId: z.id,
      });
    const c = s.createComment({ taskId: x.id, content: "history" });
    s.transitionTask(x.id, { toStatus: "in_progress" });
    s.setFocus({ target: { type: "task", taskId: x.id } });
    const relation = s.setRelation({
      sourceEventId: b.id,
      kind: "contributes_to",
      targetTaskId: x.id,
    });
    const input = {
        sourceEventId: a.id,
        targetEventId: b.id,
        taskIds: [x.id, y.id],
      },
      preview = s.movePreview(input);
    const apply = {
      ...input,
      planHash: preview.planHash,
      expectedSourceRevision: preview.sourceRevision,
      expectedTargetRevision: preview.targetRevision,
    };
    expect(() => tx(() => s.moveApply(apply))).toThrow("Confirm boundary");
    expect(s.task(x.id).eventId).toBe(a.id);
    s.updateLayout(a.id, {
      expectedLayoutRevision: s.getEvent(a.id).layoutRevision,
      expectedEpoch: s.getEvent(a.id).epoch,
      positions: [{ taskId: x.id, x: 999, y: 0 }],
    });
    expect(() => tx(() => s.moveApply(apply))).toThrow("stale");
    const fresh = s.movePreview(input);
    const result = tx(() =>
      s.moveApply({
        ...apply,
        planHash: fresh.planHash,
        retireDependencyIds: [boundary.id],
        retirementReason: "Split project",
      }),
    );
    expect(result.moves).toHaveLength(2);
    expect(s.require("dependencies", internal.id).retiredAt).toBeNull();
    expect(s.require("dependencies", boundary.id).retirementReason).toBe(
      "Split project",
    );
    expect(s.commentsFor("task", x.id)).toEqual([c]);
    expect(s.getTaskHistory(x.id)[0]?.eventIdAtRecord).toBe(a.id);
    expect(s.focusWorkspace().projects[0]?.event.id).toBe(b.id);
    expect(
      s.hydrate(s.require("event_relations", relation.id)).targetTask?.eventId,
    ).toBe(b.id);
  });
  it("round trips every v4 table and rejects damaged or share backups without changing state", () => {
    const e = s.createEvent({ title: "e" }),
      t = s.createTask(e.id, { title: "t" });
    s.createComment({ eventId: e.id, content: "milestone", kind: "milestone" });
    s.createComment({ taskId: t.id, content: "task" });
    s.setFocus({ target: { type: "task", taskId: t.id } });
    s.transitionTask(t.id, { toStatus: "in_progress" });
    s.write("receipt", { x: 1 }, () => ({ ok: true }));
    const before = s.exportBackup();
    s.importBackup(before);
    const after = s.exportBackup();
    expect({ ...after, exportedAt: before.exportedAt }).toEqual(before);
    expect(() => s.importBackup({ ...before, taskLayouts: [] })).toThrow();
    expect(() => s.importBackup(s.exportEvent(e.id))).toThrow();
    expect(s.exportBackup().tasks).toEqual(before.tasks);
    C.eventShareBundleSchema.parse(s.exportEvent(e.id));
  });
  it("rolls back invalid atomic plans and dry runs; replays receipts without side effects", () => {
    const cycle = {
      title: "p",
      tasks: [
        { key: "a", title: "a" },
        { key: "b", title: "b" },
      ],
      edges: [
        { sourceKey: "a", targetKey: "b" },
        { sourceKey: "b", targetKey: "a" },
      ],
    };
    expect(() => tx(() => s.planEvent(cycle))).toThrow();
    expect(s.all("events")).toHaveLength(0);
    const dry = tx(() => s.planEvent({ title: "dry", dryRun: true }));
    expect(dry.dryRun).toBe(true);
    expect(s.all("events")).toHaveLength(0);
    const one = s.write("key", { title: "p" }, () =>
      s.createEvent({ title: "p" }),
    );
    expect(
      s.write("key", { title: "p" }, () => {
        throw new Error("must not execute");
      }),
    ).toEqual(one);
    expect(() => s.write("key", { title: "q" }, () => null)).toThrow(
      "Idempotency",
    );
    expect(s.all("events")).toHaveLength(1);
  });
});
