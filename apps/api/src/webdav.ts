import { XMLValidator } from "fast-xml-parser";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildWebDavAutoFilename,
  parseWebDavAutoFilename,
  planGfsRetention,
  summarizeGfsTiers,
  validateBackupV4Integrity,
} from "@sagnex/core";
import type {
  AutoBackupStatus,
  WebDavAutoBackupEntry,
} from "@sagnex/contracts";
type Cloud = NonNullable<AutoBackupStatus["webdav"]>;
const digest = (body: string | Buffer) =>
  createHash("sha256").update(body).digest("hex");
const identity = (c: Pick<WebDavConfigInput, "endpoint" | "username">) =>
  JSON.stringify([c.endpoint, c.username]);
import { XMLParser } from "fast-xml-parser";
import { Buffer } from "node:buffer";
import type { DatabaseContext } from "./database.js";
import type { SagnexStore } from "./store.js";

export interface WebDavConfigInput {
  endpoint: string;
  username: string;
  password?: string;
  remotePath: string;
}

export interface WebDavConfigView {
  endpoint: string;
  username: string;
  remotePath: string;
  passwordSet: boolean;
  credentialSource: Cloud["credentialSource"];
}

export interface WebDavBackupEntry {
  name: string;
  modifiedAt: string | null;
  size: number | null;
  isLatest: boolean;
}

export class WebDavError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 502,
  ) {
    super(message);
  }
}

type FetchLike = typeof fetch;

function normalizeConfig(
  input: WebDavConfigInput,
): Omit<WebDavConfigInput, "password"> {
  let endpoint: URL;
  try {
    endpoint = new URL(input.endpoint.trim());
  } catch {
    throw new WebDavError("WebDAV 地址无效", 400);
  }
  if (!["http:", "https:"].includes(endpoint.protocol))
    throw new WebDavError("WebDAV 地址必须使用 HTTP 或 HTTPS", 400);
  if (
    /%2f|%5c|%25/i.test(endpoint.pathname) ||
    endpoint.username ||
    endpoint.password ||
    (endpoint.protocol === "http:" &&
      !["localhost", "127.0.0.1"].includes(endpoint.hostname) &&
      process.env.SAGNEX_WEBDAV_ALLOW_HTTP !== "true")
  )
    throw new WebDavError("请使用 HTTPS 且不要在地址中包含账号密码", 400);
  endpoint.search = "";
  endpoint.hash = "";
  const remotePath =
    input.remotePath.trim().replace(/^\/+|\/+$/g, "") || "Sagnex";
  if (
    /auto\/[a-f0-9-]{36}(?:\/|$)/i.test(
      decodeURIComponent(endpoint.pathname) + "/" + remotePath,
    ) ||
    remotePath.includes("\\") ||
    remotePath.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new WebDavError("远端目录无效", 400);
  if (!input.username.trim())
    throw new WebDavError("请输入 WebDAV 用户名", 400);
  return {
    endpoint: endpoint.toString().replace(/\/$/, ""),
    username: input.username.trim(),
    remotePath,
  };
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function elementKeys(node: object) {
  return Object.keys(node).filter((key) => !key.startsWith("@_"));
}

export class WebDavService {
  private password = "";
  private credentialTarget?: string;
  private source: Cloud["credentialSource"] = "none";
  readonly instanceId: string;
  private deployment = "";
  private binding?: string;
  private rotated = false;
  private deploymentSource: Cloud["credentialSource"] = "none";
  private readonly parser = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: false,
  });

  constructor(
    private readonly context: DatabaseContext,
    private readonly store: SagnexStore,
    private readonly fetcher: FetchLike = fetch,
  ) {
    const root = store.getBackupDirectory();
    if (root) {
      const dir = join(root, "auto");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "instance.id");
      if (!existsSync(file)) writeFileSync(file, randomUUID(), { flag: "wx" });
      this.instanceId = readFileSync(file, "utf8").trim();
      if (
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(this.instanceId)
      )
        throw new Error("Invalid backup instance id");
    } else this.instanceId = randomUUID();
    const secret = process.env.SAGNEX_WEBDAV_PASSWORD_FILE;
    const value = secret
      ? readFileSync(secret, "utf8").replace(/\r?\n$/, "")
      : "";
    this.deployment = value || process.env.SAGNEX_WEBDAV_PASSWORD || "";
    if (this.deployment) {
      this.deploymentSource = value ? "secret" : "env";
      context.raw.exec(
        "CREATE TABLE IF NOT EXISTS webdav_binding (id INTEGER PRIMARY KEY, target TEXT NOT NULL, secret_hash TEXT)",
      );
      if (
        !context.raw
          .prepare(
            "SELECT 1 FROM pragma_table_info('webdav_binding') WHERE name='secret_hash'",
          )
          .get()
      )
        context.raw.exec(
          "ALTER TABLE webdav_binding ADD COLUMN secret_hash TEXT",
        );
      const row = context.raw
        .prepare("SELECT target,secret_hash FROM webdav_binding WHERE id=1")
        .get() as { target: string; secret_hash: string | null } | undefined;
      this.binding = row?.target;
      const config = this.getConfig();
      // A legacy row has no evidence of rotation. Preserve its authorized target.
      if (row && row.secret_hash === null) this.bind(row.target);
      if (row?.secret_hash && row.secret_hash !== digest(this.deployment)) {
        const target = config ? identity(config) : row.target;
        // If startup already changed the target, the rotation has been consumed.
        this.rotated = target === row.target;
        this.bind(target);
      }
      if (config) {
        if (!this.binding) this.bind(identity(config));
        this.activate(config);
      }
    }
  }
  private bind(target: string) {
    this.context.raw
      .prepare(
        "INSERT INTO webdav_binding(id,target,secret_hash) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET target=excluded.target,secret_hash=excluded.secret_hash",
      )
      .run(target, digest(this.deployment));
    this.binding = target;
  }
  private activate(config: WebDavConfigInput) {
    if (this.binding === identity(config)) {
      this.password = this.deployment;
      this.source = this.deploymentSource;
    } else if (config.password) {
      this.password = config.password;
      this.source = "memory";
    } else return;
    this.credentialTarget = identity(config);
  }

  getConfig(): WebDavConfigView | null {
    const row = this.context.raw
      .prepare(
        "SELECT endpoint, username, remote_path AS remotePath FROM webdav_settings WHERE id = ?",
      )
      .get("default") as
      Omit<WebDavConfigView, "passwordSet" | "credentialSource"> | undefined;
    const bound = !!row && identity(row) === this.credentialTarget;
    return row
      ? {
          ...row,
          credentialSource: bound ? this.source : "none",
          passwordSet: bound && Boolean(this.password),
        }
      : null;
  }

  saveConfig(input: WebDavConfigInput): WebDavConfigView {
    const normalized = normalizeConfig(input);
    if (this.active) throw new WebDavError("备份进行中，请稍后修改配置", 409);
    const previous = this.getConfig();
    const changed = previous && identity(previous) !== identity(normalized);
    const target = identity(normalized);
    if (
      this.deployment &&
      this.binding &&
      this.binding !== target &&
      !this.rotated &&
      (changed || !previous)
    )
      throw new WebDavError(
        "请先在部署端更换凭据并重启，再修改 WebDAV 地址或账号",
        409,
      );
    this.context.raw.transaction(() => {
      this.context.raw
        .prepare(
          `
      INSERT INTO webdav_settings (id, endpoint, username, remote_path, updated_at)
      VALUES ('default', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET endpoint=excluded.endpoint, username=excluded.username,
        remote_path=excluded.remote_path, updated_at=excluded.updated_at
    `,
        )
        .run(
          normalized.endpoint,
          normalized.username,
          normalized.remotePath,
          new Date().toISOString(),
        );
      if (this.deployment && (!this.binding || this.rotated)) this.bind(target);
    })();
    this.rotated = false;
    if (changed || this.credentialTarget !== target) {
      this.credentialTarget = undefined;
      this.password = "";
      this.source = "none";
    }
    this.activate({ ...normalized, password: input.password });
    return this.getConfig()!;
  }

  private active?: Readonly<{
    config: Readonly<WebDavConfigView>;
    password: string;
  }>;
  async exclusive<T>(fn: () => Promise<T>) {
    if (this.active)
      throw new WebDavError("云端备份操作进行中，请稍后再试", 409);
    this.active = Object.freeze({
      config: Object.freeze(this.requireConfig()),
      password: this.password,
    });
    try {
      return await fn();
    } finally {
      this.active = undefined;
    }
  }
  private autoPath() {
    return this.requireConfig().remotePath + "/auto/" + this.instanceId;
  }
  private autoUrl(name: string) {
    return this.buildUrl(this.autoPath() + "/" + name);
  }
  private async properties(url: URL, depth: "0" | "1") {
    const response = await this.request(
      url,
      {
        method: "PROPFIND",
        headers: { Depth: depth, "Content-Type": "application/xml" },
        body:
          depth === "0"
            ? '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
            : '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/></d:prop></d:propfind>',
      },
      [207],
    );
    const xml = await response.text();
    const invalid = () => new WebDavError("WebDAV 目录响应异常或不完整");
    if (
      response.headers.has("link") ||
      /<!DOCTYPE/i.test(xml) ||
      XMLValidator.validate(xml) !== true
    )
      throw invalid();
    const doc = this.parser.parse(xml).multistatus;
    if (
      !doc ||
      Object.keys(doc).some(
        (key) => key !== "response" && !key.startsWith("@_"),
      )
    )
      throw invalid();
    const items = asArray<any>(doc.response);
    if (items.length >= 700) throw invalid();
    const base = new URL(url.href + "/");
    const decodedPath = (location: URL) => {
      try {
        return location.pathname
          .split("/")
          .map((part) => decodeURIComponent(part))
          .join("/");
      } catch {
        throw invalid();
      }
    };
    const directory = decodedPath(url);
    const seen = new Set<string>();
    return items.map((item) => {
      const href = item.href;
      if (
        typeof href !== "string" ||
        /\\|%2f|%5c|%2e|(?:^|\/)\.{1,2}(?:\/|$)|[?#]/i.test(href) ||
        "status" in item ||
        "error" in item
      )
        throw invalid();
      let target: URL;
      try {
        target = new URL(href, base);
      } catch {
        throw invalid();
      }
      if (target.origin !== base.origin || target.username || target.password)
        throw invalid();
      const path = decodedPath(target);
      const self = path === directory || path === directory + "/";
      if (!self && !path.startsWith(directory + "/")) throw invalid();
      const name = self ? "" : path.slice(directory.length + 1);
      if (seen.has(name) || (!self && (!name || name.includes("/"))))
        throw invalid();
      seen.add(name);
      const props: Record<string, any> = {};
      for (const stat of asArray<any>(item.propstat)) {
        if (
          !stat.prop ||
          typeof stat.prop !== "object" ||
          Array.isArray(stat.prop)
        )
          throw invalid();
        const keys = elementKeys(stat.prop);
        const missing = /^HTTP\/\S+ 404(?: |$)/.test(stat.status);
        if (
          missing
            ? !keys.every((key) =>
                ["getetag", "getcontentlength", "getlastmodified"].includes(
                  key,
                ),
              )
            : !/^HTTP\/\S+ 200(?: |$)/.test(stat.status)
        )
          throw invalid();
        for (const key of keys) {
          if (key in props) throw invalid();
          props[key] = missing ? null : stat.prop[key];
        }
      }
      if (!("resourcetype" in props)) throw invalid();
      const collection = props.resourcetype?.collection !== undefined;
      const type = props.resourcetype;
      const empty =
        type === "" ||
        (type &&
          typeof type === "object" &&
          !Array.isArray(type) &&
          elementKeys(type).length === 0);
      if (self !== collection || (!self && !empty)) throw invalid();
      return {
        name,
        collection,
        etag: typeof props.getetag === "string" ? props.getetag : null,
        size:
          props.getcontentlength == null
            ? null
            : Number(props.getcontentlength),
      };
    });
  }
  async listAuto(): Promise<WebDavAutoBackupEntry[]> {
    return (await this.listAutoRaw()).entries;
  }
  private async listAutoRaw() {
    const files = await this.properties(this.buildUrl(this.autoPath()), "1");
    const entries = files
      .flatMap(({ name, size, etag }) => {
        const parsed = parseWebDavAutoFilename(name);
        if (!parsed) return [];
        if (
          Date.parse(parsed.createdAt) > Date.now() ||
          (size !== null && (!Number.isSafeInteger(size) || size < 1))
        )
          throw new WebDavError("快照时间或大小异常");
        return [{ ...parsed, name, size, etag }];
      })
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
      );
    const { tierMap } = summarizeGfsTiers(entries, new Date());
    return {
      hasSelf: files.some((f) => f.name === "" && f.collection),
      entries: entries.map((entry, i) => ({
        ...entry,
        tiers: tierMap.get(entry.id)!,
        isNewest: i === 0,
      })),
    };
  }
  private async verified(name: string) {
    const parsed = parseWebDavAutoFilename(name);
    if (!parsed) throw new WebDavError("自动备份名称无效", 400);
    const res = await this.request(
      this.autoUrl(name),
      { method: "GET" },
      [200],
    );
    const bytes = Buffer.from(await res.arrayBuffer());
    if (digest(bytes) !== parsed.sha256)
      throw new WebDavError("云端快照 SHA-256 校验失败");
    return bytes;
  }
  async downloadAuto(name: string) {
    const bytes = await this.verified(name);
    try {
      return JSON.parse(bytes.toString());
    } catch {
      throw new WebDavError("快照格式无效");
    }
  }
  async pushAuto(status: Cloud) {
    return this.exclusive(async () => {
      const backup = this.context.raw.transaction(() =>
        this.store.exportBackup(),
      )();
      if (!validateBackupV4Integrity(backup).valid)
        throw new WebDavError("备份完整性校验失败");
      const body = JSON.stringify(backup);
      const name = buildWebDavAutoFilename(
        backup.exportedAt,
        randomUUID(),
        digest(body),
      );
      await this.ensureDirectory(this.autoPath());
      const put = {
        method: "PUT",
        body,
        headers: { "Content-Type": "application/json" },
      };
      const uploaded = await this.authorizedFetch(this.autoUrl(name), {
        ...put,
        headers: { ...put.headers, "If-None-Match": "*" },
      });
      if ([400, 501].includes(uploaded.status))
        await this.request(this.autoUrl(name), put, [200, 201, 204]);
      else if (![200, 201, 204].includes(uploaded.status))
        await this.throwResponse(uploaded);
      await this.verified(name);
      status.lastSuccessAt = new Date().toISOString();
      status.latestStatus = "failed";
      await this.request(
        this.fileUrl("latest.sagnex.json"),
        put,
        [200, 201, 204],
      );
      status.latestStatus = "succeeded";
      status.pruneStatus = "failed";
      const { entries, hasSelf } = await this.listAutoRaw();
      if (entries[0]?.name !== name)
        throw new WebDavError("目录缺少最新快照或时钟异常");
      const plan = planGfsRetention(entries, new Date());
      const remaining = new Set(entries);
      try {
        if (process.env.SAGNEX_WEBDAV_AUTO_PRUNE !== "true") {
          status.pruneStatus = "disabled";
          return;
        }
        if (!hasSelf) throw new WebDavError("目录响应缺少自身条目，已停止清理");
        if (plan.remove.length) {
          for (const entry of plan.keep)
            if (entry.name !== name) await this.verified(entry.name);
          if (
            plan.remove.some(
              (entry) => !entry.etag || !/^"[^"\r\n]+"$/.test(entry.etag),
            )
          )
            throw new WebDavError("缺少强 ETag，已停止清理");
          for (const entry of plan.remove) {
            await this.request(
              this.autoUrl(entry.name),
              { method: "DELETE", headers: { "If-Match": entry.etag! } },
              [200, 204, 404],
            );
            remaining.delete(entry);
          }
        }
        status.pruneStatus = "succeeded";
      } finally {
        status.uniqueCount = remaining.size;
        status.tiers = summarizeGfsTiers([...remaining], new Date()).tiers;
      }
    });
  }
  async test(): Promise<void> {
    await this.ensureDirectory();
    await this.request(
      this.directoryUrl(),
      { method: "PROPFIND", headers: { Depth: "0" } },
      [207],
    );
  }

  async pushLatest(): Promise<WebDavBackupEntry> {
    await this.ensureDirectory();
    await this.putJson("latest.sagnex.json");
    return {
      name: "latest.sagnex.json",
      modifiedAt: new Date().toISOString(),
      size: null,
      isLatest: true,
    };
  }

  async createNamed(name: string): Promise<WebDavBackupEntry> {
    await this.ensureDirectory();
    const safeName = name
      .trim()
      .replace(/[\\/:*?"<>|]/g, "-")
      .replace(/\s+/g, " ")
      .slice(0, 80);
    if (!safeName) throw new WebDavError("请输入备份名称", 400);
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "Z");
    const filename = `${stamp}-${safeName}.sagnex.json`;
    await this.putJson(filename);
    return {
      name: filename,
      modifiedAt: new Date().toISOString(),
      size: null,
      isLatest: false,
    };
  }

  async list(): Promise<WebDavBackupEntry[]> {
    const response = await this.request(
      this.directoryUrl(),
      { method: "PROPFIND", headers: { Depth: "1" } },
      [207],
    );
    const document = this.parser.parse(await response.text()) as any;
    const responses = asArray(document?.multistatus?.response);
    return responses
      .flatMap((item: any) => {
        const href = typeof item?.href === "string" ? item.href : "";
        const rawName = decodeURIComponent(
          href.split("/").filter(Boolean).at(-1) ?? "",
        );
        if (!rawName.endsWith(".sagnex.json")) return [];
        const propstats = asArray(item?.propstat);
        const prop =
          propstats.find((entry: any) =>
            String(entry?.status ?? "").includes("200"),
          )?.prop ??
          propstats[0]?.prop ??
          {};
        const size = Number(prop.getcontentlength);
        return [
          {
            name: rawName,
            modifiedAt:
              typeof prop.getlastmodified === "string"
                ? new Date(prop.getlastmodified).toISOString()
                : null,
            size: Number.isFinite(size) ? size : null,
            isLatest: rawName === "latest.sagnex.json",
          },
        ];
      })
      .sort((a: WebDavBackupEntry, b: WebDavBackupEntry) => {
        if (a.isLatest !== b.isLatest) return a.isLatest ? -1 : 1;
        return (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "");
      });
  }

  async download(name: string): Promise<unknown> {
    const response = await this.request(
      this.fileUrl(this.validateFilename(name)),
      { method: "GET" },
      [200],
    );
    try {
      return JSON.parse(await response.text());
    } catch {
      throw new WebDavError("远端备份不是有效的 JSON 文件");
    }
  }

  async restore(name: string): Promise<{ backupPath: string | null }> {
    return this.store.importBackup(await this.download(name));
  }

  async delete(name: string): Promise<void> {
    await this.request(
      this.fileUrl(this.validateFilename(name)),
      { method: "DELETE" },
      [200, 204],
    );
  }

  private validateFilename(name: string): string {
    if (!/^[^/\\]+\.sagnex\.json$/.test(name))
      throw new WebDavError("备份文件名无效", 400);
    return name;
  }

  private requireConfig(): WebDavConfigView {
    if (this.active) return this.active.config;
    const config = this.getConfig();
    if (!config) throw new WebDavError("请先配置 WebDAV", 409);
    normalizeConfig(config);
    if (!config.passwordSet)
      throw new WebDavError("API 重启后需要重新输入 WebDAV 应用密码", 409);
    return config;
  }

  private directoryUrl(): URL {
    const config = this.requireConfig();
    return this.buildUrl(config.remotePath);
  }

  private fileUrl(name: string): URL {
    const config = this.requireConfig();
    return this.buildUrl(`${config.remotePath}/${name}`);
  }

  private buildUrl(path: string): URL {
    const config = this.requireConfig();
    const url = new URL(config.endpoint);
    const basePath = url.pathname.replace(/\/$/, "");
    url.pathname = `${basePath}/${path.split("/").map(encodeURIComponent).join("/")}`;
    return url;
  }

  private async ensureDirectory(
    path = this.requireConfig().remotePath,
  ): Promise<void> {
    let current = "";
    for (const segment of path.split("/")) {
      current = current ? `${current}/${segment}` : segment;
      const response = await this.authorizedFetch(this.buildUrl(current), {
        method: "MKCOL",
      });
      if ([200, 204, 405].includes(response.status)) {
        const list = await this.properties(this.buildUrl(current), "0");
        if (list.length !== 1 || !list[0]?.collection)
          throw new WebDavError("远端路径不是目录");
      } else if (response.status !== 201) await this.throwResponse(response);
    }
  }

  private async putJson(name: string): Promise<void> {
    const backup = await this.store.exportBackup();
    await this.request(
      this.fileUrl(name),
      {
        method: "PUT",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(backup, null, 2),
      },
      [200, 201, 204],
    );
  }

  private async request(
    url: URL,
    init: RequestInit,
    expected: number[],
  ): Promise<Response> {
    const response = await this.authorizedFetch(url, init);
    if (!expected.includes(response.status)) await this.throwResponse(response);
    return response;
  }

  private authorizedFetch(url: URL, init: RequestInit): Promise<Response> {
    const config = this.requireConfig();
    const headers = new Headers(init.headers);
    headers.set(
      "Authorization",
      `Basic ${Buffer.from(`${config.username}:${this.active?.password ?? this.password}`).toString("base64")}`,
    );
    return this.fetcher(url, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    }).catch(() => {
      throw new WebDavError("WebDAV 网络连接失败");
    });
  }

  private async throwResponse(response: Response): Promise<never> {
    if (response.status === 401 || response.status === 403)
      throw new WebDavError("WebDAV 认证失败，请检查账号和应用密码", 401);
    if (response.status === 404)
      throw new WebDavError("远端目录或备份不存在", 404);
    throw new WebDavError("WebDAV 请求失败（" + response.status + "）");
  }
}
