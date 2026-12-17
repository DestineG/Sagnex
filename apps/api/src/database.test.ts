import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "./database.js";
import { SagnexStore } from "./store.js";
const directories: string[] = [];
const path = () => {
  const d = mkdtempSync(join(tmpdir(), "sagnex-v10-"));
  directories.push(d);
  return join(d, "db.sqlite");
};
afterEach(() => {
  for (const d of directories.splice(0))
    rmSync(d, { recursive: true, force: true });
});
const fixture = readFileSync(
  new URL("./fixtures/v9.sql", import.meta.url),
  "utf8",
);
function legacy(file: string) {
  const db = new Database(file);
  db.exec(fixture);
  db.pragma("user_version=9");
  const event = crypto.randomUUID(),
    task = crypto.randomUUID(),
    second = crypto.randomUUID(),
    comment = crypto.randomUUID(),
    change = crypto.randomUUID(),
    edge = crypto.randomUUID(),
    at = "2020-02-02T03:04:05.678Z";
  db.prepare("INSERT INTO events VALUES (?,?,?,?,?,?,?)").run(
    event,
    " 原标题 ",
    "原描述",
    "high",
    null,
    at,
    at,
  );
  for (const [id, x, y] of [
    [task, -44.125, 678.5],
    [second, 12, 13],
  ])
    db.prepare("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?)").run(
      id,
      event,
      "task",
      "desc",
      "not_started",
      x,
      y,
      at,
      at,
      at,
    );
  db.prepare("INSERT INTO dependencies VALUES (?,?,?,?,?)").run(
    edge,
    event,
    task,
    second,
    at,
  );
  db.prepare("INSERT INTO task_comments VALUES (?,?,?,?)").run(
    comment,
    task,
    " 保留正文\n历史 ",
    at,
  );
  db.prepare("INSERT INTO task_state_changes VALUES (?,?,?,?,?,?)").run(
    change,
    task,
    "in_progress",
    "not_started",
    " 历史 ",
    at,
  );
  return { db, event, task, second, at };
}
describe("SQLite v10 migration", () => {
  it("rejects future versions before touching schema", () => {
    const file = path(),
      raw = new Database(file);
    raw.pragma("user_version=11");
    raw.close();
    expect(() => createDatabase(file)).toThrow("version 11");
    const check = new Database(file);
    expect(check.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
    check.close();
  });
  it("migrates all legacy values and IDs and matches fresh constraints", () => {
    const file = path(),
      { db } = legacy(file);
    const names = [
      "events",
      "tasks",
      "dependencies",
      "task_comments",
      "task_state_changes",
    ];
    const before = Object.fromEntries(
      names.map((n) => [n, db.prepare(`SELECT * FROM ${n}`).all() as any[]]),
    );
    db.close();
    const upgraded = createDatabase(file),
      fresh = createDatabase(":memory:");
    try {
      expect(upgraded.raw.pragma("user_version", { simple: true })).toBe(10);
      for (const name of names) {
        const rows = upgraded.raw
          .prepare(
            `SELECT * FROM ${name === "task_comments" ? "comments" : name}`,
          )
          .all() as any[];
        expect(rows).toHaveLength(before[name]!.length);
        for (const old of before[name]!) {
          const row = rows.find((r) => r.id === old.id);
          for (const [key, value] of Object.entries(old)) {
            if (name === "tasks" && key.startsWith("position_")) {
              const l = upgraded.raw
                .prepare("SELECT x,y FROM task_layouts WHERE task_id=?")
                .get(old.id) as any;
              expect(l[key === "position_x" ? "x" : "y"]).toBe(value);
            } else if (!(name === "dependencies" && key === "event_id"))
              expect(row[key]).toEqual(value);
          }
        }
      }
      const schema = (d: Database.Database) =>
        d
          .prepare(
            "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all();
      expect(schema(upgraded.raw)).toEqual(schema(fresh.raw));
      expect(upgraded.raw.pragma("foreign_key_check")).toEqual([]);
      const backup = new SagnexStore(upgraded).exportBackup();
      expect(backup.events[0]).toMatchObject({
        kind: "project",
        summary: null,
        revision: 1,
      });
      expect(backup.tasks[0]).toMatchObject({ archivedAt: null, revision: 1 });
      expect(backup.comments[0]?.eventIdAtRecord).toBeNull();
    } finally {
      upgraded.close();
      fresh.close();
    }
  });
  it("rolls back the entire migration on bad legacy data", () => {
    const file = path(),
      { db, task } = legacy(file);
    db.pragma("ignore_check_constraints=ON");
    db.prepare("UPDATE tasks SET status='invalid' WHERE id=?").run(task);
    db.close();
    expect(() => createDatabase(file)).toThrow();
    const check = new Database(file);
    expect(check.pragma("user_version", { simple: true })).toBe(9);
    expect(
      check.prepare("SELECT content FROM task_comments").all(),
    ).toHaveLength(1);
    expect(
      check
        .prepare("SELECT name FROM sqlite_master WHERE name='task_layouts'")
        .all(),
    ).toHaveLength(0);
    check.close();
  });
  it("imports historical v3 explicitly without rewriting text or timestamps", () => {
    const db = createDatabase(":memory:");
    try {
      const s = new SagnexStore(db),
        at = "2020-01-01T00:00:00.000Z",
        e = crypto.randomUUID(),
        t = crypto.randomUUID();
      const v3 = {
        schemaVersion: 3,
        exportedAt: at,
        events: [
          {
            id: e,
            title: " e ",
            description: " d ",
            priority: "medium",
            archivedAt: null,
            createdAt: at,
            updatedAt: at,
          },
        ],
        tasks: [
          {
            id: t,
            eventId: e,
            title: " t ",
            description: " d ",
            status: "not_started",
            positionX: 1.25,
            positionY: -2.5,
            createdAt: at,
            updatedAt: at,
            statusChangedAt: at,
          },
        ],
        labels: [],
        eventLabels: [],
        dependencies: [],
        stateChanges: [],
        taskComments: [
          {
            id: crypto.randomUUID(),
            taskId: t,
            content: " historical\n ",
            createdAt: at,
          },
        ],
      };
      s.importBackup(v3);
      const b = s.exportBackup();
      expect(b.comments[0]).toMatchObject({
        content: " historical\n ",
        createdAt: at,
        eventIdAtRecord: null,
      });
      expect(b.taskLayouts).toEqual([{ taskId: t, x: 1.25, y: -2.5 }]);
    } finally {
      db.close();
    }
  });
});
