import { randomUUID } from "node:crypto";
import { computeAutoLayout, computeLegacySdkLayout } from "@sagnex/core/layout";
import type { Dependency, EventRecord } from "@sagnex/contracts";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";
import { SagnexStore } from "./store.js";
import { validateBackupV4Integrity } from "@sagnex/core";
export type SagnexDatabase = BetterSQLite3Database<typeof schema>;
export interface DatabaseContext {
  raw: Database.Database;
  db: SagnexDatabase;
  path: string;
  close(): void;
}
const ddl = schema.v10SchemaSql;
function backupBeforeMigration(
  raw: Database.Database,
  path: string,
  version: number,
) {
  const dir = join(dirname(path), "backups");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "before-v13-" + Date.now() + "-" + randomUUID() + ".sqlite");
  raw.prepare("VACUUM INTO ?").run(file);
  const check = new Database(file, { readonly: true });
  try {
    if (
      check.pragma("integrity_check", { simple: true }) !== "ok" ||
      check.pragma("user_version", { simple: true }) !== version
    )
      throw Error("Invalid pre-migration backup");
  } finally {
    check.close();
  }
}

function installLayoutSchema(raw: Database.Database) {
  raw.exec(schema.layoutSchemaSql);
  raw.prepare("INSERT INTO layout_instance VALUES(1,?)").run(randomUUID());
}

function migrateLayout(raw: Database.Database, path: string) {
  const store = new SagnexStore({
    raw,
    db: drizzle(raw, { schema }),
    path,
    close: () => raw.close(),
  });
  raw
    .transaction(() => {
      installLayoutSchema(raw);
      raw.exec("UPDATE events SET layout_mode='manual'");
      const before = store.exportBackup();
      if (!validateBackupV4Integrity(before).valid)
        throw Error("Invalid v11 layout data");
      const save = raw.prepare(
        "INSERT INTO layout_migration_v12 VALUES(?,?,?)",
      );
      const write = raw.prepare(
        "UPDATE task_layouts SET x=?,y=? WHERE task_id=?",
      );
      const deps = store.all<Dependency>("dependencies", "retired_at IS NULL");
      for (const event of store.all<EventRecord>(
        "events",
        "archived_at IS NULL",
      )) {
        const tasks = store.rawTasks(event.id).filter((t) => !t.archivedAt);
        if (tasks.length === 1) continue;
        const old = tasks.map((t) => ({
          taskId: t.id,
          x: t.positionX,
          y: t.positionY,
        }));
        const byId = new Map(old.map((p) => [p.taskId, p]));
        const stacked = [0, 80].some((v) =>
          old.every((p) => p.x === v && p.y === v),
        );
        if (
          !stacked &&
          !computeLegacySdkLayout(tasks, deps).every(
            (p) =>
              byId.get(p.taskId)?.x === p.x && byId.get(p.taskId)?.y === p.y,
          )
        )
          continue;
        save.run(
          event.id,
          !tasks.length ? "empty" : stacked ? "stacked" : "legacy-sdk",
          JSON.stringify(old),
        );
        store.update("events", event.id, { layoutMode: "auto" });
        for (const p of computeAutoLayout(tasks, deps))
          if (write.run(p.x, p.y, p.taskId).changes !== 1)
            throw Error("Layout row missing");
      }
      const after = store.exportBackup();
      if (
        before.events.length !== after.events.length ||
        before.tasks.length !== after.tasks.length ||
        after.tasks.length !== after.taskLayouts.length ||
        (raw.pragma("foreign_key_check") as unknown[]).length ||
        raw.pragma("integrity_check", { simple: true }) !== "ok" ||
        !validateBackupV4Integrity(after).valid
      )
        throw Error("Migration v11->v12 integrity check failed");
      raw.pragma("user_version = 12");
    })
    .immediate();
}
export function createDatabase(path: string): DatabaseContext {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const raw = new Database(path);
  try {
    const version = raw.pragma("user_version", { simple: true }) as number;
    if (version > 13)
      throw new Error(`Unsupported database version ${version}`);
    const exists = raw
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'",
      )
      .get();
    if (
      exists &&
      version !== 9 &&
      version !== 10 &&
      version !== 11 &&
      version !== 12 && version !== 13
    )
      throw new Error(
        `Unsupported legacy database version ${version}; upgrade to v9 first`,
      );
    if (exists && version < 13 && path !== ":memory:")
      backupBeforeMigration(raw, path, version);
    if (!exists && version === 0) {
      raw.transaction(() => {
        raw.exec(schema.v12SchemaSql);
        raw
          .prepare("INSERT INTO layout_instance VALUES(1,?)")
          .run(randomUUID());
        raw.pragma("user_version = 12");
      })();
    } else if (!exists) {
      throw Error("Missing events table");
    } else if (version === 9) {
      raw.pragma("foreign_keys = OFF");
      raw.transaction(() => {
        const names = (
          raw
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            )
            .all() as { name: string }[]
        ).map((r) => r.name);
        const rows = new Map(
          names.map((n) => [
            n,
            raw.prepare(`SELECT * FROM "${n}"`).all() as Record<string, any>[],
          ]),
        );
        for (const name of names) raw.exec(`DROP TABLE "${name}"`);
        raw.exec(ddl);
        for (const [name, records] of rows) {
          const target = name === "task_comments" ? "comments" : name;
          for (const record of records) {
            const value = { ...record };
            if (name === "tasks") {
              delete value.position_x;
              delete value.position_y;
            }
            if (name === "dependencies") delete value.event_id;
            if (name === "task_comments") {
              value.event_id = null;
              value.kind = "note";
              value.event_id_at_record = null;
            }
            const columns = Object.keys(value);
            raw
              .prepare(
                `INSERT INTO "${target}" (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
              )
              .run(...Object.values(value));
            if (name === "tasks")
              raw
                .prepare("INSERT INTO task_layouts VALUES (?,?,?)")
                .run(record.id, record.position_x, record.position_y);
          }
          const restored = raw
            .prepare(`SELECT * FROM "${target}"`)
            .all() as Record<string, any>[];
          if (restored.length !== records.length)
            throw new Error(`Migration count mismatch: ${name}`);
          for (const record of records) {
            const match = restored.find((r) =>
              record.id
                ? r.id === record.id
                : r.event_id === record.event_id &&
                  r.label_id === record.label_id,
            );
            for (const [key, value] of Object.entries(record)) {
              if (
                name === "tasks" &&
                ["position_x", "position_y"].includes(key)
              )
                continue;
              if (name === "dependencies" && key === "event_id") continue;
              if (!match || match[key] !== value)
                throw new Error(`Migration value mismatch: ${name}.${key}`);
            }
          }
        }
        if ((raw.pragma("foreign_key_check") as unknown[]).length)
          throw new Error("Migration foreign key check failed");
        if (raw.pragma("integrity_check", { simple: true }) !== "ok")
          throw new Error("Migration integrity check failed");
        const store = new SagnexStore({
          raw,
          db: drizzle(raw, { schema }),
          path,
          close: () => raw.close(),
        });
        const integrity = validateBackupV4Integrity(store.exportBackup());
        if (!integrity.valid)
          throw new Error(
            "Migration domain integrity failed: " +
              JSON.stringify(integrity.issues),
          );
        raw.pragma("user_version = 10");
      })();
    }
    raw.pragma("foreign_keys = ON");
    if (raw.pragma("user_version", { simple: true }) === 10) {
      raw.transaction(() => {
        const cols = raw.prepare("PRAGMA table_info(tasks)").all() as {
          name: string;
        }[];
        if (!cols.some((c) => c.name === "node_kind")) {
          raw.exec(`ALTER TABLE tasks ADD COLUMN ${schema.nodeKindColumn}`);
        }
        if ((raw.pragma("foreign_key_check") as unknown[]).length)
          throw new Error("Migration v10->v11 foreign key check failed");
        if (raw.pragma("integrity_check", { simple: true }) !== "ok")
          throw new Error("Migration v10->v11 integrity check failed");
        raw.pragma("user_version = 11");
      })();
    }
    if (raw.pragma("user_version", { simple: true }) === 11)
      migrateLayout(raw, path);
    if (raw.pragma("user_version", { simple: true }) === 12) {
      raw.transaction(() => {
        raw.exec("ALTER TABLE tasks ADD COLUMN " + schema.dueDateColumn);
        if ((raw.pragma("foreign_key_check") as unknown[]).length ||
            raw.pragma("integrity_check", { simple: true }) !== "ok")
          throw new Error("Migration v12->v13 integrity check failed");
        raw.pragma("user_version = 13");
      })();
    }
    if (path !== ":memory:") raw.pragma("journal_mode = WAL");
    return {
      raw,
      db: drizzle(raw, { schema }),
      path,
      close: () => raw.close(),
    };
  } catch (error) {
    raw.close();
    throw error;
  }
}
