// The log's way to the person's Sylo: only what is new, oldest first, 25 to a frame, each held to the protocol's entry rule, nothing older than
// 3 days, and the number last sent moves only past what went out.
import type { ClientLogApp, ClientLogEntry } from "@sylo/protocol/client/client-log";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppLog } from "./app-log.ts";
import type { MarkStore } from "./local-store.ts";
import { LogUploader, UPLOAD_AFTER_ERROR_MS, UPLOAD_EVERY_MS, type UploadChat } from "./log-upload.ts";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const APP: ClientLogApp = { platform: "android", version: "1.4.0", build: "212", os: "android-34", model: "Pixel 7" };

class FakeChat implements UploadChat {
  takesClientLog: boolean = true;
  accepts: boolean = true;
  isSynced: boolean = false;
  readonly frames: { app: ClientLogApp; entries: readonly ClientLogEntry[] }[] = [];
  readonly #listeners = new Set<() => void>();
  sendClientLog(app: ClientLogApp, entries: readonly ClientLogEntry[]): boolean {
    if (!this.takesClientLog || !this.accepts) {
      return false;
    }
    this.frames.push({ app, entries });
    return true;
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  getSnapshot(): { readonly isSynced: boolean } {
    return { isSynced: this.isSynced };
  }
  sync(): void {
    this.isSynced = true;
    for (const listener of this.#listeners) {
      listener();
    }
  }
  get sentEvents(): string[] {
    return this.frames.flatMap((frame) => frame.entries.map((entry) => entry.event));
  }
}

function memory(initial?: number): MarkStore & { value: number | undefined } {
  const store = {
    value: initial,
    read: () => store.value,
    write: (n: number) => {
      store.value = n;
    },
    isActive: () => true,
    claim: () => undefined,
  };
  return store;
}

function setup(options: { mark?: number; detail?: boolean; log?: AppLog } = {}) {
  const log = options.log ?? new AppLog();
  const chat = new FakeChat();
  const sent = memory(options.mark ?? 0);
  const background = new Set<() => void>();
  const uploader = new LogUploader(chat, {
    log,
    sent,
    app: () => APP,
    isDetailOn: () => options.detail ?? false,
    now: Date.now,
    onBackground: (listener) => {
      background.add(listener);
      return () => background.delete(listener);
    },
  });
  return { log, chat, sent, uploader, background };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

/** One device's storage: a mark for each account, and which account sent last. */
class Device {
  readonly marks = new Map<string, number>();
  active: string | undefined;
}

function account(log: AppLog, device: Device, name: string) {
  const chat = new FakeChat();
  chat.isSynced = true;
  const sent: MarkStore = {
    read: () => device.marks.get(name),
    write: (n) => {
      device.marks.set(name, n);
    },
    isActive: () => device.active === name,
    claim: () => {
      device.active = name;
    },
  };
  const uploader = new LogUploader(chat, {
    log,
    sent,
    app: () => APP,
    isDetailOn: () => false,
    now: Date.now,
    onBackground: () => () => undefined,
  });
  return { chat, uploader };
}

describe("one account after another on one device", () => {
  it("starts an account with no mark at the log's newest entry: none of an earlier account's entries go to it", () => {
    const log = new AppLog();
    const device = new Device();
    const a = account(log, device, "a");
    a.uploader.start();
    log.record("nav", { route: "chat" });
    log.record("nav", { route: "settings" });
    a.uploader.stop();
    expect(a.chat.sentEvents).toEqual(["nav", "nav"]);

    log.record("net.failed", { route: "v1.x", status: 500, ms: 3 });
    const b = account(log, device, "b");
    b.uploader.start();
    log.record("nav", { route: "welcome" });
    b.uploader.flush();
    expect(b.chat.frames.flatMap((frame) => frame.entries.map((entry) => entry.fields))).toEqual([{ route: "welcome" }]);
    expect(device.marks.get("b")).toBe(log.last);
  });

  it("does not send the next account's entries to an account that comes back", () => {
    const log = new AppLog();
    const device = new Device();
    const first = account(log, device, "a");
    first.uploader.start();
    first.uploader.stop();
    const b = account(log, device, "b");
    b.uploader.start();
    log.record("nav", { route: "b-only" });
    b.uploader.stop();
    log.record("nav", { route: "between" });
    const again = account(log, device, "a");
    again.uploader.start();
    expect(again.chat.frames).toEqual([]);
    log.record("nav", { route: "a-again" });
    again.uploader.flush();
    expect(again.chat.frames.flatMap((frame) => frame.entries.map((entry) => entry.fields))).toEqual([{ route: "a-again" }]);
  });

  it("sends the tail at stop, while the connection still takes it, and lets go of what cannot go", () => {
    const log = new AppLog();
    const device = new Device();
    device.marks.set("a", 0);
    device.active = "a";
    const a = account(log, device, "a");
    a.uploader.start();
    log.record("nav", { route: "last" });
    a.uploader.stop();
    expect(a.chat.sentEvents).toEqual(["nav"]);
    log.record("nav", { route: "late" });
    const gone = account(log, device, "a");
    gone.chat.takesClientLog = false;
    gone.uploader.start();
    log.record("nav", { route: "unsent" });
    gone.uploader.stop();
    expect(device.marks.get("a")).toBe(log.last);
  });
});

describe("LogUploader", () => {
  it("sends what is new once the chat has synced, oldest first, with the app's facts, and moves the mark past it", () => {
    const t = setup();
    t.log.record("app.launch", { platform: "android" });
    t.log.record("nav", { route: "chat" });
    t.uploader.start();
    expect(t.chat.frames).toEqual([]);
    t.chat.sync();
    expect(t.chat.frames).toHaveLength(1);
    expect(t.chat.frames[0]?.app).toEqual(APP);
    expect(t.chat.frames[0]?.entries).toEqual([
      { at: AT, level: "info", event: "app.launch", fields: { platform: "android" } },
      { at: AT, level: "info", event: "nav", fields: { route: "chat" } },
    ]);
    expect(t.sent.value).toBe(2);
    t.chat.sync();
    expect(t.chat.frames).toHaveLength(1);
  });

  it("sends from the number last sent, not from the start", () => {
    const t = setup({ mark: 1 });
    t.log.record("hello");
    t.log.record("welcome");
    t.uploader.start();
    t.chat.sync();
    expect(t.chat.sentEvents).toEqual(["welcome"]);
  });

  it("starts over when the log's numbers are lower than the mark (a log that began again)", () => {
    const t = setup({ mark: 900 });
    t.log.record("hello");
    t.uploader.start();
    t.log.record("welcome");
    t.chat.sync();
    expect(t.chat.sentEvents).toEqual(["hello", "welcome"]);
    expect(t.sent.value).toBe(2);
  });

  it("sends 25 to a frame, and a backlog beyond 8 frames follows a moment later", () => {
    const t = setup();
    for (let index = 0; index < 230; index += 1) {
      t.log.record("hello", { minor: index });
    }
    t.uploader.start();
    t.chat.sync();
    expect(t.chat.frames.map((frame) => frame.entries.length)).toEqual([25, 25, 25, 25, 25, 25, 25, 25]);
    expect(t.sent.value).toBe(200);
    vi.advanceTimersByTime(UPLOAD_AFTER_ERROR_MS);
    expect(t.chat.frames.map((frame) => frame.entries.length)).toEqual([25, 25, 25, 25, 25, 25, 25, 25, 25, 5]);
    expect(t.sent.value).toBe(230);
    expect(t.chat.frames.flatMap((frame) => frame.entries.map((entry) => entry.fields?.minor))).toEqual([...Array(230).keys()]);
  });

  it("sends nothing while the connection does not take the log, and sends it all when it does", () => {
    const t = setup();
    t.chat.takesClientLog = false;
    t.log.record("hello");
    t.uploader.start();
    t.chat.sync();
    vi.advanceTimersByTime(UPLOAD_EVERY_MS * 3);
    expect(t.chat.frames).toEqual([]);
    expect(t.sent.value).toBe(0);
    t.chat.takesClientLog = true;
    vi.advanceTimersByTime(UPLOAD_EVERY_MS);
    expect(t.chat.sentEvents).toEqual(["hello"]);
  });

  it("leaves the mark where it was when a frame can't go, and sends it next time", () => {
    const t = setup();
    t.log.record("hello");
    t.log.record("welcome");
    t.chat.accepts = false;
    t.uploader.start();
    t.chat.sync();
    expect(t.sent.value).toBe(0);
    t.chat.accepts = true;
    vi.advanceTimersByTime(UPLOAD_EVERY_MS);
    expect(t.chat.sentEvents).toEqual(["hello", "welcome"]);
    expect(t.sent.value).toBe(2);
  });

  it("drops what is older than 3 days and what breaks the entry rule, and never waits on them", () => {
    const t = setup();
    vi.setSystemTime(AT - 4 * 86_400_000);
    t.log.record("hello");
    vi.setSystemTime(AT - 2 * 86_400_000);
    t.log.record("welcome");
    vi.setSystemTime(AT);
    // a field value with words in it is no code: the log's own rule would have dropped it, so the entry is made to fail the protocol's another way
    t.log.record("outdated");
    const broken = t.log.since(0).at(-1);
    if (broken) {
      Object.defineProperty(broken, "at", { value: -5 });
    }
    t.log.record("sync.done");
    t.uploader.start();
    t.chat.sync();
    expect(t.chat.sentEvents).toEqual(["welcome", "sync.done"]);
    expect(t.sent.value).toBe(4);
  });

  it("marks trailing dropped entries too, with nothing else to send", () => {
    const t = setup();
    vi.setSystemTime(AT - 4 * 86_400_000);
    t.log.record("hello");
    vi.setSystemTime(AT);
    t.uploader.start();
    t.chat.sync();
    expect(t.chat.frames).toEqual([]);
    expect(t.sent.value).toBe(1);
  });

  it("looks again every minute and sends what is new, and sends nothing when nothing is", () => {
    const t = setup();
    t.uploader.start();
    t.chat.sync();
    vi.advanceTimersByTime(UPLOAD_EVERY_MS);
    expect(t.chat.frames).toEqual([]);
    t.log.record("nav", { route: "chat" });
    expect(t.chat.frames).toEqual([]);
    vi.advanceTimersByTime(UPLOAD_EVERY_MS);
    expect(t.chat.sentEvents).toEqual(["nav"]);
  });

  it("sends an error in about two seconds, a burst of them together", () => {
    const t = setup();
    t.uploader.start();
    t.chat.sync();
    t.log.record("error.reported", { site: "app.render" });
    t.log.record("error.reported", { site: "app.render" });
    vi.advanceTimersByTime(UPLOAD_AFTER_ERROR_MS - 1);
    expect(t.chat.frames).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.chat.frames).toHaveLength(1);
    expect(t.chat.frames[0]?.entries.map((entry) => entry.level)).toEqual(["error", "error"]);
  });

  it("does not hurry for a warning", () => {
    const t = setup();
    t.uploader.start();
    t.chat.sync();
    t.log.record("net.failed", { route: "v1.auth", status: 500, ms: 12 });
    vi.advanceTimersByTime(UPLOAD_AFTER_ERROR_MS * 5);
    expect(t.chat.frames).toEqual([]);
  });

  it("sends when the app goes to the background", () => {
    const t = setup();
    t.uploader.start();
    t.chat.sync();
    t.log.record("nav", { route: "settings" });
    for (const listener of t.background) {
      listener();
    }
    expect(t.chat.sentEvents).toEqual(["nav"]);
  });

  it("sends the details only while Include error text is on", () => {
    const off = setup({ detail: false });
    const log = new AppLog();
    log.setDetail(true);
    log.record("error.reported", { site: "x" }, "words here");
    const on = setup({ detail: true, log });
    const stale = setup({ detail: false, log });
    for (const t of [on, stale, off]) {
      t.uploader.start();
      t.chat.sync();
    }
    expect(on.chat.frames[0]?.entries[0]?.detail).toBe("words here");
    expect(stale.chat.frames[0]?.entries[0]).not.toHaveProperty("detail");
  });

  it("leaves out an os or model the protocol refuses rather than hold the log back", () => {
    const log = new AppLog();
    const chat = new FakeChat();
    log.record("hello");
    const uploader = new LogUploader(chat, {
      log,
      sent: memory(0),
      app: () => ({ ...APP, os: "has spaces" }),
      isDetailOn: () => false,
      now: Date.now,
      onBackground: () => () => undefined,
    });
    uploader.start();
    chat.sync();
    expect(chat.frames[0]?.app).toEqual({ platform: "android", version: "1.4.0" });
  });

  it("sends nothing before the session is set up, from the minute or the background, and sends it all once it is", () => {
    const t = setup();
    t.log.record("hello");
    t.uploader.start();
    vi.advanceTimersByTime(UPLOAD_EVERY_MS * 2);
    for (const listener of t.background) {
      listener();
    }
    expect(t.chat.frames).toEqual([]);
    t.chat.sync();
    expect(t.chat.sentEvents).toEqual(["hello"]);
  });

  it("lets go of its timers and listeners when stopped", () => {
    const t = setup();
    t.uploader.start();
    t.uploader.stop();
    t.log.record("error.reported", { site: "x" });
    t.chat.sync();
    vi.advanceTimersByTime(UPLOAD_EVERY_MS * 2);
    expect(t.chat.frames).toEqual([]);
    expect(t.background.size).toBe(0);
  });
});
