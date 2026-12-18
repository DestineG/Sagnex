import * as C from "@sagnex/contracts";
import {
  calculateEventExecution,
  collectFocusWorkspace,
  validateTaskTransition,
  detectCycle,
  planTaskMove,
  adaptBackupV3ToV4,
  validateBackupV4Integrity,
  hydrateDerivedTasks,
  isHeadNode,
  resolveEffectivePrerequisites,
  resolveEffectiveSuccessors,
} from "@sagnex/core";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseContext } from "./database.js";
import { sanitizeLabelIcon } from "./label-icon.js";
const now = () => new Date().toISOString();
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const camel = (s: string) =>
  s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
export class StoreError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public details?: unknown,
    public code = "VALIDATION_ERROR",
  ) {
    super(message);
  }
}
const tables = {
  events: "events",
  labels: "labels",
  eventLabels: "event_labels",
  tasks: "tasks",
  taskLayouts: "task_layouts",
  dependencies: "dependencies",
  taskStateChanges: "task_state_changes",
  comments: "comments",
  focusItems: "focus_items",
  eventRelations: "event_relations",
  taskMoves: "task_moves",
  operationReceipts: "operation_receipts",
} as const;
export class SagnexStore {
  constructor(
    public context: DatabaseContext,
    private options: { backupDirectory?: string } = {},
  ) {}
  getBackupDirectory() {
    return (
      this.options.backupDirectory ??
      (this.context.path === ":memory:"
        ? null
        : join(dirname(this.context.path), "backups"))
    );
  }
  all<T = any>(table: string, where = "1", args: unknown[] = []): T[] {
    return this.context.raw
      .prepare(`SELECT * FROM ${table} WHERE ${where}`)
      .all(...args)
      .map((r) =>
        Object.fromEntries(
          Object.entries(r as object).map(([k, v]) => [camel(k), v]),
        ),
      ) as T[];
  }
  insert(table: string, row: Record<string, any>) {
    const keys = Object.keys(row);
    this.context.raw
      .prepare(
        `INSERT INTO ${table} (${keys.map(snake).join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
      )
      .run(...Object.values(row));
    return row;
  }
  update(table: string, id: string, row: Record<string, any>) {
    const keys = Object.keys(row);
    if (keys.length)
      this.context.raw
        .prepare(
          `UPDATE ${table} SET ${keys.map((k) => snake(k) + "=?").join(",")} WHERE id=?`,
        )
        .run(...Object.values(row), id);
  }
  require<T = any>(table: string, id: string): T {
    const row = this.all<T>(table, "id=?", [id])[0];
    if (!row) throw new StoreError(404, "Not found", undefined, "NOT_FOUND");
    return row;
  }
  cas(row: { revision: number }, expected?: number) {
    if (expected !== undefined && row.revision !== expected)
      throw new StoreError(
        409,
        "Revision conflict",
        { actualRevision: row.revision },
        "REVISION_CONFLICT",
      );
  }
  touch(id: string) {
    this.context.raw
      .prepare("UPDATE events SET revision=revision+1,updated_at=? WHERE id=?")
      .run(now(), id);
  }
  write<T>(key: string | undefined, request: unknown, action: () => T): T {
    return this.context.raw.transaction(() => {
      const hash = createHash("sha256")
        .update(JSON.stringify(canonical(request)))
        .digest("hex");
      if (key !== undefined) {
        if (!key.trim()) throw new StoreError(400, "Empty idempotency key");
        const receipt = this.all("operation_receipts", "operation_key=?", [
          key,
        ])[0];
        if (receipt) {
          if (receipt.requestHash !== hash)
            throw new StoreError(
              409,
              "Idempotency key conflict",
              undefined,
              "IDEMPOTENCY_CONFLICT",
            );
          return JSON.parse(receipt.responseJson) as T;
        }
      }
      const result = action();
      if (key)
        this.insert("operation_receipts", {
          operationKey: key,
          requestHash: hash,
          responseJson: JSON.stringify(result),
          createdAt: now(),
        });
      return result;
    })();
  }
  replay<T>(
    key: string | undefined,
    request: unknown,
  ): { found: false } | { found: true; value: T } {
    if (key === undefined) return { found: false };
    if (!key.trim()) throw new StoreError(400, "Empty idempotency key");
    const receipt = this.all("operation_receipts", "operation_key=?", [key])[0];
    if (!receipt) return { found: false };
    const hash = createHash("sha256")
      .update(JSON.stringify(canonical(request)))
      .digest("hex");
    if (hash !== receipt.requestHash)
      throw new StoreError(
        409,
        "Idempotency key conflict",
        undefined,
        "IDEMPOTENCY_CONFLICT",
      );
    return { found: true, value: JSON.parse(receipt.responseJson) as T };
  }
  rawTasks(eventId?: string): C.Task[] {
    return this.all<C.TaskRecord>(
      "tasks",
      eventId ? "event_id=?" : "1",
      eventId ? [eventId] : [],
    ).map((t) => {
      const l = this.all("task_layouts", "task_id=?", [t.id])[0];
      return {
        ...t,
        nodeKind: t.nodeKind ?? "task",
        positionX: l.x,
        positionY: l.y,
      };
    });
  }
  tasks(eventId?: string): C.Task[] {
    const raw = this.rawTasks(eventId);
    const deps = this.all<C.Dependency>("dependencies", "retired_at IS NULL");
    return hydrateDerivedTasks(raw, deps);
  }
  task(id: string): C.Task {
    const t = this.require<C.TaskRecord>("tasks", id);
    const allInEvent = this.tasks(t.eventId);
    return allInEvent.find((x) => x.id === id)!;
  }
  assertEventWritable(id: string) {
    if (this.require<C.EventRecord>("events", id).archivedAt)
      throw new StoreError(
        409,
        "已归档事件不可修改，请先恢复",
        undefined,
        "ARCHIVED_ENTITY",
      );
  }
  assertTaskWritable(task: C.Task) {
    this.assertEventWritable(task.eventId);
    if (task.archivedAt)
      throw new StoreError(
        409,
        "已归档任务不可修改，请先恢复",
        undefined,
        "ARCHIVED_ENTITY",
      );
  }
  summary(id: string, preview = false): C.EventSummary {
    const e = this.require<C.EventRecord>("events", id),
      tasks = this.tasks(id).filter((t) => !t.archivedAt),
      items = this.all<C.FocusItem>(
        "focus_items",
        "event_id=? OR task_id IN (SELECT id FROM tasks WHERE event_id=?)",
        [id, id],
      );
    return {
      ...e,
      ...calculateEventExecution(e.kind, tasks),
      labels: this.listLabels().filter(
        (l) =>
          this.all("event_labels", "event_id=? AND label_id=?", [id, l.id])
            .length,
      ),
      isFocused: items.length > 0,
      isEventFocused: items.some((i) => i.eventId === id),
      focusedTaskIds: items.flatMap((i) => (i.taskId ? [i.taskId] : [])),
      previewTasks: preview ? tasks : [],
      previewDependencies: preview
        ? this.all<C.Dependency>(
            "dependencies",
            "retired_at IS NULL AND source_task_id IN (SELECT id FROM tasks WHERE event_id=?) AND target_task_id IN (SELECT id FROM tasks WHERE event_id=?)",
            [id, id],
          ).filter(
            (d) =>
              tasks.some((t) => t.id === d.sourceTaskId) &&
              tasks.some((t) => t.id === d.targetTaskId),
          )
        : [],
      previewFocusTaskId: preview
        ? (items.find((i) => i.taskId && tasks.some((t) => t.id === i.taskId))
            ?.taskId ??
          [...tasks]
            .filter((t) => t.status === "in_progress" || t.status === "paused")
            .sort(
              (a, b) =>
                (a.status === "in_progress" ? 0 : 1) -
                  (b.status === "in_progress" ? 0 : 1) ||
                b.statusChangedAt.localeCompare(a.statusChangedAt) ||
                b.id.localeCompare(a.id),
            )[0]?.id ??
          null)
        : null,
      previewLatestComments: preview
        ? [
            ...this.commentsFor("event", id).slice(0, 3),
            ...tasks.flatMap((t) => this.commentsFor("task", t.id).slice(0, 3)),
          ].sort(
            (a, b) =>
              b.createdAt.localeCompare(a.createdAt) ||
              b.id.localeCompare(a.id),
          )
        : [],
    };
  }
  getEvent(id: string): C.EventGraph {
    const tasks = this.tasks(id);
    return {
      ...this.summary(id, true),
      tasks,
      dependencies: this.all<C.Dependency>(
        "dependencies",
        "source_task_id IN (SELECT id FROM tasks WHERE event_id=?) OR target_task_id IN (SELECT id FROM tasks WHERE event_id=?)",
        [id, id],
      ),
      eventComments: this.commentsFor("event", id),
      relations: this.all<C.EventRelation>(
        "event_relations",
        "source_event_id=? OR target_event_id=? OR target_task_id IN (SELECT id FROM tasks WHERE event_id=?)",
        [id, id, id],
      ).map((r) => this.hydrate(r, id)),
    };
  }
  listEvents(input: C.ListEventsQuery = {}) {
    const q = C.listEventsQuerySchema.parse(input);
    const clauses = ["id > ?"],
      args: unknown[] = [q.cursor ?? ""];
    for (const key of ["kind", "priority"] as const)
      if (q[key]) {
        clauses.push(`${key}=?`);
        args.push(q[key]);
      }
    if (q.archived !== undefined)
      clauses.push(`archived_at IS ${q.archived ? "NOT " : ""}NULL`);
    if (q.search) {
      clauses.push("(title LIKE ? OR description LIKE ? OR summary LIKE ?)");
      args.push(...Array(3).fill("%" + q.search + "%"));
    }
    if (q.labelId) {
      clauses.push(
        "id IN (SELECT event_id FROM event_labels WHERE label_id=?)",
      );
      args.push(q.labelId);
    }
    const results: C.EventSummary[] = [];
    const rows = this.context.raw
      .prepare(
        `SELECT id FROM events WHERE ${clauses.join(" AND ")} ORDER BY id`,
      )
      .iterate(...args) as Iterable<{ id: string }>;
    for (const row of rows) {
      const e = this.summary(row.id, q.preview);
      if (
        (q.focused !== undefined && e.isFocused !== q.focused) ||
        (q.active !== undefined &&
          (e.activityState === "active") !== q.active) ||
        (q.activityState && e.activityState !== q.activityState) ||
        (q.projectExecutionStatus &&
          e.projectExecutionStatus !== q.projectExecutionStatus)
      )
        continue;
      results.push(e);
      if (results.length > q.limit) break;
    }
    const more = results.length > q.limit;
    return {
      events: results.slice(0, q.limit),
      cursor: more ? results[q.limit - 1]!.id : null,
    };
  }
  createEvent(input: C.CreateEventInput) {
    const p = C.createEventInputSchema.parse(input),
      at = now(),
      id = randomUUID();
    this.insert("events", {
      id,
      title: p.title,
      description: p.description,
      kind: p.kind,
      priority: p.priority,
      summary: p.summary,
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
      revision: 1,
    });
    for (const labelId of p.labelIds)
      this.insert("event_labels", { eventId: id, labelId });
    return this.getEvent(id);
  }
  updateEvent(id: string, input: C.UpdateEventInput) {
    const p = C.updateEventInputSchema.parse(input),
      e = this.require<C.EventRecord>("events", id);
    if (p.archived !== false) this.assertEventWritable(id);
    this.cas(e, p.expectedRevision);
    const { expectedRevision: _, labelIds, archived, ...values } = p;
    void _;
    this.update("events", id, {
      ...values,
      ...(archived === undefined
        ? {}
        : { archivedAt: archived ? now() : null }),
      revision: e.revision + 1,
      updatedAt: now(),
    });
    if (labelIds) {
      this.context.raw
        .prepare("DELETE FROM event_labels WHERE event_id=?")
        .run(id);
      for (const labelId of labelIds)
        this.insert("event_labels", { eventId: id, labelId });
    }
    if (archived) this.removeFocus({ eventId: id, scope: "all" });
    return this.getEvent(id);
  }
  setArchived(id: string, archived: boolean, input: C.UpdateEventInput = {}) {
    return this.updateEvent(id, { ...input, archived });
  }
  createTask(eventId: string, input: C.CreateTaskInput) {
    const p = C.createTaskInputSchema.parse(input),
      e = this.require<C.EventRecord>("events", eventId);
    this.cas(e, p.expectedRevision);
    if (e.archivedAt)
      throw new StoreError(409, "Archived event", undefined, "ARCHIVED_ENTITY");
    const id = randomUUID(),
      at = now();
    this.insert("tasks", {
      id,
      eventId,
      title: p.title,
      description: p.description,
      nodeKind: p.nodeKind,
      status: "not_started",
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
      statusChangedAt: at,
      revision: 1,
    });
    this.insert("task_layouts", { taskId: id, x: p.positionX, y: p.positionY });
    this.touch(eventId);
    return this.task(id);
  }
  updateTask(id: string, input: C.UpdateTaskInput) {
    const p = C.updateTaskInputSchema.parse(input),
      t = this.task(id);
    this.assertTaskWritable(t);
    this.cas(t, p.expectedRevision);
    if (p.expectedEventRevision !== undefined) {
      this.cas(this.require<C.EventRecord>("events", t.eventId), p.expectedEventRevision);
    }
    const { expectedRevision: _, expectedEventRevision: _e, ...values } = p;
    void _;
    void _e;
    this.update("tasks", id, {
      ...values,
      revision: t.revision + 1,
      updatedAt: now(),
    });
    this.touch(t.eventId);
    return this.task(id);
  }
  archiveTask(id: string, input: C.ArchiveTaskInput) {
    const p = C.archiveTaskInputSchema.parse(input),
      t = this.task(id);
    if (p.archived) this.assertEventWritable(t.eventId);
    this.cas(t, p.expectedRevision);
    if (p.archived) {
      for (const d of this.all<C.Dependency>(
        "dependencies",
        "retired_at IS NULL AND (source_task_id=? OR target_task_id=?)",
        [id, id],
      ))
        this.retireDependency(d.id, { retirementReason: "Task archived" });
      this.removeFocus({ target: { type: "task", taskId: id } });
    }
    this.update("tasks", id, {
      archivedAt: p.archived ? now() : null,
      revision: t.revision + 1,
      updatedAt: now(),
    });
    this.touch(t.eventId);
    return this.task(id);
  }
  transitionTask(id: string, input: C.TransitionTaskInput) {
    const p = C.transitionTaskInputSchema.parse(input),
      t = this.task(id);
    this.assertTaskWritable(t);
    this.cas(t, p.expectedRevision);
    const deps = this.all<C.Dependency>("dependencies"),
      tasks = this.tasks();
    const check = validateTaskTransition(
      t,
      p.toStatus,
      tasks,
      deps,
      p.confirmSoftDependencies,
    );
    if (check.noOp)
      return { task: t, focusRemoved: false, suggestedNextTasks: [] };
    const at = now();
    this.update("tasks", id, {
      status: p.toStatus,
      updatedAt: at,
      statusChangedAt: at,
      revision: t.revision + 1,
    });
    this.insert("task_state_changes", {
      id: randomUUID(),
      taskId: id,
      fromStatus: t.status,
      toStatus: p.toStatus,
      comment: p.comment || null,
      changedAt: at,
      eventIdAtRecord: t.eventId,
    });
    let focusRemoved = false;
    if (p.toStatus === "completed") {
      focusRemoved =
        this.context.raw
          .prepare("DELETE FROM focus_items WHERE task_id=?")
          .run(id).changes > 0;
      // Also auto-remove focus from any focused head node that just became completed!
      const updatedEventTasks = this.tasks(t.eventId);
      for (const h of updatedEventTasks) {
        if (isHeadNode(h) && h.headProgress?.isDerived && h.status === "completed") {
          this.context.raw
            .prepare("DELETE FROM focus_items WHERE task_id=?")
            .run(h.id);
        }
      }
    }
    this.touch(t.eventId);
    const latestTasks = this.tasks(t.eventId);
    const effectiveSuccs =
      p.toStatus === "completed"
        ? resolveEffectiveSuccessors(id, latestTasks, deps).filter(
            (s) => !s.archivedAt && s.status !== "completed",
          )
        : [];
    return {
      task: this.task(id),
      focusRemoved,
      suggestedNextTasks: effectiveSuccs,
    };
  }
  updateLayout(eventId: string, input: C.UpdateLayoutInput) {
    this.assertEventWritable(eventId);
    for (const l of C.updateLayoutInputSchema.parse(input).positions) {
      if (this.task(l.taskId).eventId !== eventId)
        throw new StoreError(400, "Task outside event");
      this.context.raw
        .prepare("UPDATE task_layouts SET x=?,y=? WHERE task_id=?")
        .run(l.x, l.y, l.taskId);
    }
  }
  createDependency(eventId: string, input: C.CreateDependencyInput) {
    const p = C.createDependencyInputSchema.parse(input);
    this.assertEventWritable(eventId);
    this.cas(this.require("events", eventId), p.expectedRevision);
    const a = this.task(p.sourceTaskId),
      b = this.task(p.targetTaskId);
    if (
      a.eventId !== eventId ||
      b.eventId !== eventId ||
      a.archivedAt ||
      b.archivedAt
    )
      throw new StoreError(400, "Invalid dependency endpoints");
    const d = {
      id: randomUUID(),
      sourceTaskId: a.id,
      targetTaskId: b.id,
      createdAt: now(),
      retiredAt: null,
      retirementReason: null,
    };
    if (
      detectCycle(
        this.tasks(eventId).map((t) => t.id),
        [...this.all<C.Dependency>("dependencies"), d],
      )
    )
      throw new StoreError(
        409,
        "Dependency cycle",
        undefined,
        "CYCLE_DETECTED",
      );
    this.insert("dependencies", d);
    this.touch(eventId);
    return d;
  }
  retireDependency(id: string, input: C.RetireDependencyInput) {
    const p = C.retireDependencyInputSchema.parse(input),
      d = this.require<C.Dependency>("dependencies", id),
      t = this.task(d.sourceTaskId);
    this.assertEventWritable(t.eventId);
    this.assertEventWritable(this.task(d.targetTaskId).eventId);
    this.cas(this.require("events", t.eventId), p.expectedRevision);
    if (!d.retiredAt) {
      this.update("dependencies", id, {
        retiredAt: now(),
        retirementReason: p.retirementReason,
      });
      this.touch(t.eventId);
    }
    return this.require<C.Dependency>("dependencies", id);
  }
  createSuccessorTask(id: string, input: C.CreateTaskInput) {
    const source = this.task(id),
      task = this.createTask(source.eventId, input);
    return {
      task,
      dependency: this.createDependency(source.eventId, {
        sourceTaskId: id,
        targetTaskId: task.id,
      }),
    };
  }
  commentsFor(type: "event" | "task", id: string): C.Comment[] {
    this.require(type === "event" ? "events" : "tasks", id);
    return this.all<C.Comment>("comments", `${type}_id=?`, [id]).sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    );
  }
  createComment(input: C.CreateCommentInput) {
    const p = C.createCommentInputSchema.parse(input);
    const eventIdAtRecord = p.taskId ? this.task(p.taskId).eventId : null;
    if (p.eventId) this.assertEventWritable(p.eventId);
    if (p.taskId) this.assertTaskWritable(this.task(p.taskId));
    return this.insert("comments", {
      id: randomUUID(),
      eventId: p.eventId ?? null,
      taskId: p.taskId ?? null,
      kind: p.kind,
      content: p.content,
      createdAt: now(),
      eventIdAtRecord,
    }) as C.Comment;
  }
  getTaskHistory(id: string) {
    this.task(id);
    return this.all<C.StateChange>(
      "task_state_changes",
      "task_id=? ORDER BY changed_at DESC, id DESC",
      [id],
    );
  }
  getTask(id: string): C.TaskDetail {
    const task = this.task(id);
    return {
      task,
      event: this.summary(task.eventId),
      comments: this.commentsFor("task", id),
      stateChanges: this.getTaskHistory(id),
      moves: this.all<C.TaskMove>("task_moves", "task_id=?", [id]),
    };
  }
  focusWorkspace(): C.FocusWorkspace {
    const events = this.all<C.EventRecord>("events"),
      tasks = this.tasks(),
      items = this.all<C.FocusItem>("focus_items"),
      deps = this.all<C.Dependency>("dependencies"),
      groups = collectFocusWorkspace(events, tasks, items, deps);
    const enrich = (group: (typeof groups.groups)[number]) => ({
      event: this.summary(group.event.id, true),
      tasks: group.tasks,
      focusItems: group.focusItems,
      latestComments: this.all<C.Comment>(
        "comments",
        "event_id=? OR task_id IN (SELECT id FROM tasks WHERE event_id=?)",
        [group.event.id, group.event.id],
      )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 3),
      blockers: group.tasks
        .filter((t) => !isHeadNode(t))
        .map((t) => ({
          taskId: t.id,
          prerequisites: resolveEffectivePrerequisites(t.id, tasks, deps).filter(
            (p) => p.status !== "completed",
          ),
        }))
        .filter((b) => b.prerequisites.length),
    });
    const summaries = events
      .filter((e) => !e.archivedAt)
      .map((e) => this.summary(e.id));
    const inbox = events.find(
      (e) =>
        e.kind === "collection" &&
        /^inbox(?:\b|\s|（|\(|$)/i.test(e.title.trim()) &&
        !e.archivedAt,
    );
    return {
      projects: groups.projects.map(enrich),
      domainsAndCollections: groups.domainsAndCollections.map(enrich),
      practices: groups.practices.map(enrich),
      inboxEventId: inbox?.id ?? null,
      inboxPendingCount: tasks.filter(
        (t) =>
          t.eventId === inbox?.id &&
          !t.archivedAt &&
          !isHeadNode(t) &&
          t.status !== "completed",
      ).length,
      stalledProjectCount: summaries.filter(
        (e) => e.projectExecutionStatus === "stalled",
      ).length,
      readyToArchiveProjectCount: summaries.filter(
        (e) => e.projectExecutionStatus === "completed",
      ).length,
      activeUnfocusedCount: summaries.filter(
        (e) => e.activityState === "active" && !e.isFocused,
      ).length,
    };
  }
  setFocus(input: C.SetFocusInput) {
    const p = C.setFocusInputSchema.parse(input);
    if (!p.focused) {
      const r = this.removeFocus({ target: p.target });
      return { workspace: r.workspace, changed: r.removedCount > 0 };
    }
    const eventId = p.target.type === "event" ? p.target.eventId : null,
      taskId = p.target.type === "task" ? p.target.taskId : null;
    const t = taskId ? this.task(taskId) : null,
      e = this.require<C.EventRecord>("events", eventId ?? t!.eventId);
    if (e.archivedAt || t?.archivedAt)
      throw new StoreError(
        409,
        "Archived focus target",
        undefined,
        "ARCHIVED_ENTITY",
      );
    const existing = this.all(
      "focus_items",
      eventId ? "event_id=?" : "task_id=?",
      [eventId ?? taskId],
    );
    if (!existing.length)
      this.insert("focus_items", {
        id: randomUUID(),
        eventId,
        taskId,
        createdAt: now(),
      });
    return { workspace: this.focusWorkspace(), changed: !existing.length };
  }
  removeFocus(input: C.RemoveFocusInput) {
    const p = C.removeFocusInputSchema.parse(input);
    let removedCount: number;
    if ("scope" in p)
      removedCount = this.context.raw
        .prepare(
          "DELETE FROM focus_items WHERE event_id=? OR task_id IN (SELECT id FROM tasks WHERE event_id=?)",
        )
        .run(p.eventId, p.eventId).changes;
    else
      removedCount = this.context.raw
        .prepare(
          `DELETE FROM focus_items WHERE ${p.target.type === "event" ? "event_id" : "task_id"}=?`,
        )
        .run(
          p.target.type === "event" ? p.target.eventId : p.target.taskId,
        ).changes;
    return { workspace: this.focusWorkspace(), removedCount };
  }
  hydrate(r: C.EventRelation, eventId?: string): C.HydratedEventRelation {
    const source = this.require<C.EventRecord>("events", r.sourceEventId),
      target = r.targetEventId
        ? this.require<C.EventRecord>("events", r.targetEventId)
        : null,
      task = r.targetTaskId ? this.task(r.targetTaskId) : null;
    return {
      ...r,
      ...(eventId
        ? {
            direction:
              r.sourceEventId === eventId
                ? ("outgoing" as const)
                : ("incoming" as const),
          }
        : {}),
      sourceEventTitle: source.title,
      targetEvent: target,
      targetTask: task
        ? {
            ...task,
            eventTitle: this.require<C.EventRecord>("events", task.eventId)
              .title,
          }
        : null,
    };
  }
  setRelation(input: C.SetRelationInput) {
    const p = C.setRelationInputSchema.parse(input);
    const old = this.all<C.EventRelation>(
      "event_relations",
      "source_event_id=? AND kind=? AND target_event_id IS ? AND target_task_id IS ?",
      [
        p.sourceEventId,
        p.kind,
        p.targetEventId ?? null,
        p.targetTaskId ?? null,
      ],
    )[0];
    if (old) return this.hydrate(old);
    const row = {
      ...p,
      id: randomUUID(),
      targetEventId: p.targetEventId ?? null,
      targetTaskId: p.targetTaskId ?? null,
      createdAt: now(),
    } as C.EventRelation;
    this.insert("event_relations", row);
    return this.hydrate(row);
  }
  listLabels(): C.Label[] {
    return this.all("labels").map(({ normalizedName: _, ...l }) => {
      void _;
      return {
        ...l,
        usageCount: this.all("event_labels", "label_id=?", [l.id]).length,
      } as C.Label;
    });
  }
  createLabel(input: C.CreateLabelInput) {
    const p = C.createLabelInputSchema.parse(input),
      id = randomUUID();
    this.insert("labels", {
      id,
      name: p.name,
      normalizedName: p.name.trim().toLowerCase(),
      color: p.color,
      icon: sanitizeLabelIcon(p.icon ?? "tag"),
      createdAt: now(),
    });
    return this.listLabels().find((l) => l.id === id)!;
  }
  updateLabel(id: string, input: C.UpdateLabelInput) {
    this.require("labels", id);
    const p = C.updateLabelInputSchema.parse(input);
    this.update("labels", id, {
      ...p,
      ...(p.name ? { normalizedName: p.name.trim().toLowerCase() } : {}),
      ...(p.icon ? { icon: sanitizeLabelIcon(p.icon) } : {}),
    });
    return this.listLabels().find((l) => l.id === id)!;
  }
  deleteLabel(id: string) {
    this.context.raw
      .prepare("DELETE FROM event_labels WHERE label_id=?")
      .run(id);
    this.delete("labels", id);
  }
  movePreview(input: C.MoveTasksPreviewInput) {
    const p = C.moveTasksPreviewInputSchema.parse(input),
      tasks = this.tasks();
    return planTaskMove(p, {
      source: this.require("events", p.sourceEventId),
      target: this.require("events", p.targetEventId),
      tasks,
      dependencies: this.all<C.Dependency>("dependencies"),
      canvas: tasks.map((t) => ({
        taskId: t.id,
        x: t.positionX,
        y: t.positionY,
        // The frozen Web canvas uses fixed 180 x 90 nodes (taskNodeGeometry).
        width: 180,
        height: 90,
      })),
    });
  }
  moveApply(input: C.MoveTasksApplyInput, operationKey: string | null = null) {
    const p = C.moveTasksApplyInputSchema.parse(input),
      plan = this.movePreview(p);
    this.cas({ revision: plan.sourceRevision }, p.expectedSourceRevision);
    this.cas({ revision: plan.targetRevision }, p.expectedTargetRevision);
    if (plan.planHash !== p.planHash)
      throw new StoreError(
        409,
        "Move preview is stale",
        undefined,
        "PLAN_HASH_MISMATCH",
      );
    const boundary = plan.boundaryDependencies
      .map((b) => b.dependency.id)
      .sort();
    if (
      JSON.stringify(boundary) !==
      JSON.stringify([...p.retireDependencyIds].sort())
    )
      throw new StoreError(
        409,
        "Confirm boundary retirement",
        { boundaryDependencyIds: boundary },
        "BOUNDARY_DEPENDENCIES_REQUIRE_CONFIRMATION",
      );
    const at = now();
    for (const id of boundary)
      this.update("dependencies", id, {
        retiredAt: at,
        retirementReason: p.retirementReason,
      });
    // Temporarily deactivate internal edges inside the same transaction to satisfy row triggers.
    for (const d of plan.retainedDependencies)
      this.update("dependencies", d.id, { retiredAt: at });
    const moves = plan.tasks.map((t) => {
      this.update("tasks", t.id, {
        eventId: p.targetEventId,
        revision: t.revision + 1,
        updatedAt: at,
      });
      return this.insert("task_moves", {
        id: randomUUID(),
        taskId: t.id,
        fromEventId: p.sourceEventId,
        toEventId: p.targetEventId,
        movedAt: at,
        operationKey,
      }) as C.TaskMove;
    });
    for (const d of plan.retainedDependencies)
      this.update("dependencies", d.id, { retiredAt: null });
    for (const l of plan.layouts)
      this.context.raw
        .prepare("UPDATE task_layouts SET x=?,y=? WHERE task_id=?")
        .run(l.x, l.y, l.taskId);
    this.touch(p.sourceEventId);
    this.touch(p.targetEventId);
    return {
      tasks: plan.tasks.map((t) => this.task(t.id)),
      moves,
      retiredDependencies: boundary.map((id) =>
        this.require<C.Dependency>("dependencies", id),
      ),
      sourceRevision: plan.sourceRevision + 1,
      targetRevision: plan.targetRevision + 1,
      operationKey,
    };
  }
  planEvent(input: C.PlanEventInput, operationKey: string | null = null) {
    const p = C.planEventInputSchema.parse(input);
    const build = () => {
      const event = this.createEvent(p),
        taskIdsByKey: Record<string, string> = {};
      for (const t of p.tasks)
        taskIdsByKey[t.key] = this.createTask(event.id, t).id;
      for (const e of p.edges)
        this.createDependency(event.id, {
          sourceTaskId: taskIdsByKey[e.sourceKey]!,
          targetTaskId: taskIdsByKey[e.targetKey]!,
        });
      for (const r of p.relations)
        this.setRelation({ ...r, sourceEventId: event.id });
      if (p.focus?.type === "event")
        this.setFocus({ target: { type: "event", eventId: event.id } });
      else if (p.focus?.type === "tasks")
        for (const key of p.focus.taskKeys)
          this.setFocus({
            target: { type: "task", taskId: taskIdsByKey[key]! },
          });
      return {
        dryRun: p.dryRun,
        graph: this.getEvent(event.id),
        taskIdsByKey,
        operationKey,
      };
    };
    if (!p.dryRun) return build();
    let result: ReturnType<typeof build> | undefined;
    const rollback = {};
    try {
      this.context.raw.transaction(() => {
        result = build();
        throw rollback;
      })();
    } catch (e) {
      if (e !== rollback) throw e;
    }
    return result!;
  }
  copyEvent(id: string, input: C.CopyEventInput) {
    const p = C.copyEventInputSchema.parse(input),
      source = this.getEvent(id),
      event = this.createEvent({
        ...source,
        title: p.title,
        labelIds: source.labels.map((l) => l.id),
      });
    const ids = new Map<string, string>();
    for (const t of source.tasks.filter((t) => !t.archivedAt)) {
      const copy = this.createTask(event.id, t);
      ids.set(t.id, copy.id);
      if (p.mode === "deep") {
        this.update("tasks", copy.id, {
          status: t.storedStatus ?? t.status,
          statusChangedAt: t.statusChangedAt,
        });
        for (const c of this.commentsFor("task", t.id))
          this.insert("comments", {
            ...c,
            id: randomUUID(),
            taskId: copy.id,
            eventIdAtRecord: event.id,
          });
      }
    }
    for (const d of source.dependencies)
      if (!d.retiredAt && ids.has(d.sourceTaskId) && ids.has(d.targetTaskId))
        this.createDependency(event.id, {
          sourceTaskId: ids.get(d.sourceTaskId)!,
          targetTaskId: ids.get(d.targetTaskId)!,
        });
    if (p.mode === "deep")
      for (const c of source.eventComments)
        this.insert("comments", { ...c, id: randomUUID(), eventId: event.id });
    return this.getEvent(event.id);
  }
  exportEvent(id: string): C.EventShareBundle {
    const b = this.exportBackup(),
      event = this.require<C.EventRecord>("events", id),
      tasks = b.tasks.filter((t) => t.eventId === id),
      ids = new Set(tasks.map((t) => t.id)),
      comments = b.comments.filter(
        (c) => c.eventId === id || ids.has(c.taskId ?? ""),
      ),
      taskStateChanges = b.taskStateChanges.filter((c) => ids.has(c.taskId)),
      taskMoves = b.taskMoves.filter((m) => ids.has(m.taskId)),
      relations = b.eventRelations.filter(
        (r) =>
          r.sourceEventId === id ||
          r.targetEventId === id ||
          ids.has(r.targetTaskId ?? ""),
      ),
      dependencies = b.dependencies.filter(
        (d) => ids.has(d.sourceTaskId) || ids.has(d.targetTaskId),
      );
    const externalReferences: C.EventShareBundle["externalReferences"] = [];
    const add = (type: "event" | "task" | "label", ref: string | null) => {
      if (
        ref &&
        !(type === "event" && ref === id) &&
        !(type === "task" && ids.has(ref)) &&
        !externalReferences.some((r) => r.type === type && r.id === ref)
      )
        externalReferences.push({ type, id: ref });
    };
    for (const d of dependencies) {
      add("task", d.sourceTaskId);
      add("task", d.targetTaskId);
    }
    for (const c of [...comments, ...taskStateChanges])
      add("event", c.eventIdAtRecord);
    for (const m of taskMoves) {
      add("event", m.fromEventId);
      add("event", m.toEventId);
    }
    for (const r of relations) {
      add("event", r.sourceEventId);
      add("event", r.targetEventId);
      add("task", r.targetTaskId);
    }
    for (const l of b.eventLabels.filter((l) => l.eventId === id))
      add("label", l.labelId);
    return {
      bundleType: "event-share",
      schemaVersion: 4,
      exportedAt: now(),
      event,
      tasks,
      taskLayouts: b.taskLayouts.filter((l) => ids.has(l.taskId)),
      dependencies,
      comments,
      taskStateChanges,
      taskMoves,
      relations,
      externalReferences,
    };
  }
  delete(table: string, id: string) {
    this.require(table, id);
    this.context.raw.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
  }
  deleteArchivedEvent(id: string) {
    return this.context.raw.transaction(() => {
      const event = this.require<C.EventRecord>("events", id);
      if (!event.archivedAt)
        throw new StoreError(
          409,
          "请先归档事件再永久删除",
          undefined,
          "CONFLICT",
        );
      const owned = "SELECT id FROM tasks WHERE event_id=?";
      const externalMoves = this.all(
        "task_moves",
        `(from_event_id=? OR to_event_id=?) AND task_id NOT IN (${owned})`,
        [id, id, id],
      );
      const incoming = this.all(
        "event_relations",
        `source_event_id<>? AND source_event_id IN (SELECT id FROM events WHERE archived_at IS NULL) AND (target_event_id=? OR target_task_id IN (${owned}))`,
        [id, id, id],
      );
      const externalHistory = ["comments", "task_state_changes"].some((table) =>
        this.all(
          table,
          `event_id_at_record=? AND (task_id IS NULL OR task_id NOT IN (${owned}))`,
          [id, id],
        ).some((row) => table !== "comments" || row.eventId !== id),
      );
      if (externalMoves.length || incoming.length || externalHistory)
        throw new StoreError(
          409,
          "其他事件的关系、任务迁移或历史记录仍引用此事件，无法永久删除；请保留归档状态",
          {
            externalMoveCount: externalMoves.length,
            externalRelationCount: incoming.length,
            externalHistory,
          },
          "CONFLICT",
        );
      const remove = (table: string, where: string, args: unknown[]) =>
        this.context.raw
          .prepare(`DELETE FROM ${table} WHERE ${where}`)
          .run(...args);
      remove("focus_items", `event_id=? OR task_id IN (${owned})`, [id, id]);
      remove(
        "event_relations",
        `source_event_id=? OR target_event_id=? OR target_task_id IN (${owned})`,
        [id, id, id],
      );
      remove("comments", `event_id=? OR task_id IN (${owned})`, [id, id]);
      remove("task_moves", `task_id IN (${owned})`, [id]);
      remove("task_state_changes", `task_id IN (${owned})`, [id]);
      remove(
        "dependencies",
        `source_task_id IN (${owned}) OR target_task_id IN (${owned})`,
        [id, id],
      );
      remove("task_layouts", `task_id IN (${owned})`, [id]);
      remove("tasks", "event_id=?", [id]);
      remove("event_labels", "event_id=?", [id]);
      remove("events", "id=?", [id]);
    })();
  }
  exportBackup(): C.BackupEnvelope {
    const result: any = { schemaVersion: 4, exportedAt: now() };
    for (const [key, table] of Object.entries(tables))
      result[key] = this.all(table);
    result.labels = result.labels.map(({ normalizedName: _, ...r }: any) => {
      void _;
      return r;
    });
    return C.backupEnvelopeSchema.parse(result);
  }
  importBackup(input: unknown) {
    const value =
      (input as { schemaVersion?: number })?.schemaVersion === 3
        ? adaptBackupV3ToV4(input)
        : input;
    const check = validateBackupV4Integrity(value);
    if (!check.valid) throw new StoreError(400, "Invalid backup", check.issues);
    const backup = C.backupEnvelopeSchema.parse(value);
    let backupPath: string | null = null;
    const directory = this.getBackupDirectory();
    if (directory) {
      mkdirSync(directory, { recursive: true });
      backupPath = join(directory, `before-import-${randomUUID()}.json`);
      writeFileSync(backupPath, JSON.stringify(this.exportBackup()));
    }
    this.context.raw.transaction(() => {
      for (const table of [
        "operation_receipts",
        "event_relations",
        "focus_items",
        "comments",
        "task_moves",
        "task_state_changes",
        "dependencies",
        "task_layouts",
        "event_labels",
        "tasks",
        "labels",
        "events",
      ])
        this.context.raw.exec(`DELETE FROM ${table}`);
      for (const key of [
        "events",
        "labels",
        "eventLabels",
        "tasks",
        "taskLayouts",
        "dependencies",
        "taskStateChanges",
        "comments",
        "focusItems",
        "eventRelations",
        "taskMoves",
        "operationReceipts",
      ] as const)
        for (const r of backup[key])
          this.insert(
            tables[key],
            key === "labels"
              ? {
                  ...r,
                  normalizedName: (r as C.Label).name.trim().toLowerCase(),
                }
              : r,
          );
    })();
    return { backupPath };
  }
}
