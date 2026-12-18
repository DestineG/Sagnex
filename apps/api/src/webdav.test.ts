import { createHash } from "node:crypto";
import { writeFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildWebDavAutoFilename } from "@sagnex/core";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createDatabase, type DatabaseContext } from "./database.js";

describe("WebDAV backup API", () => {
  let context: DatabaseContext;
  const files = new Map<string, string>();

  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input
          : input.url,
    );
    const method = init?.method ?? "GET";
    if (method === "MKCOL") return new Response("", { status: 201 });
    if (method === "PUT") {
      files.set(
        decodeURIComponent(url.pathname.split("/").at(-1)!),
        String(init?.body ?? ""),
      );
      return new Response("", { status: 201 });
    }
    if (method === "PROPFIND") {
      const entries = [...files.entries()]
        .map(
          ([name, body]) =>
            `<d:response><d:href>/dav/Sagnex/${encodeURIComponent(name)}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:getlastmodified>Thu, 06 Aug 2026 08:00:00 GMT</d:getlastmodified><d:getcontentlength>${body.length}</d:getcontentlength></d:prop></d:propstat></d:response>`,
        )
        .join("");
      return new Response(
        `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${entries}</d:multistatus>`,
        { status: 207 },
      );
    }
    const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
    if (method === "GET" && files.has(name))
      return new Response(files.get(name), { status: 200 });
    if (method === "DELETE" && files.delete(name))
      return new Response("", { status: 204 });
    return new Response("", { status: 404 });
  };

  beforeEach(() => {
    context = createDatabase(":memory:");
    files.clear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    context.close();
  });

  const config = {
    endpoint: "https://example.invalid/dav",
    username: "tester",
    remotePath: "Sagnex",
  };
  it("rejects unsafe endpoints, clears changed credentials and omits receipts", async () => {
    const app = createApp(context, { fetcher });
    const save = (endpoint: string, password?: string) =>
      app.inject({
        method: "PUT",
        url: "/api/webdav/config",
        headers: { "idempotency-key": "config" },
        payload: { ...config, endpoint, password },
      });
    expect((await save("http://example.invalid")).statusCode).toBe(400);
    expect((await save("https://user@example.invalid")).statusCode).toBe(400);
    expect(
      (await save(config.endpoint, crypto.randomUUID())).json()
        .credentialSource,
    ).toBe("memory");
    expect((await save("https://other.invalid")).json().passwordSet).toBe(
      false,
    );
    expect(
      context.raw.prepare("SELECT * FROM operation_receipts").all(),
    ).toHaveLength(0);
    await app.close();
  });
  it("blocks token restore and configuration", async () => {
    const app = createApp(context, { auth: { apiToken: "rw" } });
    for (const method of ["POST", "PUT"] as const) {
      const result = await app.inject({
        method,
        url:
          method === "POST"
            ? "/api/webdav/auto-backups/file/restore"
            : "/api/webdav/config",
        headers: { authorization: "Bearer rw" },
      });
      expect(result.statusCode).toBe(403);
    }
    await app.close();
  });
  it("never follows redirects or exposes provider error pages", async () => {
    const app = createApp(context, {
      fetcher: async () =>
        new Response("<html>private-content</html>", { status: 302 }),
    });
    await app.inject({
      method: "PUT",
      url: "/api/webdav/config",
      payload: { ...config, password: crypto.randomUUID() },
    });
    const result = await app.inject({
      method: "POST",
      url: "/api/webdav/test",
    });
    expect(result.statusCode).toBe(502);
    expect(result.body).not.toContain("private-content");
    await app.close();
  });
  it("binds deployment credentials to the original account", async () => {
    vi.stubEnv("SAGNEX_WEBDAV_PASSWORD", crypto.randomUUID());
    const app = createApp(context, { fetcher });
    const save = (username: string) =>
      app.inject({
        method: "PUT",
        url: "/api/webdav/config",
        payload: { ...config, username },
      });
    expect((await save("one")).json().credentialSource).toBe("env");
    expect((await save("two")).statusCode).toBe(409);
    await app.close();
  });
  it("migrates legacy bindings without granting a redirect and permits one rebind after rotation", async () => {
    context.raw.exec(
      "CREATE TABLE webdav_binding (id INTEGER PRIMARY KEY,target TEXT NOT NULL)",
    );
    context.raw
      .prepare("INSERT INTO webdav_binding VALUES(1,?)")
      .run(JSON.stringify([config.endpoint, config.username]));
    const first = crypto.randomUUID();
    vi.stubEnv("SAGNEX_WEBDAV_PASSWORD", first);
    let app = createApp(context, { fetcher });
    const save = (username: string) =>
      app.inject({
        method: "PUT",
        url: "/api/webdav/config",
        payload: { ...config, username },
      });
    expect((await save(config.username)).json().credentialSource).toBe("env");
    expect(
      context.raw.prepare("SELECT secret_hash FROM webdav_binding").get(),
    ).toEqual({
      secret_hash: createHash("sha256").update(first).digest("hex"),
    });
    expect((await save("next")).statusCode).toBe(409);
    await app.close();
    app = createApp(context, { fetcher });
    expect((await save("next")).statusCode).toBe(409);
    await app.close();
    vi.stubEnv("SAGNEX_WEBDAV_PASSWORD", crypto.randomUUID());
    app = createApp(context, { fetcher });
    expect((await save("next")).json()).toMatchObject({
      username: "next",
      credentialSource: "env",
      passwordSet: true,
    });
    expect((await save("third")).statusCode).toBe(409);
    await app.close();
    app = createApp(context, { fetcher });
    expect((await save("third")).statusCode).toBe(409);
    await app.close();
  });
  it("preserves secret spaces and freezes endpoint and credentials across directory creation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sag-secret-"));
    const secret = crypto.randomUUID() + "  ";
    const file = join(dir, "secret");
    writeFileSync(file, secret + "\r\n");
    vi.stubEnv("SAGNEX_WEBDAV_PASSWORD_FILE", file);
    vi.stubEnv("SAGNEX_WEBDAV_PASSWORD", crypto.randomUUID());
    const requests: string[] = [];
    const app = createApp(context, {
      fetcher: async (input, init) => {
        requests.push(String(input));
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Basic " +
            Buffer.from(config.username + ":" + secret).toString("base64"),
        );
        if (requests.length === 1)
          context.raw.exec(
            "UPDATE webdav_settings SET endpoint='https://other.invalid',username='changed'",
          );
        return new Response(null, { status: 201 });
      },
    });
    try {
      const saved = await app.inject({
        method: "PUT",
        url: "/api/webdav/config",
        payload: { ...config, remotePath: "one/two" },
      });
      expect(saved.json().credentialSource).toBe("secret");
      const result = await app.inject({
        method: "POST",
        url: "/api/webdav/backups/latest",
      });
      expect(result.statusCode, result.body).toBe(200);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/webdav/backups/latest",
          })
        ).statusCode,
      ).toBe(409);
      expect(requests).toEqual(
        ["/one", "/one/two", "/one/two/latest.sagnex.json"].map(
          (path) => config.endpoint + path,
        ),
      );
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("locks configuration during manual deletion", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const remote = vi.fn(async () => {
      await wait;
      return new Response(null, { status: 204 });
    });
    const app = createApp(context, { fetcher: remote });
    const save = () =>
      app.inject({
        method: "PUT",
        url: "/api/webdav/config",
        payload: { ...config, password: crypto.randomUUID() },
      });
    await save();
    const deleting = app
      .inject({
        method: "DELETE",
        url: "/api/webdav/backups/manual.sagnex.json",
      })
      .then((result) => result.statusCode);
    try {
      await vi.waitFor(() => expect(remote).toHaveBeenCalledOnce());
      expect((await save()).statusCode).toBe(409);
    } finally {
      release();
      await deleting;
      await app.close();
    }
    expect(await deleting).toBe(204);
  });
  it.each([
    "ok",
    "checksum",
    "412",
    "truncated",
    "jianguoyun",
    "missing-etag",
    "missing-self",
    "default",
  ])(
    "verifies isolated rolling backups and conditional pruning %s",
    async (mode) => {
      vi.stubEnv(
        "SAGNEX_WEBDAV_AUTO_PRUNE",
        mode === "default" ? undefined : "true",
      );
      const directory = mkdtempSync(join(tmpdir(), "sag-cloud-"));
      const old = buildWebDavAutoFilename(
        "2001-01-01T00:00:00.000Z",
        crypto.randomUUID(),
        "a".repeat(64),
      );
      const provider = mode === "jianguoyun" || mode === "missing-etag";
      const remotePath = provider ? "测试备份" : config.remotePath;
      const href = (path: string) =>
        path.replace(/%[A-F0-9]{2}/g, (part) => part.toLowerCase());
      let auto = "",
        deletes = 0;
      files.set("/dav/Sagnex/manual.sagnex.json", "manual");
      const remote: typeof fetch = async (input, init) => {
        expect(init?.redirect).toBe("manual");
        const path = new URL(String(input)).pathname;
        const headers = new Headers(init?.headers);
        switch (init?.method) {
          case "MKCOL":
            return new Response(null, {
              status: provider ? 204 : mode === "ok" ? 200 : 405,
            });
          case "PUT":
            if (path.includes("/auto/")) {
              expect(headers.get("If-None-Match")).toBe("*");
              auto = path.slice(0, path.lastIndexOf("/"));
              if (mode !== "jianguoyun") files.set(auto + "/" + old, "expired");
            }
            files.set(path, String(init.body));
            return new Response(null, { status: 201 });
          case "GET":
            return new Response(mode === "checksum" ? "bad" : files.get(path));
          case "PROPFIND": {
            if (headers.get("Depth") === "0")
              return new Response(
                "<multistatus><response><href>" +
                  href(path) +
                  "/</href><propstat><status>HTTP/1.1 200 OK</status><prop><resourcetype><collection/></resourcetype></prop></propstat></response></multistatus>",
                { status: 207 },
              );
            expect(path).toBe(auto);
            const self =
              mode === "missing-self"
                ? ""
                : "<response><href>" +
                  href(path) +
                  "/</href><propstat><status>HTTP/1.1 200 OK</status><prop><resourcetype><collection/></resourcetype></prop></propstat></response>";
            const rows = [...files]
              .filter(
                ([key]) =>
                  key.startsWith(auto + "/") &&
                  (mode !== "truncated" || key.endsWith(old)),
              )
              .map(([key, value]) =>
                provider
                  ? '<d:response xmlns:d="DAV:"><d:href>' +
                    href(key) +
                    '</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype xmlns:d="DAV:" xml:lang="zh"/></d:prop></d:propstat><d:propstat><d:status>HTTP/1.1 404 Not Found</d:status><d:prop xmlns:d="DAV:" xml:lang="zh"><d:getetag/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propstat></d:response>'
                  : "<response><href>" +
                    key +
                    '</href><propstat><status>HTTP/1.1 200 OK</status><prop><resourcetype/><getetag>"tag"</getetag><getcontentlength>' +
                    value.length +
                    "</getcontentlength></prop></propstat></response>",
              );
            return new Response(
              "<multistatus>" + self + rows.join("") + "</multistatus>",
              { status: 207 },
            );
          }
          case "DELETE":
            expect(path).toBe(auto + "/" + old);
            expect(headers.get("If-Match")).toBe('"tag"');
            deletes++;
            if (mode === "412") return new Response(null, { status: 412 });
            files.delete(path);
            return new Response(null, { status: 204 });
          default:
            throw Error("unexpected request");
        }
      };
      const app = createApp(context, {
        backupDirectory: directory,
        fetcher: remote,
      });
      try {
        await app.inject({
          method: "PUT",
          url: "/api/webdav/config",
          payload: { ...config, remotePath, password: crypto.randomUUID() },
        });
        const result = (
          await app.inject({ method: "POST", url: "/api/backups/auto-run" })
        ).json().webdav;
        expect(auto).toBe(
          "/dav/" +
            encodeURIComponent(remotePath) +
            "/auto/" +
            result.instanceId,
        );
        expect(files.get("/dav/Sagnex/manual.sagnex.json")).toBe("manual");
        expect(deletes).toBe(["ok", "412"].includes(mode) ? 1 : 0);
        if (mode === "checksum") {
          expect(result.state).toBe("failed");
          expect(files.size).toBe(3);
          return;
        }
        if (mode === "default") {
          expect(result.pruneStatus).toBe("disabled");
          expect(files.has(auto + "/" + old)).toBe(true);
          return;
        }
        if (mode === "missing-self") expect(result.error).toContain("自身条目");
        if (mode !== "ok" && mode !== "jianguoyun") {
          if (mode === "missing-etag")
            expect(result.error).toContain("强 ETag");
          expect(result.pruneStatus).toBe("failed");
          return;
        }
        expect(result.state).toBe("succeeded");
        const base = "/api/webdav/auto-backups";
        const entries = (await app.inject({ method: "GET", url: base })).json();
        expect(entries).toHaveLength(1);
        if (provider)
          expect(entries[0]).toMatchObject({ etag: null, size: null });
        expect(files.get(auto + "/" + entries[0].name)).toBe(
          files.get(
            "/dav/" + encodeURIComponent(remotePath) + "/latest.sagnex.json",
          ),
        );
        const url = base + "/" + entries[0].name;
        expect(
          (await app.inject({ method: "GET", url })).json().schemaVersion,
        ).toBe(4);
        expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(
          404,
        );
        const restore = () =>
          app.inject({
            method: "POST",
            url: url + "/restore",
            headers: { "idempotency-key": "restore-once" },
          });
        const restored = await restore();
        expect(existsSync(restored.json().backupPath)).toBe(true);
        const event = await app.inject({
          method: "POST",
          url: "/api/events",
          payload: { title: "after restore" },
        });
        expect(event.statusCode).toBe(201);
        files.delete(auto + "/" + entries[0].name);
        expect((await restore()).json()).toEqual(restored.json());
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/events/" + event.json().id,
            })
          ).statusCode,
        ).toBe(200);
      } finally {
        await app.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
  it("pushes latest, lists named backups, and restores through the store", async () => {
    const app = createApp(context, { fetcher });
    await app.inject({
      method: "PUT",
      url: "/api/webdav/config",
      payload: {
        endpoint: "https://dav.example.test/dav/",
        username: "user",
        password: "secret",
        remotePath: "Sagnex",
      },
    });
    await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "保留", description: "", labelIds: [] },
    });
    expect(
      (await app.inject({ method: "POST", url: "/api/webdav/backups/latest" }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/webdav/backups/named",
          payload: { name: "阶段一" },
        })
      ).statusCode,
    ).toBe(200);
    const listed = await app.inject({
      method: "GET",
      url: "/api/webdav/backups",
    });
    expect(listed.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "latest.sagnex.json", isLatest: true }),
      ]),
    );
    await app.inject({
      method: "POST",
      url: "/api/events",
      payload: { title: "多余", description: "", labelIds: [] },
    });
    const restored = await app.inject({
      method: "POST",
      url: "/api/webdav/backups/latest.sagnex.json/restore",
    });
    expect(restored.statusCode, restored.body).toBe(200);
    const events = await app.inject({ method: "GET", url: "/api/events" });
    expect(events.json().events).toHaveLength(1);
    await app.close();
  });
});
