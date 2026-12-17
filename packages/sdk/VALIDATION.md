# Phase 2 control-plane validation

2026-12-17, Windows PowerShell, Node 24.22.0, pnpm 11.9.0.
Branch: `DestineG/v10-phase2-control`.
Worktree: `C:\Users\six\orca\workspaces\Sagnex\v10-phase2-control`.

All commands below completed with exit code 0:

```text
corepack pnpm install --ignore-scripts
corepack pnpm --filter @sagnex/contracts build
corepack pnpm --filter @sagnex/core build
corepack pnpm --filter @sagnex/sdk build
corepack pnpm --filter @sagnex/mcp build
corepack pnpm --filter @sagnex/cli build
corepack pnpm --filter @sagnex/sdk typecheck
corepack pnpm --filter @sagnex/sdk test
corepack pnpm --filter @sagnex/mcp typecheck
corepack pnpm --filter @sagnex/mcp test
corepack pnpm --filter @sagnex/cli typecheck
corepack pnpm --filter @sagnex/cli test
corepack pnpm exec eslint packages/sdk packages/mcp packages/cli
git diff --check
node packages/cli/dist/index.js --help
```

Final test run at 19:12 Asia/Shanghai:

| Package | Test files | Passed tests |
| --- | ---: | ---: |
| SDK | 5 | 88 |
| MCP | 1 | 53 |
| CLI | 1 | 17 |

SDK coverage includes the frozen request methods/paths, idempotency headers,
query encoding, preserved structured errors, no retry/force, pagination-aware
resolution, profile precedence, real local custom-CA TLS verification, Bearer
headers, SSH arguments, timeout cleanup and failed-CA tunnel cleanup.

MCP covers all fifteen tools, input rejection, idempotency forwarding, conflict
classification, all task mutation actions, comments without status changes,
Focus removal scope, Inbox constraints, plan/move/relation contracts and the
absence of destructive tools. Official MCP clients exercise both in-memory
transport and the built stdio executable, including discovery of exactly 15 tools.

CLI covers Focus/all/cache brief, Focus, direct completion and successor hints,
explicit confirmation, preview/apply boundary handling, task archive/restore,
atomic plans, server read models, comment kinds, relations, metadata/list filters
and health/auth/destructive guard diagnostics.

No production service or database was accessed. API/Web end-to-end integration
belongs to the combined Phase 2 integration run; native SQLite build scripts
were deliberately skipped as requested. Only SDK, MCP, CLI and the installation-
generated lockfile were changed; contracts/core builds generated ignored dist
artifacts only. No push or deployment was performed.
