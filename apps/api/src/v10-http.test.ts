import { afterEach, beforeEach, expect, it } from "vitest";
import * as C from "@sagnex/contracts";
import { createApp } from "./app.js";
import { createDatabase, type DatabaseContext } from "./database.js";
let db: DatabaseContext, app: ReturnType<typeof createApp>;
beforeEach(() => {
  db = createDatabase(":memory:");
  app = createApp(db);
});
afterEach(async () => {
  await app.close();
  db.close();
});
it("returns schema-valid errors and confirms direct completion in a single history record", async () => {
  const event = (
    await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "chain" },
    })
  ).json();
  const a = (
    await app.inject({
      method: "POST",
      url: `/api/events/${event.id}/tasks`,
      payload: { title: "a" },
    })
  ).json();
  const b = (
    await app.inject({
      method: "POST",
      url: `/api/tasks/${a.id}/successors`,
      payload: { title: "b" },
    })
  ).json().task;
  const blocked = await app.inject({
    method: "POST",
    url: `/api/tasks/${b.id}/transition`,
    payload: { toStatus: "completed" },
  });
  expect(blocked.statusCode).toBe(409);
  expect(C.apiErrorSchema.parse(blocked.json()).error.code).toBe(
    "SOFT_DEPENDENCY_CONFIRMATION",
  );
  const confirmed = await app.inject({
    method: "POST",
    url: `/api/tasks/${b.id}/transition`,
    payload: { toStatus: "completed", confirmSoftDependencies: true },
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  C.transitionTaskResultSchema.parse(confirmed.json());
  const history = (await app.inject(`/api/tasks/${b.id}/history`)).json();
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({
    fromStatus: "not_started",
    toStatus: "completed",
  });
  const invalid = await app.inject({
    method: "POST",
    url: "/api/events",
    payload: { title: "" },
  });
  expect(invalid.statusCode).toBe(400);
  C.apiErrorSchema.parse(invalid.json());
});
it("returns frozen read DTOs, paginates and performs transactional CAS and receipt replay", async () => {
  const payload = {
      title: "Plan",
      tasks: [{ key: "a", title: "Task" }],
      focus: { type: "event" },
    },
    headers = { "idempotency-key": "plan" };
  const first = await app.inject({
    method: "POST",
    url: "/api/events/plan",
    payload,
    headers,
  });
  expect(first.statusCode, first.body).toBe(201);
  const p = C.planEventResultSchema.parse(first.json());
  const replay = await app.inject({
    method: "POST",
    url: "/api/events/plan",
    payload,
    headers,
  });
  expect(replay.json()).toEqual(first.json());
  const conflict = await app.inject({
    method: "POST",
    url: "/api/events/plan",
    payload: { ...payload, title: "different" },
    headers,
  });
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
  const cas = await app.inject({
    method: "PATCH",
    url: `/api/events/${p.graph.id}`,
    payload: { title: "no", expectedRevision: 999 },
  });
  expect(cas.statusCode).toBe(409);
  expect(cas.json().error.code).toBe("REVISION_CONFLICT");
  for (const [url, schema] of [
    ["/api/focus", C.focusWorkspaceSchema],
    ["/api/brief", C.briefResponseSchema],
    ["/api/review", C.reviewDigestResponseSchema],
    ["/api/timeline", C.timelineResponseSchema],
    ["/api/search?q=Task", C.searchResponseSchema],
    ["/api/events?limit=1", C.eventListResponseSchema],
    [`/api/tasks/${p.taskIdsByKey.a}`, C.taskDetailSchema],
    ["/api/backups/auto-status", C.autoBackupStatusSchema],
  ] as const) {
    const r = await app.inject(url);
    expect(r.statusCode, r.body).toBe(200);
    schema.parse(r.json());
  }
  const dry = await app.inject({
    method: "POST",
    url: "/api/events/plan",
    payload: { title: "dry", dryRun: true },
  });
  expect(dry.statusCode).toBe(200);
  expect(db.raw.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({
    n: 1,
  });
});
it("authenticates before looking up receipts and blocks all hard deletion routes", async () => {
  await app.close();
  app = createApp(db, { auth: { apiToken: "rw", readOnlyApiToken: "ro" } });
  const id = crypto.randomUUID();
  for (const url of [
    `/api/tasks/${id}`,
    `/api/comments/${id}`,
    `/api/task-comments/${id}`,
    `/api/tasks/${id}/`,
    `/api/comments/%61`,
  ]) {
    const r = await app.inject({
      method: "DELETE",
      url,
      headers: { authorization: "Bearer rw" },
    });
    expect(r.statusCode, r.body).toBe(403);
    expect(r.json().error.code).toBe("DESTRUCTIVE_BLOCKED");
  }
  const request = {
    method: "POST" as const,
    url: "/api/events",
    payload: { title: "private" },
    headers: { authorization: "Bearer rw", "idempotency-key": "secret" },
  };
  expect((await app.inject(request)).statusCode).toBe(201);
  const unauthorized = await app.inject({
    ...request,
    headers: { authorization: "Bearer wrong", "idempotency-key": "secret" },
  });
  expect(unauthorized.statusCode).toBe(401);
});
