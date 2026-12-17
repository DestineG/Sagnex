# @sagnex/core — v10 Phase 1 integration baseline

Pure synchronous domain rules. Runtime dependency: only @sagnex/contracts.
No database, filesystem, network, clock reads, random ID generation or UI dependencies.
Build contracts before core. Both packages ship ESM and TypeScript declarations.

## Public functions

- calculateEventExecution(kind, tasks): excludes archived tasks. Project precedence is
  empty → planning; all complete → completed; any running → in_progress;
  any paused → paused; some complete with remaining unstarted → stalled;
  otherwise ready. Other kinds always return null execution status. Counts are
  { total, notStarted, inProgress, paused, completed }; activity is based only on
  running, unarchived tasks.
- validateTaskTransition(task, toStatus, tasks, dependencies, confirmSoftDependencies?):
  returns { noOp, blockingTaskIds }, or throws DomainError with code, details and
  statusCode. Supply all predecessor tasks. Same-state requests are no-ops.
  Confirmation is required for entering in_progress or directly completing an
  unstarted task with live unfinished predecessors.
- computeTopologicalLayers(taskIds, dependencies): sorted layers; throws on cycles.
  The explicit node set defines the induced graph. Retired edges are excluded.
  detectCycle returns a boolean for that graph.
- computeReadyTasks(tasks, dependencies, focusedTaskIds): unarchived not_started
  tasks in the expanded Focus set with no live unfinished predecessors.
  Supply all predecessor tasks, not only focused tasks. Kind is intentionally
  absent from eligibility.
- collectFocusWorkspace(events, tasks, focusItems): expands event/task union,
  follows current task ownership, ignores archived targets, deduplicates by UUID.
  Returns groups, projects, domainsAndCollections, practices and taskIds.
  Groups sort by event priority, earliest applicable Focus timestamp, event ID;
  tasks sort by earliest applicable Focus timestamp and task ID. Ascending UTC
  ISO timestamps and binary string comparison provide stable ties.
- planTaskMove(input, context): returns MoveTasksPreviewResult. Context must include
  source/target records, all boundary endpoint tasks, active dependencies, and
  measured canvas { taskId, x, y, width, height } for moved tasks and all live
  destination tasks. Moves the selected bounding box to the right of the complete
  destination box with an 80px default gap. Relative placement is preserved;
  empty destinations keep original coordinates. planHash is portable SHA-256 over
  canonical plan content plus measured bounds. Input collection ordering does not
  affect the hash; layout changes do, even without revision changes.
- adaptBackupV3ToV4(unknown): parses the explicit historical v3 schema and preserves
  its defaults, text and timestamps; returns v4 records with separate taskLayouts,
  null historical eventIdAtRecord and empty new tables. Run integrity validation
  separately before import.
- validateBackupV4Integrity(unknown): returns { valid, issues: [{ path, message }] }.
  Checks schemas, table-local UUID uniqueness, normalized label-name uniqueness,
  a layout for every task, target-type-aware composite uniqueness, all FKs,
  active edge endpoints and cycles, archived Focus, XOR and relation restrictions.
  Retired edges may connect tasks now belonging to different events.
- planGfsRetention(snapshots, now, policy?): returns { keep, remove, tiers }.
  Default is 7 UTC calendar days, 4 Monday-based weeks and 12 calendar months,
  including the current buckets; newest snapshot per bucket wins, ID breaks ties.
  Tier sets overlap, keep is their union, future snapshots are protected.
  Invalid times, duplicate IDs and invalid policy counts fail before deletion.

## Phase 2 handoff

Contracts are exported from the package root. Entity records use explicit nulls
for absent XOR targets. Input types use z.input so create defaults can be omitted;
parse before passing normalized data to persistence. UpdateEventInput never
injects creation defaults. Task positions remain flattened on read DTOs, but
backup tasks contain only execution facts and taskLayouts contains coordinates.
Dragging layout must not change task timestamps or revisions.

API transactions own authorization, CAS, idempotency, UUID/time allocation and
side effects. Recompute move plans inside the write transaction and compare
planHash plus both expected revisions; require exactly the boundary dependency
IDs and a retirement reason before retiring edges. Keep UUIDs/history, append
TaskMove records, and increment structural event revisions atomically. Task
Focus and task-target relations follow task IDs without rewriting event IDs.
On completion remove only task-level Focus and return live unfinished direct
successors in suggestedNextTasks; never auto-focus them. Archive removes affected
Focus, restoration does not restore it. No-op transitions create no history.

Web consumes FocusWorkspace's three arrays and governance counts. The core
grouping result is a pure intermediate representation; API enriches it with
EventSummary, comments, blockers and bounded query counts. Preview comments are
full Comment DTOs. EventSummary no longer exposes v9 status or flat task counts.
PlanEvent uses client-local task keys, edge sourceKey/targetKey, and optional
event or task-key Focus; server resolves keys in one transaction.

SDK/MCP/CLI send Idempotency-Key in the HTTP header and expectedRevision in
mutation bodies. WriteOptions and MutationReceipt describe this boundary.
ApiError is { error: { code, message, details? } }; preserve 409 confirmation and
conflict codes rather than automatically retrying with force. RemoveFocus uses
an explicit target, or { eventId, scope: 'all' } for clearing an event's workset.

backupEnvelopeSchema now means v4 only. Explicitly parse v3 with
backupEnvelopeV3Schema before adaptation. V3 retains the old 500-character state
comment and 1000-character task comment bounds and missing-field defaults.
V4 historical strings have no new-input trimming or size limits. Full restore
must call validateBackupV4Integrity before replacing anything. eventShareBundle
has a different shape and bundleType plus externalReferences; it cannot parse as
a full restore envelope. Never drop external history silently.

## Validation environment

Windows PowerShell, Node 24.22.0, corepack pnpm 11.9.0. Initial full install
failed in the existing API dependency better-sqlite3 11.10.0 (no Node 24
prebuilt binary and no Python toolchain). Installation with --ignore-scripts
completed; subsequent exact corepack pnpm install succeeded as up to date.
Contracts/core do not use native modules. This does not verify the API native
SQLite installation; Phase 2 should use a supported Node/prebuilt combination
or provision its native build tools.

Run the seven package validation commands from the task after installation:
contracts/core build, contracts/core typecheck, contracts/core test, and
corepack pnpm exec eslint packages/contracts packages/core.

Git changes are restricted to contracts, core and pnpm-lock.yaml.

## Freeze review additions

EventGraph and TimelineResponse now use HydratedEventRelation with source titles,
optional incoming/outgoing direction and nullable target event/task summaries.
Raw EventRelation remains the persistence/backup contract. Review, timeline and
search responses include referencedEvents (EventRef) and referencedTasks (TaskRef)
for resolving historical IDs without per-row requests. FocusWorkspace includes
inboxEventId and readyToArchiveProjectCount; review includes readyToArchiveProjects.

Shared query parsers are listEventsQuerySchema, briefQuerySchema, reviewQuerySchema,
timelineQuerySchema and searchQuerySchema, with corresponding input types.
List event filters are kind, projectExecutionStatus, activityState, priority,
labelId, archived, focused, active and search; preview defaults to false.
Boolean filters accept booleans or exact HTTP strings true/false; absent filters
remain absent. Every query accepts cursor and limit (1–100, default 50).
Brief mode defaults to focus. Review/timeline accept optional ISO since/until,
reject reversed windows, and leave missing time-bound defaults to the API.
Search requires q, trimmed and nonempty. Unknown query names are rejected.

UpdateEventInput uses archived: boolean, allowing summary and archive in one
request; the server assigns the timestamp. New event/plan creation has no
expectedRevision, including embedded plan tasks. Plan keys are trimmed, duplicate
edge pairs and duplicate layout task IDs are rejected. New comments allow 4000
characters for every kind; historical v3 parsing is unchanged. CONFLICT and
PLAN_HASH_MISMATCH are exported error codes.

## File inventory

- contracts: package.json; src/index.ts, entities.ts, primitives.ts, events.ts,
  tasks.ts, comments.ts, focusItems.ts, relations.ts, inputs.ts, queries.ts,
  errors.ts, backup.ts, legacyV3.ts, references.ts; test/schemas.test.ts,
  freezeFixes.test.ts.
- core: package.json, tsconfig.json, README.md;
  src/index.ts, eventStatus.ts, taskTransition.ts, dag.ts, taskMove.ts, focus.ts,
  backup.ts, backupRetention.ts; test/fixtures.ts, eventStatus.test.ts,
  taskTransition.test.ts, dag.test.ts, taskMove.test.ts, focus.test.ts,
  backup.test.ts, backupRetention.test.ts, backupIntegrityFixes.test.ts.
- workspace: pnpm-lock.yaml (new core importer and Vitest development dependencies).
