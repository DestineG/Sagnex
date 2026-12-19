import * as C from "@sagnex/contracts";
import { DomainError } from "@sagnex/core";
import { Queries } from "./queries.js";
import { BackupScheduler } from "./backupScheduler.js";
import { join } from "node:path";
import cors from "@fastify/cors";
import Fastify from "fastify";
import { ZodError, z } from "zod";
import type { DatabaseContext } from "./database.js";
import {
  AuthService,
  clearSessionCookie,
  isDestructiveApiTokenRoute,
  readBearerToken,
  readCookie,
  sessionCookie,
  type AuthOptions,
} from "./auth.js";
import { SagnexStore, StoreError } from "./store.js";
import { WebDavService } from "./webdav.js";

const idParamsSchema = z.object({ id: z.string().uuid() });

const backupNameParamsSchema = z.object({ name: z.string().min(1).max(180) });
const webDavConfigSchema = z.object({
  endpoint: z.string().trim().min(1).max(2048),
  username: z.string().trim().min(1).max(320),
  password: z.string().max(1024).optional(),
  remotePath: z.string().trim().min(1).max(320).default("Sagnex"),
});

export function createApp(
  context: DatabaseContext,
  options: {
    fetcher?: typeof fetch;
    backupDirectory?: string;
    auth?: AuthOptions;
  } = {},
) {
  const app = Fastify({
    routerOptions: { maxParamLength: 180 },
    logger: false,
    bodyLimit: 25 * 1024 * 1024,
  });
  const store = new SagnexStore(context, {
    backupDirectory: options.backupDirectory,
  });
  const webdav = new WebDavService(context, store, options.fetcher);
  const auth = new AuthService(context, options.auth);

  const queries = new Queries(store);
  const scheduler = new BackupScheduler(
    context,
    store.getBackupDirectory()
      ? join(store.getBackupDirectory()!, "auto")
      : null,
    webdav,
  );
  app.addHook("onClose", () => scheduler.close());
  app.register(cors, {
    origin: (origin, callback) => {
      if (!origin || /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin))
        callback(null, true);
      else
        callback(
          Object.assign(new Error("Origin not allowed"), { statusCode: 403 }),
          false,
        );
    },
  });

  app.setErrorHandler((error, _request, reply) => {
    const e = error as Error & {
      statusCode?: number;
      code?: string;
      details?: unknown;
    };
    const status =
      e instanceof ZodError
        ? 400
        : e.code?.startsWith("SQLITE_CONSTRAINT")
          ? 409
          : (e.statusCode ?? 500);
    const code =
      e instanceof DomainError || e instanceof StoreError
        ? e.code
        : e instanceof ZodError
          ? "VALIDATION_ERROR"
          : status === 409
            ? "CONFLICT"
            : status === 401
              ? "UNAUTHORIZED"
              : status === 403
                ? "FORBIDDEN"
                : status === 500
                  ? "INTERNAL_ERROR"
                  : "VALIDATION_ERROR";
    return reply.status(status).send({
      error: {
        code,
        message: e.message,
        details:
          e instanceof ZodError
            ? { issues: e.issues }
            : Array.isArray(e.details)
              ? { issues: e.details }
              : e.details,
      },
    });
  });

  const isSecureRequest = (request: {
    headers: Record<string, string | string[] | undefined>;
  }) => {
    const forwarded = request.headers["x-forwarded-proto"];
    return (
      forwarded === "https" ||
      (Array.isArray(forwarded) ? forwarded[0] === "https" : false)
    );
  };

  app.addHook("preHandler", async (request, reply) => {
    const pathname = request.url.split("?")[0] ?? "";
    if (
      !auth.enabled ||
      pathname === "/api/health" ||
      pathname.startsWith("/api/auth/")
    )
      return;
    const bearer = readBearerToken(request.headers.authorization);
    if (bearer.present) {
      const verified = auth.verifyBearerToken(bearer.token);
      if (!verified.valid)
        return reply
          .status(401)
          .send({ error: { code: "UNAUTHORIZED", message: "请先登录" } });
      if (
        verified.mode === "readonly" &&
        request.method !== "GET" &&
        request.method !== "HEAD"
      ) {
        return reply.status(403).send({
          error: {
            code: "READ_ONLY_TOKEN",
            message: "只读 API Token 禁止写操作",
          },
        });
      }
      if (
        !verified.allowDestructive &&
        isDestructiveApiTokenRoute(
          request.method,
          pathname,
          request.routeOptions?.url,
        )
      ) {
        return reply.status(403).send({
          error: {
            code: "DESTRUCTIVE_BLOCKED",
            message: "当前 API Token 禁止执行高危操作",
          },
        });
      }
      return;
    }
    const session = auth.getSession(
      readCookie(request.headers.cookie, "sagnex_session"),
    );
    if (!session)
      return reply
        .status(401)
        .send({ error: { code: "UNAUTHORIZED", message: "请先登录" } });
    reply.header(
      "Set-Cookie",
      sessionCookie(
        session.id,
        isSecureRequest(request),
        Math.max(
          0,
          Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000),
        ),
      ),
    );
  });

  app.get("/api/health", async () => ({
    status: "ok",
    service: "sagnex",
    version: 13,
  }));

  app.get("/api/auth/status", async (request, reply) => {
    if (!auth.enabled)
      return {
        authRequired: false,
        authenticated: true,
        email: null,
        expiresAt: null,
      };
    const bearer = readBearerToken(request.headers.authorization);
    if (bearer.present) {
      const verified = auth.verifyBearerToken(bearer.token);
      return {
        authRequired: true,
        authenticated: verified.valid,
        email: null,
        expiresAt: null,
      };
    }
    const session = auth.getSession(
      readCookie(request.headers.cookie, "sagnex_session"),
    );
    if (!session)
      return {
        authRequired: true,
        authenticated: false,
        email: null,
        expiresAt: null,
      };
    reply.header(
      "Set-Cookie",
      sessionCookie(
        session.id,
        isSecureRequest(request),
        Math.max(
          0,
          Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000),
        ),
      ),
    );
    return {
      authRequired: true,
      authenticated: true,
      email: session.email,
      expiresAt: session.expiresAt,
    };
  });
  app.post("/api/auth/request-code", async (request) => {
    const input = z
      .object({ email: z.string().trim().email() })
      .parse(request.body);
    return { ok: true, ...(await auth.requestCode(input.email, request.ip)) };
  });
  app.post("/api/auth/verify", async (request, reply) => {
    const input = z
      .object({
        email: z.string().trim().email(),
        code: z.string().regex(/^\d{6}$/),
      })
      .parse(request.body);
    const session = auth.verifyCode(input.email, input.code);
    reply.header(
      "Set-Cookie",
      sessionCookie(
        session.id,
        isSecureRequest(request),
        Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000),
      ),
    );
    return {
      authRequired: true,
      authenticated: true,
      email: session.email,
      expiresAt: session.expiresAt,
    };
  });
  app.post("/api/auth/logout", async (request, reply) => {
    auth.logout(readCookie(request.headers.cookie, "sagnex_session"));
    reply.header("Set-Cookie", clearSessionCookie(isSecureRequest(request)));
    return { ok: true };
  });

  const id = (request: { params: unknown }) =>
    idParamsSchema.parse(request.params).id;
  // Do network preparation before entering SQLite's synchronous write transaction.
  // Restore's local replacement and its receipt still commit together.
  const pending = new Map<string, Promise<unknown>>();
  const preparedMutation = (
    method: "POST" | "DELETE",
    url: string,
    status: number,
    prepare: (request: any) => Promise<() => unknown>,
  ) => {
    app.route({
      method,
      url,
      handler: async (request, reply) => {
        const key = request.headers["idempotency-key"];
        if (Array.isArray(key))
          throw new StoreError(400, "Invalid idempotency key");
        const descriptor = { method, url: request.url, body: request.body };
        if (key && pending.has(key)) await pending.get(key);
        const replay = store.replay<{ status: number; body: unknown }>(
          key,
          descriptor,
        );
        if (replay.found)
          return reply
            .status(replay.value.status)
            .send(replay.value.status === 204 ? undefined : replay.value.body);
        const perform = async () => {
          const commit = await prepare(request);
          return store.write(key, descriptor, () => ({
            status,
            body: commit() ?? null,
          }));
        };
        const work = perform();
        if (key) pending.set(key, work);
        try {
          const result = await work;
          return reply
            .status(result.status)
            .send(status === 204 ? undefined : result.body);
        } finally {
          if (key) pending.delete(key);
        }
      },
    });
  };
  const mutation = (
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    status: number,
    action: (request: any) => unknown,
  ) => {
    app.route({
      method,
      url,
      handler: async (request, reply) => {
        const key = request.headers["idempotency-key"];
        if (Array.isArray(key))
          throw new StoreError(400, "Invalid idempotency key");
        let body = request.body;
        if (key && url === "/api/events/:id/layout/actions") {
          // CLI/MCP refresh the graph on retry. The revision guards execution,
          // while epoch, intent, positions and force identify the command.
          const parsed = C.layoutActionInputSchema.parse(body);
          if (parsed.intent !== "restore") {
            const { expectedLayoutRevision, ...command } = parsed;
            void expectedLayoutRevision;
            body = command;
          }
        }
        const result = store.write(
          key,
          { method, url: request.url, body },
          () => ({
            status:
              url === "/api/events/plan" &&
              (request.body as { dryRun?: boolean })?.dryRun
                ? 200
                : status,
            body: action(request) ?? null,
          }),
        );
        return reply
          .status(result.status)
          .send(result.status === 204 ? undefined : result.body);
      },
    });
  };
  app.get("/api/events", async (r) =>
    store.listEvents(C.listEventsQuerySchema.parse(r.query)),
  );
  app.get("/api/events/:id", async (r) => store.getEvent(id(r)));
  app.get("/api/events/:id/export", async (r) => store.exportEvent(id(r)));
  mutation("POST", "/api/events", 201, (r) => store.createEvent(r.body));
  mutation("POST", "/api/events/plan", 201, (r) =>
    store.planEvent(r.body, r.headers["idempotency-key"] ?? null),
  );
  mutation("PATCH", "/api/events/:id", 200, (r) =>
    store.updateEvent(id(r), r.body),
  );
  mutation("POST", "/api/events/:id/archive", 200, (r) =>
    store.setArchived(id(r), true, r.body ?? {}),
  );
  mutation("POST", "/api/events/:id/restore", 200, (r) =>
    store.setArchived(id(r), false, r.body ?? {}),
  );
  mutation("POST", "/api/events/:id/copy", 201, (r) =>
    store.copyEvent(id(r), r.body),
  );
  mutation("DELETE", "/api/events/:id", 204, (r) => {
    store.deleteArchivedEvent(id(r));
  });
  mutation("POST", "/api/events/:id/layout/actions", 200, (r) =>
    store.layoutAction(id(r), r.body),
  );
  mutation("PATCH", "/api/events/:id/layout", 204, (r) =>
    store.updateLayout(id(r), r.body),
  );
  mutation("POST", "/api/events/:id/tasks", 201, (r) =>
    store.createTask(id(r), r.body),
  );
  mutation("POST", "/api/tasks/:id/successors", 201, (r) =>
    store.createSuccessorTask(id(r), r.body),
  );
  app.get("/api/tasks/:id", async (r) => store.getTask(id(r)));
  app.get("/api/tasks/:id/history", async (r) => store.getTaskHistory(id(r)));
  mutation("PATCH", "/api/tasks/:id", 200, (r) =>
    store.updateTask(id(r), r.body),
  );
  mutation("POST", "/api/tasks/:id/archive", 200, (r) =>
    store.archiveTask(id(r), r.body ?? {}),
  );
  mutation("POST", "/api/tasks/:id/transition", 200, (r) =>
    store.transitionTask(id(r), r.body),
  );
  mutation("DELETE", "/api/tasks/:id", 204, (r) =>
    store.delete("tasks", id(r)),
  );
  app.post("/api/tasks/move/preview", async (r) =>
    store.movePreview(C.moveTasksPreviewInputSchema.parse(r.body)),
  );
  mutation("POST", "/api/tasks/move/apply", 200, (r) =>
    store.moveApply(r.body, r.headers["idempotency-key"] ?? null),
  );
  mutation("POST", "/api/events/:id/dependencies", 201, (r) =>
    store.createDependency(id(r), r.body),
  );
  mutation("POST", "/api/dependencies/:id/retire", 200, (r) =>
    store.retireDependency(id(r), r.body),
  );
  mutation("DELETE", "/api/dependencies/:id", 200, (r) =>
    store.retireDependency(id(r), { retirementReason: "Removed", ...r.body }),
  );
  mutation("POST", "/api/comments", 201, (r) => store.createComment(r.body));
  mutation("POST", "/api/comments/batch", 201, (r) => ({
    comments: C.batchCreateCommentsInputSchema
      .parse(r.body)
      .comments.map((c) => store.createComment(c)),
    operationKey: r.headers["idempotency-key"] ?? null,
  }));
  app.get("/api/events/:id/comments", async (r) =>
    store.commentsFor("event", id(r)),
  );
  app.get("/api/tasks/:id/comments", async (r) =>
    store.commentsFor("task", id(r)),
  );
  mutation("POST", "/api/tasks/:id/comments", 201, (r) =>
    store.createComment({ ...r.body, taskId: id(r) }),
  );
  mutation("DELETE", "/api/comments/:id", 204, (r) =>
    store.delete("comments", id(r)),
  );
  mutation("DELETE", "/api/task-comments/:id", 204, (r) =>
    store.delete("comments", id(r)),
  );
  app.get("/api/focus", async () => store.focusWorkspace());
  mutation("PUT", "/api/focus", 200, (r) => store.setFocus(r.body));
  mutation("POST", "/api/focus/remove", 200, (r) => store.removeFocus(r.body));
  mutation("POST", "/api/relations", 200, (r) => store.setRelation(r.body));
  mutation("DELETE", "/api/relations/:id", 204, (r) =>
    store.delete("event_relations", id(r)),
  );
  app.get("/api/brief", async (r) =>
    queries.brief(C.briefQuerySchema.parse(r.query)),
  );
  app.get("/api/review", async (r) =>
    queries.temporal(C.reviewQuerySchema.parse(r.query)),
  );
  app.get("/api/timeline", async (r) =>
    queries.temporal(C.timelineQuerySchema.parse(r.query), true),
  );
  app.get("/api/search", async (r) =>
    queries.search(C.searchQuerySchema.parse(r.query)),
  );
  app.get("/api/labels", async () => store.listLabels());
  mutation("POST", "/api/labels", 201, (r) => store.createLabel(r.body));
  mutation("PATCH", "/api/labels/:id", 200, (r) =>
    store.updateLabel(id(r), r.body),
  );
  mutation("DELETE", "/api/labels/:id", 204, (r) => store.deleteLabel(id(r)));
  app.get("/api/backups/export", async () => store.exportBackup());
  mutation("POST", "/api/backups/import", 200, (r) =>
    store.importBackup(r.body),
  );
  app.get("/api/backups/auto-status", async () => scheduler.status());
  preparedMutation("POST", "/api/backups/auto-run", 200, async () => {
    const result = await scheduler.run();
    return () => result;
  });
  app.get("/api/data/info", async () => ({
    databasePath: context.path,
    backupDirectory: store.getBackupDirectory(),
    eventCount: store.all("events").length,
    taskCount: store.all("tasks").length,
    labelCount: store.all("labels").length,
    autoBackup: scheduler.status(),
  }));

  app.get("/api/webdav/config", async () => webdav.getConfig());
  app.put("/api/webdav/config", async (request) =>
    webdav.saveConfig(webDavConfigSchema.parse(request.body)),
  );
  preparedMutation("POST", "/api/webdav/test", 200, async () => {
    await webdav.exclusive(() => webdav.test());
    return () => ({ ok: true });
  });
  preparedMutation("POST", "/api/webdav/backups/latest", 200, async () => {
    const result = await webdav.exclusive(() => webdav.pushLatest());
    return () => result;
  });
  preparedMutation(
    "POST",
    "/api/webdav/backups/named",
    200,
    async (request) => {
      const input = z
        .object({ name: z.string().trim().min(1).max(80) })
        .parse(request.body);
      const result = await webdav.exclusive(() =>
        webdav.createNamed(input.name),
      );
      return () => result;
    },
  );
  app.get("/api/webdav/auto-backups", async () => webdav.listAuto());
  app.get("/api/webdav/auto-backups/:name", async (request) =>
    webdav.downloadAuto(backupNameParamsSchema.parse(request.params).name),
  );
  preparedMutation(
    "POST",
    "/api/webdav/auto-backups/:name/restore",
    200,
    async (request) => {
      const backup = await webdav.exclusive(() =>
        webdav.downloadAuto(backupNameParamsSchema.parse(request.params).name),
      );
      return () => store.importBackup(backup);
    },
  );
  app.get("/api/webdav/backups", async () => webdav.list());
  app.get("/api/webdav/backups/:name", async (request) =>
    webdav.download(backupNameParamsSchema.parse(request.params).name),
  );
  preparedMutation(
    "POST",
    "/api/webdav/backups/:name/restore",
    200,
    async (request) => {
      const backup = await webdav.exclusive(() =>
        webdav.download(backupNameParamsSchema.parse(request.params).name),
      );
      return () => store.importBackup(backup);
    },
  );
  preparedMutation(
    "DELETE",
    "/api/webdav/backups/:name",
    204,
    async (request) => {
      await webdav.exclusive(() =>
        webdav.delete(backupNameParamsSchema.parse(request.params).name),
      );
      return () => null;
    },
  );

  return app;
}
