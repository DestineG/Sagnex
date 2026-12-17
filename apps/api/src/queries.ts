import * as C from "@sagnex/contracts";
import { computeReadyTasks, collectFocusWorkspace } from "@sagnex/core";
import { SagnexStore } from "./store.js";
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
      focus = collectFocusWorkspace(
        s.all<C.EventRecord>("events"),
        tasks,
        s.all<C.FocusItem>("focus_items"),
      );
    return {
      ...events,
      mode: q.mode,
      workspace,
      readyTasks: computeReadyTasks(
        tasks,
        s.all<C.Dependency>("dependencies"),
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
        like,
        like,
        q.limit + 1,
      ]);
    const events = page("events", "title LIKE ? OR description LIKE ?"),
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
      s = this.s,
      since = q.since ?? new Date(Date.now() - 7 * 86400000).toISOString(),
      until = q.until ?? new Date().toISOString();
    const rows: { table: string; row: any }[] = [];
    for (const [table, time] of [
      ["events", "updated_at"],
      ["comments", "created_at"],
      ["task_state_changes", "changed_at"],
      ["task_moves", "moved_at"],
      ["event_relations", "created_at"],
    ] as const)
      for (const row of s.all(
        table,
        `${time}>=? AND ${time}<=? AND id>? ORDER BY id LIMIT ?`,
        [since, until, q.cursor ?? "", q.limit + 1],
      ))
        rows.push({ table, row });
    rows.sort((a, b) => a.row.id.localeCompare(b.row.id));
    const more = rows.length > q.limit,
      selected = rows.slice(0, q.limit),
      get = (table: string) =>
        selected.filter((r) => r.table === table).map((r) => r.row);
    const events = get("events").map((e) => s.summary(e.id));
    const common = {
      since,
      until,
      cursor: more ? selected.at(-1)!.row.id : null,
      comments: get("comments"),
      stateChanges: get("task_state_changes"),
      moves: get("task_moves"),
      ...this.references(selected.map((r) => r.row)),
    };
    return timeline
      ? {
          ...common,
          events,
          relations: get("event_relations").map((r) => s.hydrate(r)),
        }
      : {
          ...common,
          completedTasks: get("task_state_changes")
            .filter((r) => r.toStatus === "completed")
            .map((r) => s.task(r.taskId)),
          readyToArchiveProjects: events.filter(
            (e) => e.projectExecutionStatus === "completed" && !e.archivedAt,
          ),
          stalledProjects: events.filter(
            (e) => e.projectExecutionStatus === "stalled" && !e.archivedAt,
          ),
        };
  }
}
