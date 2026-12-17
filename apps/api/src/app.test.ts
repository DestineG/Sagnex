import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import {
  authOptionsFromEnvironment,
  isDestructiveApiTokenRoute,
} from "./auth.js";
import { createDatabase, type DatabaseContext } from "./database.js";

describe("API", () => {
  let context: DatabaseContext;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    context = createDatabase(":memory:");
    app = createApp(context);
  });
  afterEach(async () => {
    await app.close();
    context.close();
  });

  it("archives and returns an event", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "事件", description: "", labelIds: [] },
    });
    expect(created.statusCode).toBe(201);
    const event = created.json();
    const archived = await app.inject({
      method: "POST",
      url: `/api/events/${event.id}/archive`,
    });
    expect(archived.statusCode, archived.body).toBe(200);
    expect(archived.json().archivedAt).toBeTruthy();
  });

  it("copies an event with a validated copy mode", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "事件", description: "", labelIds: [] },
    });
    const event = created.json();
    const copied = await app.inject({
      method: "POST",
      url: `/api/events/${event.id}/copy`,
      payload: { title: "事件副本", mode: "shallow" },
    });
    expect(copied.statusCode, copied.body).toBe(201);
    expect(copied.json()).toMatchObject({
      title: "事件副本",
      archivedAt: null,
    });
    const invalid = await app.inject({
      method: "POST",
      url: `/api/events/${event.id}/copy`,
      payload: { title: "无效副本", mode: "unknown" },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("filters by the expanded event statuses", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "待开始事件", description: "", labelIds: [] },
    });
    const event = created.json();
    await app.inject({
      method: "POST",
      url: `/api/events/${event.id}/tasks`,
      payload: { title: "任务", description: "", positionX: 0, positionY: 0 },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/events?projectExecutionStatus=ready",
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().events).toEqual([
      expect.objectContaining({
        id: event.id,
        projectExecutionStatus: "ready",
      }),
    ]);
  });

  it("restricts deletion of tasks with history", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "事件", description: "", labelIds: [] },
    });
    const event = created.json();
    const taskResponse = await app.inject({
      method: "POST",
      url: `/api/events/${event.id}/tasks`,
      payload: { title: "任务", description: "", positionX: 0, positionY: 0 },
    });
    const task = taskResponse.json();
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/transition`,
      payload: { toStatus: "in_progress", confirmSoftDependencies: false },
    });
    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/tasks/${task.id}`,
    });
    expect(deleted.statusCode, deleted.body).toBe(409);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/history`,
        })
      ).statusCode,
    ).toBe(200);
  });

  it("creates a validated successor task with its dependency", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "任务链", description: "", labelIds: [] },
    });
    const sourceResponse = await app.inject({
      method: "POST",
      url: `/api/events/${created.json().id}/tasks`,
      payload: { title: "起点", description: "", positionX: 40, positionY: 80 },
    });
    const source = sourceResponse.json();
    const successor = await app.inject({
      method: "POST",
      url: `/api/tasks/${source.id}/successors`,
      payload: {
        title: "后继",
        description: "",
        positionX: 310,
        positionY: 80,
      },
    });
    expect(successor.statusCode, successor.body).toBe(201);
    expect(successor.json()).toMatchObject({
      task: { title: "后继", eventId: created.json().id },
      dependency: { sourceTaskId: source.id },
    });
    const invalid = await app.inject({
      method: "POST",
      url: `/api/tasks/${source.id}/successors`,
      payload: { title: "", description: "" },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("creates, lists, and deletes task comments", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "评论事件", description: "", labelIds: [] },
    });
    const taskResponse = await app.inject({
      method: "POST",
      url: `/api/events/${created.json().id}/tasks`,
      payload: { title: "任务", description: "", positionX: 0, positionY: 0 },
    });
    const task = taskResponse.json();
    const comment = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/comments`,
      payload: { content: "评论内容" },
    });
    expect(comment.statusCode, comment.body).toBe(201);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/comments`,
        })
      ).json(),
    ).toEqual([expect.objectContaining({ content: "评论内容" })]);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/task-comments/${comment.json().id}`,
        })
      ).statusCode,
    ).toBe(204);
  });

  it("reports the effective pre-restore backup directory", async () => {
    const response = await app.inject({ method: "GET", url: "/api/data/info" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      databasePath: ":memory:",
      backupDirectory: null,
    });
  });

  it("continues to allow the local development origin", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "http://127.0.0.1:4173", host: "127.0.0.1:4784" },
    });
    expect(response.statusCode, response.body).toBe(200);
  });

  it("rejects requests from an unrelated origin", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "https://example.com" },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: { code: "FORBIDDEN", message: "Origin not allowed" },
    });
  });

  it("requires a one-time email code when authentication is enabled", async () => {
    let sentCode = "";
    await app.close();
    context.close();
    context = createDatabase(":memory:");
    app = createApp(context, {
      auth: {
        allowedEmail: "owner@example.com",
        sendCode: async (_email, code) => {
          sentCode = code;
        },
      },
    });

    expect(
      (await app.inject({ method: "GET", url: "/api/events" })).statusCode,
    ).toBe(401);
    const requested = await app.inject({
      method: "POST",
      url: "/api/auth/request-code",
      payload: { email: "owner@example.com" },
    });
    expect(requested.statusCode, requested.body).toBe(200);
    const verified = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: { email: "owner@example.com", code: sentCode },
    });
    expect(verified.statusCode, verified.body).toBe(200);
    const cookie = verified.headers["set-cookie"];
    expect(cookie).toBeTruthy();
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/events",
          headers: { cookie: String(cookie).split(";")[0] },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/verify",
          payload: { email: "owner@example.com", code: sentCode },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("authenticates with Bearer read/write and read-only tokens without setting cookies or sessions", async () => {
    await app.close();
    context.close();
    context = createDatabase(":memory:");
    app = createApp(context, {
      auth: {
        apiToken: "rw-secret-token",
        readOnlyApiToken: "ro-secret-token",
      },
    });

    // Unauthenticated request fails with 401
    const unauth = await app.inject({ method: "GET", url: "/api/events" });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.json()).toEqual({
      error: { code: "UNAUTHORIZED", message: "请先登录" },
    });

    // Invalid Bearer token fails with 401
    const invalid = await app.inject({
      method: "GET",
      url: "/api/events",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(invalid.statusCode).toBe(401);
    expect(invalid.json()).toEqual({
      error: { code: "UNAUTHORIZED", message: "请先登录" },
    });

    const invalidStatus = await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(invalidStatus.statusCode).toBe(200);
    expect(invalidStatus.headers["set-cookie"]).toBeUndefined();
    expect(invalidStatus.json()).toEqual({
      authRequired: true,
      authenticated: false,
      email: null,
      expiresAt: null,
    });

    // Valid read/write token (case-insensitive Bearer prefix)
    const rwStatus = await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { authorization: "bearer rw-secret-token" },
    });
    expect(rwStatus.statusCode).toBe(200);
    expect(rwStatus.headers["set-cookie"]).toBeUndefined();
    expect(rwStatus.json()).toEqual({
      authRequired: true,
      authenticated: true,
      email: null,
      expiresAt: null,
    });

    const rwCreate = await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { authorization: "BEARER rw-secret-token" },
      payload: { title: "Token 事件", description: "", labelIds: [] },
    });
    expect(rwCreate.statusCode, rwCreate.body).toBe(201);
    expect(rwCreate.headers["set-cookie"]).toBeUndefined();

    // Valid read-only token allows GET and HEAD, blocks write operations with 403
    const roGet = await app.inject({
      method: "GET",
      url: "/api/events",
      headers: { authorization: "Bearer ro-secret-token" },
    });
    expect(roGet.statusCode).toBe(200);
    expect(roGet.headers["set-cookie"]).toBeUndefined();

    const roExport = await app.inject({
      method: "GET",
      url: "/api/backups/export",
      headers: { authorization: "Bearer ro-secret-token" },
    });
    expect(roExport.statusCode).toBe(200);
    expect(roExport.headers["set-cookie"]).toBeUndefined();

    const roPost = await app.inject({
      method: "POST",
      url: "/api/events",
      headers: { authorization: "Bearer ro-secret-token" },
      payload: { title: "只读禁止", description: "", labelIds: [] },
    });
    expect(roPost.statusCode).toBe(403);
    expect(roPost.json()).toEqual({
      error: { code: "READ_ONLY_TOKEN", message: "只读 API Token 禁止写操作" },
    });

    // No session rows created by Bearer auth
    const sessionCount = context.raw
      .prepare("SELECT COUNT(*) as count FROM sessions")
      .get() as { count: number };
    expect(sessionCount.count).toBe(0);
  });

  it("blocks the 5 destructive endpoints for Bearer tokens by default while keeping backup export available", async () => {
    await app.close();
    context.close();
    context = createDatabase(":memory:");
    app = createApp(context, {
      auth: {
        apiToken: "rw-secret-token",
      },
    });

    const headers = { authorization: "Bearer rw-secret-token" };
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      headers,
      payload: { title: "待删事件", description: "", labelIds: [] },
    });
    expect(created.statusCode).toBe(201);
    const eventId = created.json().id;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/events/${eventId}/archive`,
          headers,
        })
      ).statusCode,
    ).toBe(200);

    // GET /api/backups/export must remain available
    const exported = await app.inject({
      method: "GET",
      url: "/api/backups/export",
      headers,
    });
    expect(exported.statusCode).toBe(200);

    // 1. POST /api/backups/import
    const importRes = await app.inject({
      method: "POST",
      url: "/api/backups/import",
      headers,
      payload: exported.json(),
    });
    expect(importRes.statusCode).toBe(403);
    expect(importRes.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });

    // 2. POST /api/webdav/backups/:name/restore
    const restoreRes = await app.inject({
      method: "POST",
      url: "/api/webdav/backups/snap.json/restore",
      headers,
    });
    expect(restoreRes.statusCode).toBe(403);
    expect(restoreRes.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });

    // 3. PUT /api/webdav/config
    const configRes = await app.inject({
      method: "PUT",
      url: "/api/webdav/config",
      headers,
      payload: {
        endpoint: "https://dav.example.com",
        username: "u",
        password: "p",
        remotePath: "Sagnex",
      },
    });
    expect(configRes.statusCode).toBe(403);
    expect(configRes.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });

    // 4. DELETE /api/webdav/backups/:name
    const delBackupRes = await app.inject({
      method: "DELETE",
      url: "/api/webdav/backups/snap.json?dry=0",
      headers,
    });
    expect(delBackupRes.statusCode).toBe(403);
    expect(delBackupRes.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });

    // 5. DELETE /api/events/:id
    const delEventRes = await app.inject({
      method: "DELETE",
      url: `/api/events/${eventId}?confirm=1`,
      headers,
    });
    expect(delEventRes.statusCode).toBe(403);
    expect(delEventRes.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });

    // Path normalization & routeOptions.url bypass protection
    const encodedBackupDel = await app.inject({
      method: "DELETE",
      url: "/api/webdav/backups/foo%2Fbar",
      headers,
    });
    expect(encodedBackupDel.statusCode).toBe(403);
    expect(encodedBackupDel.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });

    const trailingSlashImport = await app.inject({
      method: "POST",
      url: "/api/backups/import/",
      headers,
      payload: exported.json(),
    });
    expect(trailingSlashImport.statusCode).toBe(403);
    expect(trailingSlashImport.json()).toEqual({
      error: {
        code: "DESTRUCTIVE_BLOCKED",
        message: "当前 API Token 禁止执行高危操作",
      },
    });
  });

  it("hardens destructive route matching against trailing slashes, duplicate slashes, encoding, and via routeOptions.url", () => {
    expect(isDestructiveApiTokenRoute("POST", "/api/backups/import/")).toBe(
      true,
    );
    expect(isDestructiveApiTokenRoute("PUT", "//api//webdav//config///")).toBe(
      true,
    );
    expect(isDestructiveApiTokenRoute("POST", "/api/backups/%69mport")).toBe(
      true,
    );
    expect(isDestructiveApiTokenRoute("DELETE", "/api/%65vents/123")).toBe(
      true,
    );
    expect(
      isDestructiveApiTokenRoute("DELETE", "/api/webdav/backups/foo%2Fbar"),
    ).toBe(true);
    expect(
      isDestructiveApiTokenRoute(
        "POST",
        "/unmatched-raw-path",
        "/api/webdav/backups/:name/restore",
      ),
    ).toBe(true);
    expect(
      isDestructiveApiTokenRoute(
        "DELETE",
        "/unmatched-raw-path",
        "/api/events/:id",
      ),
    ).toBe(true);
    expect(isDestructiveApiTokenRoute("DELETE", "/api/events/%E0%A4%A")).toBe(
      true,
    );
    expect(
      isDestructiveApiTokenRoute(
        "GET",
        "/api/backups/export",
        "/api/backups/export",
      ),
    ).toBe(false);
  });

  it("allows destructive endpoints for Bearer tokens when allowDestructive is true", async () => {
    await app.close();
    context.close();
    context = createDatabase(":memory:");
    app = createApp(context, {
      auth: {
        apiToken: "rw-secret-token",
        allowDestructive: true,
      },
    });

    const headers = { authorization: "Bearer rw-secret-token" };
    const created = await app.inject({
      method: "POST",
      url: "/api/events",
      headers,
      payload: { title: "允许删除", description: "", labelIds: [] },
    });
    const eventId = created.json().id;
    await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/archive`,
      headers,
    });

    const delEventRes = await app.inject({
      method: "DELETE",
      url: `/api/events/${eventId}`,
      headers,
    });
    expect(delEventRes.statusCode, delEventRes.body).toBe(204);

    const exported = await app.inject({
      method: "GET",
      url: "/api/backups/export",
      headers,
    });
    const importRes = await app.inject({
      method: "POST",
      url: "/api/backups/import",
      headers,
      payload: exported.json(),
    });
    expect(importRes.statusCode, importRes.body).toBe(200);

    const configRes = await app.inject({
      method: "PUT",
      url: "/api/webdav/config",
      headers,
      payload: {
        endpoint: "https://dav.example.com",
        username: "u",
        password: "p",
        remotePath: "Sagnex",
      },
    });
    expect(configRes.statusCode, configRes.body).toBe(200);
  });

  it("parses API token options from environment even without SAGNEX_AUTH_EMAIL", () => {
    const parsed = authOptionsFromEnvironment({
      SAGNEX_API_TOKEN: "  token-rw  ",
      SAGNEX_API_READONLY_TOKEN: " token-ro ",
      SAGNEX_API_TOKEN_ALLOW_DESTRUCTIVE: "true",
    });
    expect(parsed).toEqual({
      apiToken: "token-rw",
      readOnlyApiToken: "token-ro",
      allowDestructive: true,
    });

    const defaultDestructive = authOptionsFromEnvironment({
      SAGNEX_API_TOKEN: "token-rw",
    });
    expect(defaultDestructive).toEqual({
      apiToken: "token-rw",
      readOnlyApiToken: undefined,
      allowDestructive: false,
    });
  });

  it("supports creating, updating, and filtering events by priority via HTTP API", async () => {
    const context = createDatabase(":memory:");
    const app = createApp(context);
    try {
      const createHigh = await app.inject({
        method: "POST",
        url: "/api/events",
        payload: {
          title: "高优事件",
          description: "",
          priority: "high",
          labelIds: [],
        },
      });
      expect(createHigh.statusCode).toBe(201);
      const highEvent = createHigh.json();
      expect(highEvent.priority).toBe("high");

      const createDefault = await app.inject({
        method: "POST",
        url: "/api/events",
        payload: { title: "默认事件", description: "", labelIds: [] },
      });
      expect(createDefault.statusCode).toBe(201);
      const defaultEvent = createDefault.json();
      expect(defaultEvent.priority).toBe("medium");

      const patchLow = await app.inject({
        method: "PATCH",
        url: `/api/events/${defaultEvent.id}`,
        payload: { priority: "low" },
      });
      expect(patchLow.statusCode).toBe(200);
      expect(patchLow.json().priority).toBe("low");

      const filterHigh = await app.inject({
        method: "GET",
        url: "/api/events?priority=high",
      });
      expect(filterHigh.statusCode).toBe(200);
      expect(
        filterHigh.json().events.map((e: { title: string }) => e.title),
      ).toEqual(["高优事件"]);

      const filterLow = await app.inject({
        method: "GET",
        url: "/api/events?priority=low",
      });
      expect(filterLow.statusCode).toBe(200);
      expect(
        filterLow.json().events.map((e: { title: string }) => e.title),
      ).toEqual(["默认事件"]);

      const invalidPriority = await app.inject({
        method: "PATCH",
        url: `/api/events/${defaultEvent.id}`,
        payload: { priority: "urgent" },
      });
      expect(invalidPriority.statusCode).toBe(400);
    } finally {
      await app.close();
      context.close();
    }
  });
});
