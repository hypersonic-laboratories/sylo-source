// What the app's log keeps of EAS Update: a check or a download as it ends, how it ended, with the update's id and an error's code, and the
// launch's own check when it ended before the app listened.
import { describe, expect, it, vi } from "vitest";
import { AppLog } from "./app-log.ts";
import { updateEntries, watchUpdates } from "./updates-watch.ts";

const native = vi.hoisted(() => ({
  listeners: [] as ((event: { context: object }) => void)[],
  context: {} as object,
}));

vi.mock("expo-updates", () => ({
  isEnabled: true,
  get latestContext() {
    return native.context;
  },
  addUpdatesStateChangeListener: (listener: (event: { context: object }) => void) => {
    native.listeners.push(listener);
    return { remove: () => undefined };
  },
}));

const IDLE = { isChecking: false, isDownloading: false, isUpdateAvailable: false, isUpdatePending: false };
const UPDATE = "a1b2c3d4-0000-4000-8000-000000000000";

function failure(code: string): Error {
  return Object.assign(new Error("the update server said something"), { code });
}

describe("updateEntries", () => {
  it("logs a check as it ends: an update found, none, or an error's code", () => {
    const log = new AppLog();
    const checking = { ...IDLE, isChecking: true };
    updateEntries(log, checking, { ...IDLE, isUpdateAvailable: true, latestManifest: { id: UPDATE } as never });
    updateEntries(log, checking, IDLE);
    updateEntries(log, checking, { ...IDLE, checkError: failure("ERR_UPDATES_CHECK") });
    updateEntries(log, IDLE, IDLE);
    expect(log.getSnapshot().map((entry) => entry.fields)).toEqual([
      { outcome: "error", code: "ERR_UPDATES_CHECK" },
      { outcome: "none" },
      { outcome: "available", update: UPDATE },
    ]);
    expect(JSON.stringify(log.getSnapshot())).not.toContain("said something");
  });

  it("logs a download as it ends: ready for the next launch, or an error's code", () => {
    const log = new AppLog();
    const downloading = { ...IDLE, isDownloading: true };
    updateEntries(log, downloading, { ...IDLE, isUpdatePending: true, downloadedManifest: { id: UPDATE } as never });
    updateEntries(log, downloading, { ...IDLE, downloadError: failure("ERR_UPDATES_FETCH") });
    expect(log.getSnapshot().map((entry) => [entry.event, entry.fields])).toEqual([
      ["update.download", { outcome: "error", code: "ERR_UPDATES_FETCH" }],
      ["update.download", { outcome: "ready", update: UPDATE }],
    ]);
  });
});

describe("watchUpdates", () => {
  it("logs the launch's check that ended before it listened, then each one after", () => {
    native.context = { ...IDLE, lastCheckForUpdateTime: new Date(0) };
    const log = new AppLog();
    watchUpdates(log);
    expect(log.getSnapshot().map((entry) => entry.fields.outcome)).toEqual(["none"]);
    for (const listener of native.listeners) {
      listener({ context: { ...IDLE, isChecking: true } });
      listener({ context: { ...IDLE, isUpdateAvailable: true } });
    }
    expect(log.getSnapshot().map((entry) => entry.fields.outcome)).toEqual(["available", "none"]);
  });
});
