import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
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
export function createDatabase(path: string): DatabaseContext {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const raw = new Database(path);
  try {
    const version = raw.pragma("user_version", { simple: true }) as number;
    if (version > 11)
      throw new Error(`Unsupported database version ${version}`);
    const exists = raw
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'",
      )
      .get();
    if (exists && version !== 9 && version !== 10 && version !== 11)
      throw new Error(
        `Unsupported legacy database version ${version}; upgrade to v9 first`,
      );
    if (version === 10 && exists) {
      raw.transaction(() => {
        const cols = raw.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
        if (!cols.some((c) => c.name === "node_kind")) {
          raw.exec(
            "ALTER TABLE tasks ADD COLUMN node_kind TEXT NOT NULL DEFAULT 'task' CHECK(node_kind IN ('task','head'))",
          );
        }
        if ((raw.pragma("foreign_key_check") as unknown[]).length)
          throw new Error("Migration v10->v11 foreign key check failed");
        if (raw.pragma("integrity_check", { simple: true }) !== "ok")
          throw new Error("Migration v10->v11 integrity check failed");
        raw.pragma("user_version = 11");
      })();
    } else if (version !== 11) {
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
              if (!("node_kind" in value)) value.node_kind = "task";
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
        raw.pragma("user_version = 11");
      })();
    }
    raw.pragma("foreign_keys = ON");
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
