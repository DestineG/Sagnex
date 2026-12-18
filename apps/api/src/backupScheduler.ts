import {
  summarizeGfsTiers,
  type BackupSnapshot,
  planGfsRetention,
} from "@sagnex/core";
import {
  autoBackupStatusSchema,
  type AutoBackupStatus,
} from "@sagnex/contracts";
import {
  renameSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseContext } from "./database.js";
import type { WebDavService } from "./webdav.js";

const hash = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
function atomic(file: string, data: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(data));
  renameSync(file + ".tmp", file);
}
const empty = () => ({ daily: 0, weekly: 0, monthly: 0 });
export class BackupScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private startup?: ReturnType<typeof setTimeout>;
  private pending?: Promise<AutoBackupStatus>;
  private state: AutoBackupStatus = {
    lastLocalBackupAt: null,
    localFileCount: 0,
    retention: { daily: 7, weekly: 4, monthly: 12 },
    lastWebDavSync: null,
  };
  private snapshots: BackupSnapshot[] = [];
  private corruptCount = 0;
  private retries = {
    local: { failures: 0, next: 0 },
    cloud: { failures: 0, next: 0 },
  };
  private target = "";
  constructor(
    private context: DatabaseContext,
    private directory: string | null,
    private webdav: WebDavService,
    enabled = process.env.SAGNEX_AUTO_BACKUP_ENABLED !== "false",
    private hours = Number(process.env.SAGNEX_AUTO_BACKUP_INTERVAL_HOURS ?? 24),
  ) {
    if (!Number.isFinite(hours) || hours <= 0)
      throw new Error("Invalid backup interval");
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    try {
      const saved = JSON.parse(
        readFileSync(join(directory, "status.json"), "utf8"),
      );
      this.state = autoBackupStatusSchema.parse(saved);
      this.target = saved.target ?? "";
    } catch {
      /* Recover from manifests on first startup or interrupted status write. */
    }
    this.scan(false);
    if (this.state.webdav?.state === "running")
      this.state.webdav.state = "failed";
    if (enabled) {
      const check = () => {
        const due = this.due();
        if (due.local || due.cloud)
          void this.run(false).catch(() =>
            console.error("Automatic backup failed"),
          );
      };
      this.startup = setTimeout(check, 20000);
      this.timer = setInterval(check, Math.min(900000, hours * 3600000));
      this.startup.unref();
      this.timer.unref();
    }
  }
  private scan(prune: boolean) {
    const dir = this.directory!;
    const files = readdirSync(dir);
    const valid: BackupSnapshot[] = [];
    const now = new Date();
    const orphans = new Set(files.filter((f) => f.endsWith(".sqlite")));
    this.corruptCount = 0;
    for (const file of files.filter((f) => /^[a-f0-9-]+\.json$/.test(f))) {
      const id = file.slice(0, -5),
        db = join(dir, id + ".sqlite");
      orphans.delete(id + ".sqlite");
      try {
        const item = JSON.parse(readFileSync(join(dir, file), "utf8"));
        if (
          item.id !== id ||
          new Date(item.createdAt).toISOString() !== item.createdAt ||
          Date.parse(item.createdAt) > now.getTime()
        )
          throw Error();
        if (
          prune &&
          (!item.sha256 || !files.includes(id + ".sqlite")) &&
          planGfsRetention([item], now).remove.length
        ) {
          rmSync(db, { force: true });
          rmSync(join(dir, file), { force: true });
          continue;
        }
        if (hash(db) !== item.sha256) throw Error();
        valid.push(item);
      } catch {
        this.corruptCount++;
      }
    }
    this.corruptCount += orphans.size;
    const plan = planGfsRetention(valid, now);
    if (prune)
      for (const item of plan.remove) {
        rmSync(join(dir, item.id + ".sqlite"), { force: true });
        rmSync(join(dir, item.id + ".json"), { force: true });
      }
    this.snapshots = prune ? plan.keep : valid;
    this.state.lastLocalBackupAt = plan.keep[0]?.createdAt ?? null;
    this.state.localFileCount = this.snapshots.length;
  }
  status(): AutoBackupStatus {
    const config = this.webdav.getConfig();
    const target = config
      ? JSON.stringify([config.endpoint, config.username, config.remotePath])
      : "";
    const source = config?.credentialSource ?? "none";
    if (
      target !== this.target ||
      !this.state.webdav ||
      this.state.webdav.instanceId !== this.webdav.instanceId
    ) {
      this.retries.cloud = { failures: 0, next: 0 };
      this.target = target;
      this.state.webdav = {
        instanceId: this.webdav.instanceId,
        state: "unconfigured",
        credentialSource: source,
        lastAttemptAt: null,
        lastSuccessAt: null,
        tiers: empty(),
        uniqueCount: 0,
        latestStatus: null,
        pruneStatus: null,
        error: null,
      };
    }
    const cloud = this.state.webdav;
    cloud.credentialSource = source;
    if (!config) cloud.state = "unconfigured";
    else if (!config.passwordSet) cloud.state = "paused_no_password";
    else if (["paused_no_password", "unconfigured"].includes(cloud.state))
      cloud.state = cloud.lastSuccessAt ? "succeeded" : "partial";
    this.state.local = {
      lastAttemptAt:
        this.state.local?.lastAttemptAt ?? this.state.lastLocalBackupAt,
      lastSuccessAt: this.state.lastLocalBackupAt,
      uniqueCount: this.snapshots.length,
      tiers: summarizeGfsTiers(this.snapshots, new Date()).tiers,
      corruptCount: this.corruptCount,
      intervalHours: this.hours,
    };
    return structuredClone(this.state);
  }
  private due() {
    const cloud = this.status().webdav!;
    const expired = (at: string | null) =>
      !at || Date.now() - Date.parse(at) >= this.hours * 3600000;
    return {
      local:
        Date.now() >= this.retries.local.next &&
        expired(this.state.lastLocalBackupAt),
      cloud:
        !!this.webdav.getConfig()?.passwordSet &&
        Date.now() >= this.retries.cloud.next &&
        (cloud.state !== "succeeded" || expired(cloud.lastSuccessAt)),
    };
  }
  private retry(key: keyof typeof this.retries) {
    const r = this.retries[key];
    r.next =
      Date.now() +
      Math.min(3600000, 60000 * 2 ** r.failures++) * (1 + Math.random() * 0.2);
  }
  run(force = true) {
    if (!this.pending)
      this.pending = this.perform(force).finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  private async perform(force: boolean) {
    if (!this.directory) return this.status();
    const due = this.due(),
      at = new Date().toISOString();
    const save = () =>
      atomic(join(this.directory!, "status.json"), {
        ...this.status(),
        target: this.target,
      });
    if (force || due.local) {
      this.state.local!.lastAttemptAt = at;
      const id = randomUUID(),
        file = join(this.directory, id + ".sqlite");
      try {
        await this.context.raw.backup(file + ".tmp");
        const sha256 = hash(file + ".tmp");
        if (hash(file + ".tmp") !== sha256)
          throw Error("Backup checksum mismatch");
        renameSync(file + ".tmp", file);
        atomic(join(this.directory, id + ".json"), {
          id,
          createdAt: at,
          sha256,
        });
        this.scan(true);
        save();
        this.retries.local = { failures: 0, next: 0 };
      } catch (error) {
        this.retry("local");
        rmSync(file + ".tmp", { force: true });
        throw error;
      }
    }
    if ((force || due.cloud) && this.webdav.getConfig()?.passwordSet) {
      this.status();
      const cloud = this.state.webdav!;
      Object.assign(cloud, {
        state: "running",
        lastAttemptAt: at,
        error: null,
        latestStatus: "skipped",
        pruneStatus: "skipped",
      });
      try {
        await this.webdav.pushAuto(cloud);
        cloud.state = "succeeded";
        this.state.lastWebDavSync = { at, status: "succeeded", error: null };
        this.retries.cloud = { failures: 0, next: 0 };
      } catch (error) {
        this.retry("cloud");
        cloud.state = cloud.latestStatus !== "skipped" ? "partial" : "failed";
        cloud.error = String(error);
        this.state.lastWebDavSync = {
          at,
          status: "failed",
          error: cloud.error,
        };
      }
    }
    save();
    return this.status();
  }
  async close() {
    clearTimeout(this.startup);
    clearInterval(this.timer);
    await this.pending;
  }
}
