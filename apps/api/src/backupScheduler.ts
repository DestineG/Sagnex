import { planGfsRetention } from "@sagnex/core";
import type { AutoBackupStatus } from "@sagnex/contracts";
import {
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
export class BackupScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<AutoBackupStatus>;
  private state: AutoBackupStatus = {
    lastLocalBackupAt: null,
    localFileCount: 0,
    retention: { daily: 7, weekly: 4, monthly: 12 },
    lastWebDavSync: null,
  };
  constructor(
    private context: DatabaseContext,
    private directory: string | null,
    private webdav: WebDavService,
    enabled = process.env.SAGNEX_AUTO_BACKUP_ENABLED !== "false",
    hours = Number(process.env.SAGNEX_AUTO_BACKUP_INTERVAL_HOURS ?? 24),
  ) {
    if (!Number.isFinite(hours) || hours <= 0)
      throw new Error("Invalid backup interval");
    if (directory === null) return;
    mkdirSync(directory, { recursive: true });
    try {
      this.state = JSON.parse(
        readFileSync(join(directory, "status.json"), "utf8"),
      );
    } catch {
      /* First run. */
    }
    if (enabled) {
      this.timer = setInterval(
        () => {
          void this.run().catch((e) =>
            console.error("Automatic backup failed", e),
          );
        },
        Math.min(hours * 3600000, 2147483647),
      );
      this.timer.unref();
    }
  }
  status() {
    return {
      ...this.state,
      localFileCount:
        this.directory === null
          ? 0
          : readdirSync(this.directory).filter((f) => f.endsWith(".sqlite"))
              .length,
    };
  }
  run() {
    if (this.pending) return this.pending;
    this.pending = this.perform().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  private async perform() {
    if (this.directory === null) return this.status();
    const at = new Date().toISOString(),
      id = randomUUID(),
      file = join(this.directory, id + ".sqlite");
    await this.context.raw.backup(file);
    writeFileSync(
      join(this.directory, id + ".json"),
      JSON.stringify({
        id,
        createdAt: at,
        sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
      }),
    );
    const snapshots = readdirSync(this.directory)
      .filter((f) => /^[0-9a-f-]+\.json$/.test(f))
      .map(
        (f) =>
          JSON.parse(readFileSync(join(this.directory!, f), "utf8")) as {
            id: string;
            createdAt: string;
          },
      );
    const plan = planGfsRetention(snapshots, at);
    for (const r of plan.remove) {
      if (!/^[0-9a-f-]+$/.test(r.id)) throw new Error("Invalid snapshot name");
      rmSync(join(this.directory, r.id + ".sqlite"), { force: true });
      rmSync(join(this.directory, r.id + ".json"), { force: true });
    }
    this.state.lastLocalBackupAt = at;
    if (this.webdav.getConfig()?.passwordSet) {
      try {
        await this.webdav.pushLatest();
        this.state.lastWebDavSync = { at, status: "succeeded", error: null };
      } catch (e) {
        this.state.lastWebDavSync = { at, status: "failed", error: String(e) };
      }
    }
    this.state = this.status();
    writeFileSync(
      join(this.directory, "status.json"),
      JSON.stringify(this.state),
    );
    return this.status();
  }
  async close() {
    if (this.timer) clearInterval(this.timer);
    await this.pending;
  }
}
