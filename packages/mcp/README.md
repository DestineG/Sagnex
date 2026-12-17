# @sagnex/mcp

First-class stdio MCP server. Build contracts, core and SDK before this package,
then launch `node packages/mcp/dist/index.js` (or the `sagnex-mcp` bin).
Configure the same SDK profile file/environment used by `sagnex`; stdout is
reserved for MCP protocol messages and startup failures go to stderr.

Exactly fifteen tools are registered:

- Read: `sagnex_brief`, `sagnex_query_events`, `sagnex_get_task`,
  `sagnex_search`, `sagnex_review`.
- Daily: `sagnex_add_comments`, `sagnex_transition_task`,
  `sagnex_capture_inbox`, `sagnex_set_focus`.
- Structure: `sagnex_plan_event`, `sagnex_update_event`, `sagnex_mutate_task`,
  `sagnex_move_tasks_preview`, `sagnex_move_tasks_apply`, `sagnex_set_relation`.

Schemas are discoverable through MCP `tools/list`. Mutation DTOs are under
`input`; `sagnex_mutate_task` has a `mutation` discriminated by `action`.
References accept UUID, eight-character prefix or a unique title substring.
Comments accept `{target: {type: 'task', taskId}, content, kind}` or an event
target. Every persistent write requires an explicit top-level `idempotencyKey`
(trimmed, nonempty, at most 255 characters). Missing, empty or whitespace-only
keys are rejected before any SDK call. Callers must reuse a stable action ID
when retrying; the server never generates a random key. Only
`sagnex_move_tasks_preview` and `sagnex_plan_event` with `input.dryRun: true`
may omit the key; a supplied key must still be valid. Plan application, including
omitted or false `dryRun`, requires the key. Write responses preserve the server payload and
include `id`, `revision`, and `operationKey` (nullable where the operation has no
single versioned entity). Batch comment and move receipts retain server keys.

Plan accepts `{input: {title, tasks, edges, relations, focus, dryRun}}`.
Capture requires the configured Inbox or an explicit live collection; it never
silently creates or chooses a collection. Focus `scope: 'all'` requires an event
target and `focused: false`. Move apply requires the preview's hash, revisions,
and explicit boundary IDs/reason. Layout uses the shared core topological layers.

401/403 and each 409 code are returned as structured tool errors. No retries,
automatic force, shell invocation, SQLite access, hard delete or restore tools.
The test suite also connects an official MCP client to the server using in-memory
transport to verify the inventory and protocol responses.
