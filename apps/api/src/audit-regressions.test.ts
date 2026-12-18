import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { createDatabase, type DatabaseContext } from "./database.js";
import { SagnexStore } from "./store.js";
import { Queries } from "./queries.js";
import { createApp } from "./app.js";
import { isDestructiveApiTokenRoute } from "./auth.js";
import { BackupScheduler } from "./backupScheduler.js";
import { WebDavService } from "./webdav.js";
import {
  mkdtempSync,
  writeFileSync,
  existsSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as C from "@sagnex/contracts";
let db: DatabaseContext, s: SagnexStore, q: Queries;
beforeEach(() => {
  db = createDatabase(":memory:");
  s = new SagnexStore(db);
  q = new Queries(s);
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});
const error = { statusCode: 409, code: "ARCHIVED_ENTITY" };
describe("Phase 3 audit regressions", () => {
  it("populates full DAG previews, fallback focus and latest comments per live task", () => {
    const e = s.createEvent({ title: "project" }),
      tasks = Array.from({ length: 22 }, (_, i) =>
        s.createTask(e.id, { title: String(i) }),
      );
    const a = tasks[20]!,
      b = tasks[21]!,
      edge = s.createDependency(e.id, {
        sourceTaskId: a.id,
        targetTaskId: b.id,
      });
    s.transitionTask(a.id, { toStatus: "in_progress" });
    s.transitionTask(b.id, {
      toStatus: "in_progress",
      confirmSoftDependencies: true,
    });
    s.transitionTask(b.id, { toStatus: "paused" });
    for (let i = 0; i < 4; i++) {
      const c = s.createComment({ taskId: a.id, content: String(i) });
      s.update("comments", c.id, {
        createdAt: `2026-01-0${i + 1}T00:00:00.000Z`,
      });
    }
    const hidden = s.createComment({ taskId: tasks[0]!.id, content: "hidden" });
    s.archiveTask(tasks[0]!.id, { archived: true });
    const ec = s.createComment({ eventId: e.id, content: "event" });
    s.setFocus({ target: { type: "event", eventId: e.id } });
    for (const result of [
      s.getEvent(e.id),
      s.focusWorkspace().projects[0]!.event,
    ]) {
      expect(result.previewTasks).toHaveLength(21);
      expect(result.previewDependencies.map((d) => d.id)).toContain(edge.id);
      expect(result.previewFocusTaskId).toBe(a.id);
      expect(
        result.previewLatestComments
          .filter((c) => c.taskId === a.id)
          .map((c) => c.content),
      ).toEqual(["3", "2", "1"]);
      expect(result.previewLatestComments.map((c) => c.id)).toContain(ec.id);
      expect(result.previewLatestComments.map((c) => c.id)).not.toContain(
        hidden.id,
      );
    }
    s.transitionTask(a.id, { toStatus: "paused" });
    s.update("tasks", b.id, { statusChangedAt: "2099-01-01T00:00:00.000Z" });
    expect(s.getEvent(e.id).previewFocusTaskId).toBe(b.id);
  });
  it("recognizes localized collection Inbox and searches summaries", () => {
    s.createEvent({ title: "Inbox", kind: "project" });
    const inbox = s.createEvent({
      title: " Inbox（收件箱） ",
      kind: "collection",
      summary: "unique-retrospective",
    });
    s.createTask(inbox.id, { title: "pending" });
    expect(s.focusWorkspace()).toMatchObject({
      inboxEventId: inbox.id,
      inboxPendingCount: 1,
    });
    expect(
      s.listEvents({ search: "unique-retrospective" }).events.map((e) => e.id),
    ).toEqual([inbox.id]);
    expect(
      q.search({ q: "unique-retrospective" }).events.map((e) => e.id),
    ).toEqual([inbox.id]);
  });
  it("orders comments and state history newest first", () => {
    const e = s.createEvent({ title: "e" }),
      t = s.createTask(e.id, { title: "t" });
    const old = s.createComment({ taskId: t.id, content: "old" }),
      recent = s.createComment({ taskId: t.id, content: "new" });
    s.update("comments", old.id, { createdAt: "2020-01-01T00:00:00.000Z" });
    expect(s.commentsFor("task", t.id)[0]?.id).toBe(recent.id);
    s.transitionTask(t.id, { toStatus: "in_progress" });
    const first = s.getTaskHistory(t.id)[0]!;
    s.update("task_state_changes", first.id, {
      changedAt: "2020-01-01T00:00:00.000Z",
    });
    s.transitionTask(t.id, { toStatus: "paused" });
    expect(s.getTaskHistory(t.id).map((c) => c.toStatus)).toEqual([
      "paused",
      "in_progress",
    ]);
  });
  it("keeps old governance projects in review and defaults timeline to full history", () => {
    const stalled = s.createEvent({ title: "stalled" }),
      done = s.createEvent({ title: "done" });
    const a = s.createTask(stalled.id, { title: "done" });
    s.createTask(stalled.id, { title: "pending" });
    s.transitionTask(a.id, { toStatus: "completed" });
    const b = s.createTask(done.id, { title: "done" });
    s.transitionTask(b.id, { toStatus: "completed" });
    const comment = s.createComment({
      eventId: stalled.id,
      content: "old milestone",
      kind: "milestone",
    });
    s.update("comments", comment.id, { createdAt: "2001-01-01T00:00:00.000Z" });
    for (const e of [stalled, done])
      s.update("events", e.id, { updatedAt: "2000-01-01T00:00:00.000Z" });
    const review = C.reviewDigestResponseSchema.parse(q.temporal({}));
    expect(review.stalledProjects.map((e) => e.id)).toContain(stalled.id);
    expect(review.readyToArchiveProjects.map((e) => e.id)).toContain(done.id);
    const timeline = C.timelineResponseSchema.parse(q.temporal({}, true));
    expect(timeline.since).toBe("1970-01-01T00:00:00.000Z");
    expect(timeline.comments.map((c) => c.id)).toContain(comment.id);
    expect(
      C.timelineResponseSchema.parse(
        q.temporal({ since: "2020-01-01T00:00:00.000Z" }, true),
      ).comments,
    ).toEqual([]);
  });
  it("paginates by descending timestamp then ID without losing cross-table ties", () => {
    const e = s.createEvent({ title: "e" }),
      t = s.createTask(e.id, { title: "t" });
    s.update("events", e.id, { updatedAt: "2000-01-01T00:00:00.000Z" });
    const ids = [
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      "00000000-0000-4000-8000-000000000001",
    ];
    for (const [i, id] of ids.entries())
      s.insert("comments", {
        id,
        eventId: e.id,
        taskId: null,
        kind: "note",
        content: String(i),
        createdAt: `2020-01-0${i + 1}T00:00:00.000Z`,
        eventIdAtRecord: null,
      });
    s.insert("task_state_changes", {
      id: ids[1],
      taskId: t.id,
      fromStatus: "not_started",
      toStatus: "in_progress",
      comment: null,
      changedAt: "2020-01-02T00:00:00.000Z",
      eventIdAtRecord: e.id,
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = C.timelineResponseSchema.parse(
        q.temporal(
          {
            since: "2020-01-01T00:00:00.000Z",
            until: "2020-01-03T00:00:00.000Z",
            limit: 1,
            cursor,
          },
          true,
        ),
      );
      seen.push(
        ...page.stateChanges.map((c) => "state:" + c.id),
        ...page.comments.map((c) => "comment:" + c.id),
      );
      cursor = page.cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([
      "state:" + ids[1],
      "comment:" + ids[1],
      "comment:" + ids[0],
    ]);
    expect(() => q.temporal({ cursor: "garbage" })).toThrow("游标");
  });
  it("orders completed task pages by execution update time", () => {
    const e = s.createEvent({ title: "e" }),
      old = s.createTask(e.id, { title: "old" }),
      recent = s.createTask(e.id, { title: "recent" });
    for (const [i, t] of [old, recent].entries())
      s.update("tasks", t.id, {
        status: "completed",
        updatedAt: `2020-01-0${i + 1}T00:00:00.000Z`,
      });
    const result = C.reviewDigestResponseSchema.parse(
      q.temporal({
        since: "2020-01-01T00:00:00.000Z",
        until: "2020-01-03T00:00:00.000Z",
        limit: 1,
      }),
    );
    expect(result.completedTasks.map((t) => t.id)).toEqual([recent.id]);
  });
  it("protects every audited write under archived parents, while allowing explicit restores", () => {
    const e = s.createEvent({ title: "e" }),
      a = s.createTask(e.id, { title: "a" }),
      b = s.createTask(e.id, { title: "b" }),
      d = s.createDependency(e.id, { sourceTaskId: a.id, targetTaskId: b.id });
    s.setArchived(e.id, true);
    const before = s.exportBackup();
    const actions = [
      () => s.updateEvent(e.id, { title: "x" }),
      () => s.updateTask(a.id, { title: "x" }),
      () => s.archiveTask(a.id, {}),
      () => s.transitionTask(a.id, { toStatus: "completed" }),
      () => s.updateLayout(e.id, { positions: [{ taskId: a.id, x: 9, y: 9 }] }),
      () =>
        s.createDependency(e.id, { sourceTaskId: b.id, targetTaskId: a.id }),
      () => s.retireDependency(d.id, { retirementReason: "x" }),
      () => s.createComment({ eventId: e.id, content: "x" }),
      () => s.createComment({ taskId: a.id, content: "x" }),
    ];
    for (const action of actions) {
      try {
        action();
        throw new Error("write unexpectedly passed");
      } catch (e) {
        expect(e).toMatchObject(error);
      }
    }
    expect(s.exportBackup().events).toEqual(before.events);
    expect(s.exportBackup().tasks).toEqual(before.tasks);
    expect(() => s.archiveTask(a.id, { archived: false })).toThrow(
      expect.objectContaining(error),
    );
    s.updateEvent(e.id, { archived: false, title: "restored" });
    expect(s.getEvent(e.id).title).toBe("restored");
  });
  it("protects soft archived tasks but permits restoration", () => {
    const e = s.createEvent({ title: "e" }),
      t = s.createTask(e.id, { title: "t" });
    s.archiveTask(t.id, {});
    for (const f of [
      () => s.updateTask(t.id, { title: "x" }),
      () => s.transitionTask(t.id, { toStatus: "completed" }),
      () => s.createComment({ taskId: t.id, content: "x" }),
    ])
      expect(f).toThrow(expect.objectContaining(error));
    s.archiveTask(t.id, { archived: false });
    expect(s.updateTask(t.id, { title: "restored" }).title).toBe("restored");
  });
  it("copies live skeletons for shallow and preserves state/comments for deep", () => {
    const e = s.createEvent({ title: "e" }),
      a = s.createTask(e.id, { title: "a" }),
      b = s.createTask(e.id, { title: "b" }),
      hidden = s.createTask(e.id, { title: "hidden" });
    s.archiveTask(hidden.id, {});
    s.createDependency(e.id, { sourceTaskId: a.id, targetTaskId: b.id });
    s.transitionTask(a.id, { toStatus: "completed" });
    s.createComment({ taskId: a.id, content: "task note" });
    s.createComment({ eventId: e.id, content: "event note" });
    for (const mode of ["shallow", "deep"] as const) {
      const copy = s.copyEvent(e.id, { title: mode, mode });
      expect(copy.tasks).toHaveLength(2);
      expect(copy.dependencies).toHaveLength(1);
      const copied = copy.tasks.find((t) => t.title === "a")!;
      expect(copied.status).toBe(mode === "deep" ? "completed" : "not_started");
      const history = s.getTaskHistory(copied.id);
      expect(history).toHaveLength(mode === "deep" ? 1 : 0);
      if (mode === "deep") {
        const original = s.getTaskHistory(a.id)[0]!;
        expect(history[0]).toEqual({
          ...original,
          id: expect.not.stringMatching(original.id),
          taskId: copied.id,
          eventIdAtRecord: copy.id,
        });
      }
      expect(s.commentsFor("task", copied.id).length).toBe(
        mode === "deep" ? 1 : 0,
      );
      expect(copy.eventComments.length).toBe(mode === "deep" ? 1 : 0);
    }
  });
  it("permanently deletes archived owned data over HTTP and preserves other events and labels", async () => {
    const e = s.createEvent({ title: "purge" }),
      other = s.createEvent({ title: "keep" }),
      label = s.createLabel({ name: "label", color: "#112233" });
    s.updateEvent(e.id, { labelIds: [label.id] });
    const a = s.createTask(e.id, { title: "a" }),
      b = s.createTask(e.id, { title: "b" });
    s.createDependency(e.id, { sourceTaskId: a.id, targetTaskId: b.id });
    s.createComment({ taskId: a.id, content: "note" });
    s.transitionTask(a.id, { toStatus: "completed" });
    s.setRelation({
      sourceEventId: e.id,
      kind: "follows",
      targetEventId: other.id,
    });
    s.setArchived(e.id, true);
    const app = createApp(db);
    try {
      const r = await app.inject({
        method: "DELETE",
        url: "/api/events/" + e.id,
      });
      expect(r.statusCode, r.body).toBe(204);
      expect(s.all("events").map((e) => e.id)).toEqual([other.id]);
      for (const table of [
        "tasks",
        "comments",
        "task_state_changes",
        "dependencies",
        "task_layouts",
        "event_labels",
        "event_relations",
      ])
        expect(s.all(table)).toEqual([]);
      expect(s.listLabels()).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
  it("blocks external relation/move references with Chinese conflicts and rolls back failed deletion", () => {
    const e = s.createEvent({ title: "e" }),
      other = s.createEvent({ title: "other" }),
      t = s.createTask(other.id, { title: "external" });
    s.setArchived(e.id, true);
    const r = s.setRelation({
      sourceEventId: other.id,
      kind: "follows",
      targetEventId: e.id,
    });
    expect(() => s.deleteArchivedEvent(e.id)).toThrow(/其他事件/);
    s.delete("event_relations", r.id);
    s.insert("task_moves", {
      id: crypto.randomUUID(),
      taskId: t.id,
      fromEventId: e.id,
      toEventId: other.id,
      movedAt: new Date().toISOString(),
      operationKey: null,
    });
    expect(() => s.deleteArchivedEvent(e.id)).toThrow(/其他事件/);
    expect(s.all("events")).toHaveLength(2);
    const isolated = s.createEvent({ title: "isolated" }),
      own = s.createTask(isolated.id, { title: "own" });
    s.createComment({ taskId: own.id, content: "keep on rollback" });
    s.setArchived(isolated.id, true);
    db.raw.exec(
      "CREATE TRIGGER fail_purge BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'injected'); END",
    );
    expect(() => s.deleteArchivedEvent(isolated.id)).toThrow("injected");
    expect(s.task(own.id)).toBeDefined();
    expect(s.commentsFor("task", own.id)).toHaveLength(1);
  });
  it("keeps destructive route-template guards independent from path matching", () => {
    for (const route of [
      "/api/tasks/:id",
      "/api/comments/:id",
      "/api/task-comments/:id",
    ])
      expect(isDestructiveApiTokenRoute("DELETE", "/unrelated", route)).toBe(
        true,
      );
  });
  it("does not schedule or write backups for a default memory app", async () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const backup = vi.spyOn(db.raw, "backup");
    const app = createApp(db);
    try {
      expect(vi.getTimerCount()).toBe(0);
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(backup).not.toHaveBeenCalled();
      const r = await app.inject({
        method: "POST",
        url: "/api/backups/auto-run",
      });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({
        lastLocalBackupAt: null,
        localFileCount: 0,
      });
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(backup).not.toHaveBeenCalled();
    } finally {
      setIntervalSpy.mockRestore();
      await app.close();
    }
  });
  it("tolerates missing expired SQLite files and updates backup status", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sagnex-audit-")),
      id = crypto.randomUUID();
    writeFileSync(
      join(dir, id + ".json"),
      JSON.stringify({ id, createdAt: "2000-01-01T00:00:00.000Z" }),
    );
    const scheduler = new BackupScheduler(
      db,
      dir,
      new WebDavService(db, s),
      false,
    );
    try {
      const status = await scheduler.run();
      expect(status.localFileCount).toBe(1);
      expect(existsSync(join(dir, id + ".json"))).toBe(false);
      expect(
        JSON.parse(readFileSync(join(dir, "status.json"), "utf8"))
          .lastLocalBackupAt,
      ).toBe(status.lastLocalBackupAt);
    } finally {
      await scheduler.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
