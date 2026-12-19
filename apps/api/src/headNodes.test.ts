import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabase } from "./database.js";
import { SagnexStore } from "./store.js";
import { Queries } from "./queries.js";

const dirs: string[] = [];
function tempDbPath() {
  const dir = mkdtempSync(join(tmpdir(), "sagnex-v11-"));
  dirs.push(dir);
  return join(dir, "sagnex.sqlite");
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("Sagnex v11 head nodes & v10->v11 migration", () => {
  it("upgrades an existing v10 SQLite database in-place through v11 and v12 to v13 with node_kind='task'", () => {
    const file = tempDbPath();
    // Build a genuine v10 database (no node_kind column, user_version=10)
    const raw = new Database(file);
    raw.exec(`
      CREATE TABLE events (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'project', priority TEXT NOT NULL DEFAULT 'medium', summary TEXT, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, event_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status_changed_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE task_layouts (task_id TEXT PRIMARY KEY NOT NULL, x REAL NOT NULL, y REAL NOT NULL);
      CREATE TABLE dependencies (id TEXT PRIMARY KEY NOT NULL, source_task_id TEXT NOT NULL, target_task_id TEXT NOT NULL, created_at TEXT NOT NULL, retired_at TEXT, retirement_reason TEXT);
      CREATE TABLE task_state_changes (id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL, from_status TEXT NOT NULL, to_status TEXT NOT NULL, comment TEXT, changed_at TEXT NOT NULL, event_id_at_record TEXT);
      CREATE TABLE task_moves (id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL, from_event_id TEXT NOT NULL, to_event_id TEXT NOT NULL, moved_at TEXT NOT NULL, operation_key TEXT);
      CREATE TABLE comments (id TEXT PRIMARY KEY NOT NULL, event_id TEXT, task_id TEXT, kind TEXT NOT NULL DEFAULT 'note', content TEXT NOT NULL, created_at TEXT NOT NULL, event_id_at_record TEXT);
      CREATE TABLE focus_items (id TEXT PRIMARY KEY NOT NULL, event_id TEXT, task_id TEXT, created_at TEXT NOT NULL);
      CREATE TABLE event_relations (id TEXT PRIMARY KEY NOT NULL, source_event_id TEXT NOT NULL, target_event_id TEXT, target_task_id TEXT, kind TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE operation_receipts (operation_key TEXT PRIMARY KEY NOT NULL, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE labels (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, normalized_name TEXT NOT NULL UNIQUE, color TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'tag', created_at TEXT NOT NULL);
      CREATE TABLE event_labels (event_id TEXT NOT NULL, label_id TEXT NOT NULL, UNIQUE(event_id, label_id));
    `);
    const evId = "11111111-1111-4111-8111-111111111111";
    const tId = "22222222-2222-4222-8222-222222222222";
    const at = "2026-12-18T00:00:00.000Z";
    raw.prepare("INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?)").run(evId, "Legacy v10", "", "project", "medium", null, null, at, at, 1);
    raw.prepare("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?)").run(tId, evId, "Legacy Task", "", "in_progress", null, at, at, at, 1);
    raw.prepare("INSERT INTO task_layouts VALUES (?,?,?)").run(tId, 80, 80);
    raw.pragma("user_version = 10");
    raw.close();

    const ctx = createDatabase(file);
    try {
      expect(ctx.raw.pragma("user_version", { simple: true })).toBe(13);
      const store = new SagnexStore(ctx);
      const t = store.task(tId);
      expect(t.title).toBe("Legacy Task");
      expect(t.nodeKind).toBe("task");
      expect(t.status).toBe("in_progress");
    } finally {
      ctx.close();
    }
  });

  it("derives head status, passes through stage gates, auto-unfocuses completed head, and excludes head from digest", () => {
    const ctx = createDatabase(":memory:");
    try {
      const store = new SagnexStore(ctx);
      const queries = new Queries(store);
      const ev = store.createEvent({ title: "VLM 台风课题", kind: "project", priority: "high" });

      const gate = store.createTask(ev.id, { title: "前期准备" });
      const head = store.createTask(ev.id, { title: "课题：vlm-台风任务", nodeKind: "head" });
      const child1 = store.createTask(ev.id, { title: "台风路径预测实验" });
      const child2 = store.createTask(ev.id, { title: "论文复现" });

      // Empty head can be manually transitioned before children are linked
      store.transitionTask(head.id, { toStatus: "in_progress" });
      expect(store.task(head.id).status).toBe("in_progress");

      // Link gate -> head -> {child1, child2}
      store.createDependency(ev.id, { sourceTaskId: gate.id, targetTaskId: head.id });
      store.createDependency(ev.id, { sourceTaskId: head.id, targetTaskId: child1.id });
      store.createDependency(ev.id, { sourceTaskId: head.id, targetTaskId: child2.id });

      // Head now derives not_started from {child1, child2} and forbids manual transitions
      const derivedHead = store.task(head.id);
      expect(derivedHead.status).toBe("not_started");
      expect(derivedHead.storedStatus).toBe("in_progress");
      expect(derivedHead.headProgress?.total).toBe(2);
      expect(() => store.transitionTask(head.id, { toStatus: "completed" })).toThrow();

      // Event progress counts exclude head (total=3: gate, child1, child2)
      expect(store.summary(ev.id).taskCounts.total).toBe(3);

      // Focus the head node directly -> expands to {child1, child2}
      store.setFocus({ target: { type: "task", taskId: head.id }, focused: true });
      const wsBefore = store.focusWorkspace();
      expect(wsBefore.projects[0]!.tasks.map((t) => t.id).sort()).toEqual([child1.id, child2.id].sort());
      // Blockers on child1 transparently report `gate` through `head`!
      expect(wsBefore.projects[0]!.blockers.find((b) => b.taskId === child1.id)?.prerequisites.map((p) => p.id)).toEqual([gate.id]);

      // Completing `gate` suggests {child1, child2} transparently through `head`
      const gateDone = store.transitionTask(gate.id, { toStatus: "completed" });
      expect(gateDone.suggestedNextTasks.map((t) => t.id).sort()).toEqual([child1.id, child2.id].sort());

      // Complete child1 -> head becomes in_progress + isStalled=true ("待续 1/2")
      store.transitionTask(child1.id, { toStatus: "completed" });
      const midHead = store.task(head.id);
      expect(midHead.status).toBe("in_progress");
      expect(midHead.headProgress?.isStalled).toBe(true);
      expect(midHead.headProgress?.completed).toBe(1);

      // Complete child2 -> head becomes completed AND auto-unfocused!
      store.transitionTask(child2.id, { toStatus: "completed" });
      expect(store.task(head.id).status).toBe("completed");
      expect(store.focusWorkspace().projects).toHaveLength(0);

      // Weekly digest completedTasks never includes head node
      const digest = queries.temporal({});
      expect("completedTasks" in digest).toBe(true);
      if ("completedTasks" in digest) {
        expect(digest.completedTasks.some((t) => t.id === head.id)).toBe(false);
      }
    } finally {
      ctx.close();
    }
  });
});
