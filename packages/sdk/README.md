# @sagnex/sdk

Browser/Node typed client for the frozen v10 HTTP protocol. The root entry uses
standard fetch and has no Node imports. Runtime dependencies are contracts and
core only. Build contracts and core before this package.

```ts
import { SagnexClient, FetchTransport, resolveTask } from '@sagnex/sdk';
const client = new SagnexClient(new FetchTransport('https://sagnex.example'));
const { task } = await resolveTask(client, 'unique task title');
await client.transitionTask(task.id, {
  toStatus: 'completed', expectedRevision: task.revision
}, { idempotencyKey: 'stable-action-id' });
```

Each write accepts a final `WriteOptions` argument and sends `Idempotency-Key`.
Expected revisions stay in mutation bodies. `SagnexApiError` preserves `status`,
`code`, `message`, and `details`; neither transport retries or adds confirmation.
Lists and read models retain their server cursors. Entity resolution supports
UUIDs, exactly eight hexadecimal prefix characters, and unique title substrings.
Ambiguity includes all candidates, including across pages and archived events.
Task resolution reads complete event graphs because preview tasks are bounded.

```ts
import { createTransportForProfile, resolveProfile } from '@sagnex/sdk/node';
const client = new SagnexClient(await createTransportForProfile(resolveProfile().resolved));
try { await client.brief({ mode: 'focus' }); } finally { await client.close(); }
```

The Node subpath owns shared `~/.config/sagnex/config.json` configuration,
CLI override > environment > profile precedence, Bearer tokens, verified custom
CA TLS, SSH forwarding and tunnel cleanup. Existing `SAGNEX_CONFIG`,
`SAGNEX_PROFILE`, `SAGNEX_URL`, `SAGNEX_TOKEN`, `SAGNEX_CA_CERT`, and
`SAGNEX_SSH_HOST` settings remain supported. The default profile is `prod`;
`local` defaults to `http://127.0.0.1:4784`.

Administrative SDK methods mirror the complete frozen route table, including
hard delete, backup import and WebDAV operations. The API remains responsible for
authorization and destructive guards. MCP and CLI expose no hard delete or
restore/import tools. `probeDestructiveGuard` only targets the reserved nil UUID.

Tests use mock transports, local TLS/HTTP servers and mocked SSH processes;
they never connect to a production Sagnex instance.
