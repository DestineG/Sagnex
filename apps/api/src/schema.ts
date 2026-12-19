import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
export const webdavSettings = sqliteTable("webdav_settings", {
  id: text("id").primaryKey(),
  endpoint: text("endpoint").notNull(),
  username: text("username").notNull(),
  remotePath: text("remote_path").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const authCodes = sqliteTable("auth_codes", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
  consumedAt: text("consumed_at"),
  createdAt: text("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  absoluteExpiresAt: text("absolute_expires_at").notNull(),
});

export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    kind: text("kind").notNull().default("project"),
    priority: text("priority").notNull().default("medium"),
    summary: text("summary"),
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    revision: integer("revision").notNull().default(1),
    layoutMode: text("layout_mode", { enum: ["auto", "manual"] })
      .notNull()
      .default("auto"),
    layoutRevision: integer("layout_revision").notNull().default(1),
  },
  (table) => [
    check("events_layout_mode", sql`${table.layoutMode} IN ('auto','manual')`),
    check("events_layout_revision", sql`${table.layoutRevision} >= 1`),
  ],
);
export const dueDateColumn = "due_date TEXT NULL";
export const nodeKindColumn =
  "node_kind TEXT NOT NULL DEFAULT 'task' CHECK(node_kind IN ('task','head'))";
const modeColumn =
  "layout_mode TEXT NOT NULL DEFAULT 'auto' CHECK(layout_mode IN ('auto','manual'))";
const revisionColumn =
  "layout_revision INTEGER NOT NULL DEFAULT 1 CHECK(layout_revision>=1)";
const layoutTables = `
 CREATE TABLE layout_instance(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL);
 CREATE TABLE layout_migration_v12(event_id TEXT PRIMARY KEY,reason TEXT NOT NULL,positions_json TEXT NOT NULL);
`;
export const layoutSchemaSql = `
 ALTER TABLE events ADD COLUMN ${modeColumn};
 ALTER TABLE events ADD COLUMN ${revisionColumn};
 ${layoutTables}`;

// Keep fresh DDL identical to SQLite's ADD COLUMN result for upgraded databases.
function schemaSql(version: 10 | 12) {
  return `CREATE TABLE events (
  id          TEXT PRIMARY KEY NOT NULL,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'project' CHECK(kind IN ('project','domain','practice','collection')),
  priority    TEXT NOT NULL DEFAULT 'medium'  CHECK(priority IN ('high','medium','low')),
  summary     TEXT,
  archived_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  revision    INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0)
${version === 12 ? `, ${modeColumn}, ${revisionColumn}` : ""});

CREATE TABLE tasks (
  id                TEXT PRIMARY KEY NOT NULL,
  event_id          TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  title             TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL CHECK(status IN ('not_started','in_progress','paused','completed')),
  archived_at       TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  status_changed_at TEXT NOT NULL,
  revision          INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0)
${version === 12 ? `, ${nodeKindColumn}` : ""});


CREATE TABLE task_layouts (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  x       REAL NOT NULL,
  y       REAL NOT NULL
);

CREATE TABLE dependencies (
  id                TEXT PRIMARY KEY NOT NULL,
  source_task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  target_task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  created_at        TEXT NOT NULL,
  retired_at        TEXT,
  retirement_reason TEXT,
  CHECK(source_task_id <> target_task_id)
);



CREATE TABLE task_state_changes (
  id                TEXT PRIMARY KEY NOT NULL,
  task_id           TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  from_status       TEXT NOT NULL CHECK(from_status IN ('not_started','in_progress','paused','completed')),
  to_status         TEXT NOT NULL CHECK(to_status IN ('not_started','in_progress','paused','completed')),
  comment           TEXT,
  changed_at        TEXT NOT NULL,
  event_id_at_record TEXT REFERENCES events(id) ON DELETE RESTRICT
);


CREATE TABLE task_moves (
  id            TEXT PRIMARY KEY NOT NULL,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  from_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  to_event_id   TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  moved_at      TEXT NOT NULL,
  operation_key TEXT
);


CREATE TABLE comments (
  id                 TEXT PRIMARY KEY NOT NULL,
  event_id           TEXT REFERENCES events(id) ON DELETE RESTRICT,
  task_id            TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  kind               TEXT NOT NULL DEFAULT 'note' CHECK(kind IN ('note','decision','milestone')),
  content            TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  event_id_at_record TEXT REFERENCES events(id) ON DELETE RESTRICT,
  CHECK((event_id IS NOT NULL) + (task_id IS NOT NULL) = 1)
);


CREATE TABLE focus_items (
  id         TEXT PRIMARY KEY NOT NULL,
  event_id   TEXT REFERENCES events(id) ON DELETE RESTRICT,
  task_id    TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK((event_id IS NOT NULL) + (task_id IS NOT NULL) = 1)
);



CREATE TABLE event_relations (
  id              TEXT PRIMARY KEY NOT NULL,
  source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  target_event_id TEXT REFERENCES events(id) ON DELETE RESTRICT,
  target_task_id  TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK(kind IN ('follows','contributes_to')),
  created_at      TEXT NOT NULL,
  CHECK((target_event_id IS NOT NULL) + (target_task_id IS NOT NULL) = 1),
  CHECK(target_event_id IS NULL OR source_event_id <> target_event_id),
  CHECK(kind <> 'follows' OR target_event_id IS NOT NULL)
);


CREATE TABLE operation_receipts (
  operation_key TEXT PRIMARY KEY NOT NULL,
  request_hash  TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE labels (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'tag',
  created_at TEXT NOT NULL
);
CREATE TABLE event_labels (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE RESTRICT,
  UNIQUE(event_id, label_id)
);
CREATE TABLE auth_codes (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL
);
CREATE TABLE webdav_settings (
  id TEXT PRIMARY KEY NOT NULL,
  endpoint TEXT NOT NULL,
  username TEXT NOT NULL,
  remote_path TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX tasks_event_idx ON tasks(event_id,archived_at,status);
CREATE INDEX tasks_updated_idx ON tasks(updated_at,id);
CREATE UNIQUE INDEX dependencies_pair_idx ON dependencies(source_task_id,target_task_id) WHERE retired_at IS NULL;
CREATE INDEX dependencies_source_idx ON dependencies(source_task_id,retired_at);
CREATE INDEX dependencies_target_idx ON dependencies(target_task_id,retired_at);
CREATE INDEX changes_task_idx ON task_state_changes(task_id,changed_at,id);
CREATE INDEX changes_time_idx ON task_state_changes(changed_at,id);
CREATE INDEX moves_task_idx ON task_moves(task_id,moved_at,id);
CREATE INDEX comments_event_idx ON comments(event_id,created_at,id);
CREATE INDEX comments_task_idx ON comments(task_id,created_at,id);
CREATE INDEX comments_kind_idx ON comments(kind,created_at,id);
CREATE UNIQUE INDEX focus_event_idx ON focus_items(event_id) WHERE event_id IS NOT NULL;
CREATE UNIQUE INDEX focus_task_idx ON focus_items(task_id) WHERE task_id IS NOT NULL;
CREATE UNIQUE INDEX relations_event_idx ON event_relations(source_event_id,kind,target_event_id) WHERE target_event_id IS NOT NULL;
CREATE UNIQUE INDEX relations_task_idx ON event_relations(source_event_id,kind,target_task_id) WHERE target_task_id IS NOT NULL;
CREATE INDEX event_labels_label_idx ON event_labels(label_id);
CREATE INDEX auth_codes_email_idx ON auth_codes(email,created_at);
CREATE INDEX sessions_expires_idx ON sessions(expires_at);
CREATE TRIGGER dependencies_insert_guard BEFORE INSERT ON dependencies WHEN NEW.retired_at IS NULL BEGIN
SELECT CASE WHEN (SELECT event_id FROM tasks WHERE id=NEW.source_task_id) <> (SELECT event_id FROM tasks WHERE id=NEW.target_task_id) OR EXISTS(SELECT 1 FROM tasks WHERE id IN (NEW.source_task_id,NEW.target_task_id) AND archived_at IS NOT NULL) THEN RAISE(ABORT,'Invalid active dependency') END; END;
CREATE TRIGGER dependencies_update_guard BEFORE UPDATE ON dependencies WHEN NEW.retired_at IS NULL BEGIN
SELECT CASE WHEN (SELECT event_id FROM tasks WHERE id=NEW.source_task_id) <> (SELECT event_id FROM tasks WHERE id=NEW.target_task_id) OR EXISTS(SELECT 1 FROM tasks WHERE id IN (NEW.source_task_id,NEW.target_task_id) AND archived_at IS NOT NULL) THEN RAISE(ABORT,'Invalid active dependency') END; END;
CREATE TRIGGER tasks_owner_guard AFTER UPDATE OF event_id,archived_at ON tasks BEGIN
SELECT CASE WHEN EXISTS(SELECT 1 FROM dependencies d JOIN tasks s ON s.id=d.source_task_id JOIN tasks t ON t.id=d.target_task_id WHERE d.retired_at IS NULL AND (s.event_id<>t.event_id OR s.archived_at IS NOT NULL OR t.archived_at IS NOT NULL)) THEN RAISE(ABORT,'Invalid active dependency') END; END;`;
}
export const v10SchemaSql = schemaSql(10);
export const v12SchemaSql = schemaSql(12) + layoutTables;
