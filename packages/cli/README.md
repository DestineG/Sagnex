# @sagnex/cli

Thin v10 command shell over `@sagnex/sdk` and its shared Node profile transport.
Run `sagnex --help` for commands and options. `--json` preserves structured
results; writes accept `--idempotency-key`, and revision-aware mutations accept
`--expected-revision`.

`brief` defaults to Focus. `brief --all` uses the all-events read model;
`brief --cache` emits 5–12 L1 lines with stable event/task IDs.
`digest`, `timeline`, and `search` use bounded server read models; returned cursors
remain visible in the output. They never export the database for aggregation.

`done <task>` sends one direct completed transition. `--force` is an explicit
request to confirm soft dependencies; a 409 is otherwise returned without retry.
Completion reports removed task Focus and suggested successors without focusing
them automatically. Task deletion is replaced by `task archive [--restore]`.

`task move a,b --to destination` previews the server plan. Execution requires
`--apply`; boundary edges additionally require `--retire-reason`. Apply uses the
preview's exact edge IDs, plan hash and source/target revisions.
`plan --file plan.json [--dry-run]` sends the contract-shaped plan to the server
atomically, including kind, summary, task keys, edges, relations and Focus.

`focus rm <event>` removes only the event Focus. `--task <task>` targets one task;
`--all` explicitly clears that event's entire workset. `comment --event` selects
an event target; `relation add ... --task` selects a task relation target.

`doctor` checks v10 health, authentication, and `DESTRUCTIVE_BLOCKED` responses
for reserved nil-UUID task/event DELETE probes. It never targets existing data.
No hard-delete, backup-import or WebDAV restore commands are provided.
