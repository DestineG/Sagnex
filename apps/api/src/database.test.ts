import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { readdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createDatabase } from "./database.js";
import { computeLegacySdkLayout } from "@sagnex/core/layout";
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
    raw.pragma("user_version=14");
    raw.close();
    expect(() => createDatabase(file)).toThrow("version 14");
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
      expect(upgraded.raw.pragma("user_version", { simple: true })).toBe(13);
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
      expect(s.task(t).dueDate).toBeNull();
      expect(s.getEvent(e).layoutMode).toBe("manual");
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

it("repairs only exact v11 fingerprints and retains a migration audit", () => {
  const file = path(),
    seed = createDatabase(file),
    s = new SagnexStore(seed);
  const ids: Record<string, string> = {};
  for (const kind of [
    "empty",
    "single",
    "manual",
    "legacy",
    "swapped",
    "stacked",
    "zero",
    "archived",
  ]) {
    const ev = s.createEvent({ title: kind });
    ids[kind] = ev.id;
    if (kind === "empty") continue;
    for (let i = 0; i < (kind === "single" ? 1 : 3); i++)
      s.createTask(ev.id, { title: String(i) });
    const tasks = s.rawTasks(ev.id);
    const old = computeLegacySdkLayout(tasks, []);
    for (const [i, p] of old.entries()) {
      const y =
        kind === "legacy"
          ? p.y
          : kind === "swapped"
            ? old[2 - i]!.y
            : kind === "manual" && i === 2
              ? 550
              : kind === "zero"
                ? 0
                : 80;
      seed.raw
        .prepare("UPDATE task_layouts SET x=?,y=? WHERE task_id=?")
        .run(kind === "zero" ? 0 : 80, y, p.taskId);
    }
    if (kind === "archived") s.setArchived(ev.id, true);
  }
  const before = s.exportBackup().taskLayouts;
  seed.raw.exec(
    "ALTER TABLE tasks DROP COLUMN due_date; DROP TABLE layout_instance; DROP TABLE layout_migration_v12; ALTER TABLE events DROP COLUMN layout_revision; ALTER TABLE events DROP COLUMN layout_mode; PRAGMA user_version=11",
  );
  seed.close();
  const upgraded = createDatabase(file);
  try {
    const store = new SagnexStore(upgraded);
    expect(upgraded.raw.pragma("user_version", { simple: true })).toBe(13);
    for (const [kind, id] of Object.entries(ids)) {
      const repaired = ["empty", "legacy", "stacked", "zero"].includes(kind);
      expect(store.getEvent(id).layoutMode).toBe(repaired ? "auto" : "manual");
      const audit = store.all("layout_migration_v12", "event_id=?", [id]);
      expect(audit).toHaveLength(repaired ? 1 : 0);
      const tasks = store.rawTasks(id);
      if (repaired)
        expect(
          new Set(tasks.map((t) => t.positionX + "," + t.positionY)).size,
        ).toBe(tasks.length);
      else
        for (const t of tasks)
          expect(before).toContainEqual({
            taskId: t.id,
            x: t.positionX,
            y: t.positionY,
          });
    }
  } finally {
    upgraded.close();
  }
  const again = createDatabase(file);
  try {
    expect(new SagnexStore(again).all("layout_migration_v12")).toHaveLength(4);
  } finally {
    again.close();
  }
});
it("round trips layout mode without runtime revisions and rotates the epoch on import", () => {
  const ctx = createDatabase(":memory:"),
    store = new SagnexStore(ctx);
  try {
    const event = store.write("create", {}, () =>
      store.createEvent({ title: "example" }),
    );
    store.createTask(event.id, { title: "A" });
    const backup = store.exportBackup();
    expect(JSON.stringify(backup)).not.toContain("layoutRevision");
    expect(JSON.stringify(backup)).not.toContain('"epoch"');
    backup.taskLayouts[0]!.x = 578;
    store.importBackup(backup);
    expect(store.getEvent(event.id)).toMatchObject({
      layoutMode: "auto",
      layoutRevision: 1,
      tasks: [{ positionX: 578 }],
    });
    delete backup.events[0]!.layoutMode;
    store.importBackup(backup);
    expect(store.getEvent(event.id)).toMatchObject({
      layoutMode: "manual",
      layoutRevision: 1,
      tasks: [{ positionX: 578 }],
    });
    expect(() =>
      store.layoutAction(event.id, {
        intent: "reflow",
        epoch: event.epoch!,
        expectedLayoutRevision: 1,
        force: true,
      }),
    ).toThrow("conflict");
  } finally {
    ctx.close();
  }
});

it("keeps v11 intact and backed up when a task has no layout", () => {
  const file = path(),
    seed = createDatabase(file),
    store = new SagnexStore(seed);
  store.createTask(store.createEvent({ title: "broken" }).id, {
    title: "missing",
  });
  seed.raw.exec(
    "ALTER TABLE tasks DROP COLUMN due_date; DROP TABLE layout_instance; DROP TABLE layout_migration_v12; ALTER TABLE events DROP COLUMN layout_revision; ALTER TABLE events DROP COLUMN layout_mode; DELETE FROM task_layouts; PRAGMA user_version=11",
  );
  seed.close();
  expect(() => createDatabase(file)).toThrow("Invalid v11 layout data");
  const directory = join(dirname(file), "backups");
  const snapshot = new Database(
    join(
      directory,
      readdirSync(directory).find((n) => n.startsWith("before-v13-"))!,
    ),
    { readonly: true },
  );
  try {
    expect(snapshot.pragma("user_version", { simple: true })).toBe(11);
    expect(snapshot.prepare("SELECT title FROM tasks").get()).toEqual({
      title: "missing",
    });
  } finally {
    snapshot.close();
  }
  const check = new Database(file);
  try {
    expect(check.pragma("user_version", { simple: true })).toBe(11);
    expect(
      check
        .prepare(
          "SELECT name FROM pragma_table_info('events') WHERE name='layout_mode'",
        )
        .get(),
    ).toBeUndefined();
    expect(check.prepare("SELECT title FROM tasks").get()).toEqual({
      title: "missing",
    });
  } finally {
    check.close();
  }
});

it.each([false, true])("S01 migrates v12 atomically, broken foreign key %s", (broken) => {
  const file = path();
  const seed = createDatabase(file);
  const store = new SagnexStore(seed);
  const event = store.createEvent({ title: "legacy" });
  const task = store.createTask(event.id, { title: "old" });
  store.transitionTask(task.id, { toStatus: "in_progress" });
  seed.raw.exec("ALTER TABLE tasks DROP COLUMN due_date; PRAGMA user_version=12");
  if (broken) {
    seed.raw.pragma("foreign_keys=OFF");
    seed.raw.exec("UPDATE tasks SET event_id='missing'");
  }
  const state = (db: Database.Database) => ["events", "task_layouts", "task_state_changes", "layout_instance"]
    .map(table => db.prepare("SELECT * FROM " + table).all());
  const before = state(seed.raw);
  seed.close();
  if (broken) expect(() => createDatabase(file)).toThrow("v12->v13 integrity");
  else {
    createDatabase(file).close();
    const reopened = createDatabase(file);
    expect(new SagnexStore(reopened).task(task.id)).toMatchObject({ status: "in_progress", dueDate: null });
    reopened.close();
  }
  const dir = join(dirname(file), "backups");
  const files = readdirSync(dir);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^before-v13-\d+-/);
  for (const [name, version] of [[file, broken ? 12 : 13], [join(dir, files[0]!), 12]] as const) {
    const db = new Database(name, { readonly: true });
    try {
      expect(db.pragma("user_version", { simple: true })).toBe(version);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      const columns = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
      expect(columns.filter(c => c.name === "due_date")).toHaveLength(version === 13 ? 1 : 0);
      expect(state(db)).toEqual(before);
    } finally { db.close(); }
  }
});
