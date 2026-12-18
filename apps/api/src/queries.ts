import * as C from "@sagnex/contracts";
import { computeReadyTasks, collectFocusWorkspace } from "@sagnex/core";
import { SagnexStore, StoreError } from "./store.js";
export class Queries {
  constructor(private s: SagnexStore) {}
  brief(input: C.BriefQuery) {
    const q = C.briefQuerySchema.parse(input),
      s = this.s,
      workspace = s.focusWorkspace(),
      events = s.listEvents({
        focused: q.mode === "focus" ? true : undefined,
        archived: false,
        limit: q.limit,
        cursor: q.cursor,
      }),
      tasks = s.tasks(),
      deps = s.all<C.Dependency>("dependencies"),
      focus = collectFocusWorkspace(
        s.all<C.EventRecord>("events"),
        tasks,
        s.all<C.FocusItem>("focus_items"),
        deps,
      );
    return {
      ...events,
      mode: q.mode,
      workspace,
      readyTasks: computeReadyTasks(
        tasks,
        deps,
        q.mode === "focus"
          ? focus.taskIds
          : new Set(
              tasks
                .filter(
                  (t) =>
                    !s.require<C.EventRecord>("events", t.eventId).archivedAt,
                )
                .map((t) => t.id),
            ),
      ).slice(0, q.limit),
    };
  }
  search(input: C.SearchQuery) {
    const q = C.searchQuerySchema.parse(input),
      s = this.s,
      like = "%" + q.q + "%",
      after = q.cursor ?? "";
    const page = (table: string, where: string) =>
      s.all(table, `id>? AND (${where}) ORDER BY id LIMIT ?`, [
        after,
        ...Array((where.match(/\?/g) ?? []).length).fill(like),
        q.limit + 1,
      ]);
    const events = page(
        "events",
        "title LIKE ? OR description LIKE ? OR summary LIKE ?",
      ),
      tasks = page("tasks", "title LIKE ? OR description LIKE ?"),
      comments = page("comments", "content LIKE ? OR content LIKE ?");
    const ids = [...events, ...tasks, ...comments]
      .map((r) => r.id as string)
      .sort();
    const bound = ids.length > q.limit ? ids[q.limit - 1]! : null;
    const take = (rows: any[]) => rows.filter((r) => !bound || r.id <= bound);
    return {
      query: q.q,
      events: take(events).map((e) => s.summary(e.id)),
      tasks: take(tasks).map((t) => s.task(t.id)),
      comments: take(comments),
      cursor: bound,
      ...this.references([...take(events), ...take(tasks), ...take(comments)]),
    };
  }
  references(rows: any[]) {
    const s = this.s,
      eventIds = new Set<string>(),
      taskIds = new Set<string>();
    for (const r of rows) {
      for (const key of [
        "eventId",
        "eventIdAtRecord",
        "fromEventId",
        "toEventId",
        "sourceEventId",
        "targetEventId",
      ])
        if (r[key]) eventIds.add(r[key]);
      for (const key of ["taskId", "targetTaskId"])
        if (r[key]) taskIds.add(r[key]);
      if (r.kind && r.title) eventIds.add(r.id);
      if (r.status && r.title) taskIds.add(r.id);
    }
    const tasks = [...taskIds].map((id) => s.task(id));
    for (const t of tasks) eventIds.add(t.eventId);
    return {
      referencedEvents: [...eventIds].map((id) =>
        C.eventRefSchema.parse(s.require("events", id)),
      ),
      referencedTasks: tasks.map((t) => C.taskRefSchema.parse(t)),
    };
  }
  temporal(input: C.ReviewQuery, timeline = false) {
    const q = C.reviewQuerySchema.parse(input),
      s = this.s;
    let cursor:
      | {
          time: string;
          id: string;
          table: string;
          since: string;
          until: string;
        }
      | undefined;
    if (q.cursor)
      try {
        const decoded = JSON.parse(
          Buffer.from(q.cursor, "base64url").toString("utf8"),
        );
        if (
          !["time", "id", "table", "since", "until"].every(
            (k) => typeof decoded[k] === "string",
          ) ||
          !Number.isFinite(Date.parse(decoded.time))
        )
          throw new Error();
        cursor = decoded;
      } catch {
        throw new StoreError(400, "无效的时间线游标");
      }
    const since =
        q.since ??
        cursor?.since ??
        (timeline
          ? "1970-01-01T00:00:00.000Z"
          : new Date(Date.now() - 7 * 86400000).toISOString()),
      until = q.until ?? cursor?.until ?? new Date().toISOString();
    if (cursor && (since !== cursor.since || until !== cursor.until))
      throw new StoreError(400, "分页期间不可更改时间窗");
    const rows: { table: string; time: string; row: any }[] = [];
    const sources = [
      ["events", "updated_at"],
      ["comments", "created_at"],
      ["task_state_changes", "changed_at"],
      ["task_moves", "moved_at"],
      ["event_relations", "created_at"],
      ...(!timeline ? [["tasks", "updated_at"]] : []),
    ] as string[][];
    for (const [table, time] of sources as [string, string][]) {
      const after = cursor
        ? " AND (" +
          time +
          "<? OR (" +
          time +
          "=? AND (id<? OR (id=? AND ?<?))))"
        : "";
      for (const row of s.all(
        table,
        time +
          ">=? AND " +
          time +
          "<=?" +
          (table === "tasks" ? " AND status='completed' AND node_kind='task'" : "") +
          after +
          " ORDER BY " +
          time +
          " DESC, id DESC LIMIT ?",
        [
          since,
          until,
          ...(cursor
            ? [
                cursor.time,
                cursor.time,
                cursor.id,
                cursor.id,
                table,
                cursor.table,
              ]
            : []),
          q.limit + 1,
        ],
      )) {
        const key = time.replace(/_([a-z])/g, (_, c: string) =>
          c.toUpperCase(),
        );
        rows.push({ table, time: row[key], row });
      }
    }
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    rows.sort(
      (a, b) =>
        compare(b.time, a.time) ||
        compare(b.row.id, a.row.id) ||
        compare(b.table, a.table),
    );
    const selected = rows.slice(0, q.limit),
      last = selected.at(-1),
      get = (table: string) =>
        selected.filter((r) => r.table === table).map((r) => r.row);
    const projects = timeline
      ? []
      : s
          .all<C.EventRecord>(
            "events",
            "kind='project' AND archived_at IS NULL",
          )
          .map((e) => s.summary(e.id));
    const readyToArchiveProjects = projects.filter(
        (e) => e.projectExecutionStatus === "completed",
      ),
      stalledProjects = projects.filter(
        (e) => e.projectExecutionStatus === "stalled",
      );
    const common = {
      since,
      until,
      cursor:
        rows.length > q.limit && last
          ? Buffer.from(
              JSON.stringify({
                time: last.time,
                id: last.row.id,
                table: last.table,
                since,
                until,
              }),
            ).toString("base64url")
          : null,
      comments: get("comments"),
      stateChanges: get("task_state_changes"),
      moves: get("task_moves"),
      ...this.references([
        ...selected.map((r) => r.row),
        ...readyToArchiveProjects,
        ...stalledProjects,
      ]),
    };
    return timeline
      ? {
          ...common,
          events: get("events").map((e) => s.summary(e.id)),
          relations: get("event_relations").map((r) => s.hydrate(r)),
        }
      : {
          ...common,
          completedTasks: get("tasks").map((t) => s.task(t.id)),
          readyToArchiveProjects,
          stalledProjects,
        };
  }
}
