# v10 API kernel

Build `@sagnex/contracts` and `@sagnex/core` before building this package. The
API imports the pure rules from core; `store.ts` owns persistence and write
transactions, `queries.ts` owns aggregate read DTOs, and `schema.ts` contains
the complete version 10 DDL compiled into the server output.

Existing version 9 databases are rebuilt within one SQLite transaction, with
original values and IDs checked before setting `user_version`. Unknown newer
versions are rejected before schema or WAL changes. Older databases must first
be upgraded with the version 9 application. Infrastructure tables are retained;
JSON domain backups deliberately exclude credentials, auth codes and sessions.

Domain writes use a synchronous transaction that includes the idempotency
receipt. HTTP authorization runs before receipt lookup. Network preparation
(including downloading a WebDAV restore) happens outside that transaction; the
restore itself and its receipt commit together. Remote HTTP side effects cannot
be made atomic with SQLite across a process crash. Completed network operations
are replayed from receipts, and concurrent identical keys are serialized within
the process. Login endpoints retain their existing authentication lifecycle.

Task move canvas bounds use the existing Web editor's fixed 180 by 90 node
geometry. Any future variable-size editor needs a corresponding frozen contract
for measured bounds; coordinates are always read again when applying a plan.

Automatic backups default to every 24 hours, beginning one interval after
startup. Configure `SAGNEX_AUTO_BACKUP_ENABLED=false` to disable the timer or
`SAGNEX_AUTO_BACKUP_INTERVAL_HOURS` to change its interval. Manual runs remain
available. Backups and SHA-256 metadata live under `backups/auto` beside the
database (or under the configured backup directory). GFS retention is delegated
to core. Timers are unreferenced and closed through Fastify's `onClose` hook.
For `:memory:` databases without an explicit backup directory, no directory or
timer is created and manual runs return the unchanged empty backup status.

Timeline queries default to all history; review queries default to seven days.
Both return the latest records first and use opaque timestamp/ID/type cursors
that preserve the original time window between pages. Review governance lists
cover all unarchived projects independently of that window.

WebDAV uses the existing persisted endpoint settings and application password
provided during the current session. Set `SAGNEX_WEBDAV_PASSWORD` in the server
environment to make automatic synchronization survive server restarts without
persisting the password in domain backups. A sync failure is recorded in the
automatic backup status and does not undo the local snapshot.

The tests use native SQLite, including a real historical schema fixture,
migration rollback, v3 adaptation, v4 restore, transactional move/Focus/CAS/
receipt invariants, HTTP schemas and guards, and online backup/timer retention.
