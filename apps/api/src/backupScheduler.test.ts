import { expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { createDatabase } from "./database.js";
import { SagnexStore } from "./store.js";
import { WebDavService } from "./webdav.js";
import { BackupScheduler } from "./backupScheduler.js";
it("keeps the local snapshot and records a failed WebDAV sync", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sagnex-sync-")),
    context = createDatabase(":memory:"),
    webdav = new WebDavService(context, new SagnexStore(context));
  vi.spyOn(webdav, "getConfig").mockReturnValue({
    endpoint: "https://example.invalid",
    username: "test",
    remotePath: "Sagnex",
    credentialSource: "memory",
    passwordSet: true,
  });
  vi.spyOn(webdav, "pushAuto").mockRejectedValue(new Error("offline"));
  const scheduler = new BackupScheduler(context, directory, webdav, false);
  try {
    const status = await scheduler.run();
    expect(status.localFileCount).toBe(1);
    expect(status.lastWebDavSync).toMatchObject({
      status: "failed",
      error: "Error: offline",
    });
  } finally {
    await scheduler.close();
    context.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
it("takes an online snapshot, retains GFS buckets and releases the timer", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sagnex-auto-")),
    context = createDatabase(":memory:"),
    store = new SagnexStore(context),
    webdav = new WebDavService(context, store);
  const event = store.createEvent({ title: "snapshot" });
  store.createTask(event.id, { title: "due", dueDate: "2028-02-29" });
  const old = crypto.randomUUID();
  writeFileSync(join(directory, old + ".sqlite"), "old");
  writeFileSync(
    join(directory, old + ".json"),
    JSON.stringify({ id: old, createdAt: "2000-01-01T00:00:00.000Z" }),
  );
  const scheduler = new BackupScheduler(context, directory, webdav, false);
  try {
    const status = await scheduler.run();
    expect(status.localFileCount).toBe(1);
    expect(readdirSync(directory)).not.toContain(old + ".sqlite");
    const file = readdirSync(directory).find((f) => f.endsWith(".sqlite"))!;
    const snapshot = new Database(join(directory, file));
    expect(snapshot.prepare("SELECT title FROM events").get()).toEqual({
      title: "snapshot",
    });
    expect(snapshot.pragma("user_version", { simple: true })).toBe(13);
    expect(snapshot.prepare("SELECT due_date FROM tasks").get()).toEqual({ due_date: "2028-02-29" });
    snapshot.close();
    vi.useFakeTimers();
    const scheduled = new BackupScheduler(context, directory, webdav, true, 1);
    const run = vi.spyOn(scheduled, "run").mockResolvedValue(status);
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledTimes(1);
    await scheduled.close();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    await scheduler.close();
    context.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("catches up at startup, publishes atomically and reports missing credentials live", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sagnex-start-")),
    context = createDatabase(":memory:"),
    dav = new WebDavService(context, new SagnexStore(context));
  vi.useFakeTimers({
    toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"],
  });
  const scheduler = new BackupScheduler(context, directory, dav, true);
  try {
    const backup = vi.spyOn(context.raw, "backup");
    dav.saveConfig({
      endpoint: "https://example.invalid",
      username: "u",
      remotePath: "test",
    });
    expect(scheduler.status().webdav?.state).toBe("paused_no_password");
    vi.advanceTimersByTime(20000);
    expect(backup).toHaveBeenCalledWith(
      expect.stringMatching(/\.sqlite\.tmp$/),
    );
    expect(scheduler.run()).toBe(scheduler.run());
    await scheduler.run();
    expect(readdirSync(directory).some((x) => x.endsWith(".tmp"))).toBe(false);
    await scheduler.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    await scheduler.close();
    context.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
