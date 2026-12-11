// The app's own log: content-free by the field rule, the newest 500 kept, newest first, and kept across launches in the app's storage, where
// anything that isn't an entry the rule allows is dropped as it's read back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppLog, LOG_EVENTS, LOG_LEVELS, LOG_LIMIT, type LogStore } from "./app-log.ts";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);

function memory(text?: string, last?: number): LogStore & { text: string | undefined; last: number | undefined; writes: number } {
  const store = {
    text,
    last,
    writes: 0,
    read: () => store.text,
    write: (written: string) => {
      store.text = written;
      store.writes += 1;
    },
    readLast: () => store.last,
    writeLast: (n: number) => {
      store.last = n;
    },
  };
  return store;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AppLog", () => {
  it("keeps ids, codes, counts and flags, and drops a field that could hold words", () => {
    const log = new AppLog();
    const badName = Object.fromEntries([["Bad", "x"]]);
    log.record("connection.close", { code: 1006, opened: true, by_app: false, reason: "the person wrote this", ...badName, gone: undefined });
    expect(log.getSnapshot()).toEqual([{ n: 1, at: AT, level: "info", event: "connection.close", fields: { code: 1006, opened: true, by_app: false } }]);
  });

  it("gives the newest first, and keeps only the newest 500", () => {
    const log = new AppLog();
    for (let index = 0; index < LOG_LIMIT + 20; index += 1) {
      log.record("hello", { minor: index });
    }
    const entries = log.getSnapshot();
    expect(entries).toHaveLength(LOG_LIMIT);
    expect(entries[0]?.fields.minor).toBe(LOG_LIMIT + 19);
    expect(entries.at(-1)?.fields.minor).toBe(20);
  });

  it("tells its listeners, with a new list each time", () => {
    const log = new AppLog();
    const heard = vi.fn();
    log.subscribe(heard);
    const before = log.getSnapshot();
    log.record("outdated");
    expect(heard).toHaveBeenCalledOnce();
    expect(log.getSnapshot()).not.toBe(before);
  });

  it("is kept across launches, an earlier launch's first, and written once a burst settles", () => {
    const store = memory();
    const first = new AppLog();
    first.attach(store);
    first.record("connection.open");
    first.record("welcome", { minor: 8 });
    expect(store.writes).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(store.writes).toBe(1);

    const second = new AppLog();
    second.record("app.launch", { platform: "ios" });
    second.attach(store);
    expect(second.getSnapshot().map((entry) => entry.event)).toEqual(["app.launch", "welcome", "connection.open"]);
  });

  it("writes at once when asked, as the app leaves the foreground", () => {
    const store = memory();
    const log = new AppLog();
    log.attach(store);
    log.record("outdated");
    log.flush();
    expect(JSON.parse(store.text ?? "[]")).toEqual([{ n: 1, at: AT, level: "warn", event: "outdated", fields: {} }]);
  });

  it("reads back only what the rule allows: an unknown event, a field with words or a bad time is dropped", () => {
    const kept = [
      { at: AT, event: "hello", fields: { minor: 8 } },
      { at: AT, event: "not.an.event", fields: {} },
      { at: "yesterday", event: "hello", fields: {} },
      { at: AT, event: "welcome", fields: { minor: 8, said: "hello there" } },
      "text",
    ];
    const log = new AppLog();
    log.attach(memory(JSON.stringify(kept)));
    expect(log.getSnapshot()).toEqual([
      { n: 2, at: AT, level: "info", event: "welcome", fields: { minor: 8 } },
      { n: 1, at: AT, level: "info", event: "hello", fields: { minor: 8 } },
    ]);
    const broken = new AppLog();
    broken.attach(memory("{not json"));
    expect(broken.getSnapshot()).toEqual([]);
  });

  it("carries on in memory when the store refuses", () => {
    const log = new AppLog();
    log.attach({
      read: () => {
        throw new Error("blocked");
      },
      write: () => {
        throw new Error("full");
      },
    });
    log.record("outdated");
    expect(() => log.flush()).not.toThrow();
    expect(log.getSnapshot()).toHaveLength(1);
  });

  it("clears", () => {
    const log = new AppLog();
    log.record("outdated");
    log.clear();
    expect(log.getSnapshot()).toEqual([]);
  });
});

describe("an entry's level and number", () => {
  it("gives every event a level: errors are errors, trouble is a warning, the rest is a step", () => {
    expect(Object.keys(LOG_LEVELS).sort()).toEqual([...LOG_EVENTS].sort());
    expect(LOG_LEVELS["error.reported"]).toBe("error");
    expect(LOG_LEVELS["net.failed"]).toBe("warn");
    expect(LOG_LEVELS["frame.slow"]).toBe("warn");
    expect(LOG_LEVELS.nav).toBe("info");
    const log = new AppLog();
    log.record("error.reported", { site: "app.render" });
    log.record("nav", { route: "settings.devices" });
    expect(log.getSnapshot().map((entry) => entry.level)).toEqual(["info", "error"]);
  });

  it("numbers entries from 1, one after another, and says what was sent after a number", () => {
    const log = new AppLog();
    log.record("hello");
    log.record("welcome");
    log.record("sync.done");
    expect(log.last).toBe(3);
    expect(log.since(1).map((entry) => entry.n)).toEqual([2, 3]);
    expect(log.since(3)).toEqual([]);
  });

  it("keeps numbers rising across launches, after the limit drops entries and after the log is cleared", () => {
    const store = memory();
    const first = new AppLog({ limit: 3 });
    first.attach(store);
    for (let index = 0; index < 5; index += 1) {
      first.record("hello", { minor: index });
    }
    first.clear();
    first.flush();
    expect(store.last).toBe(5);

    const second = new AppLog({ limit: 3 });
    second.record("app.launch");
    second.attach(store);
    second.record("welcome");
    expect(second.getSnapshot().map((entry) => entry.n)).toEqual([7, 6]);
  });

  it("numbers what an earlier launch kept without numbers, in order, and holds out-of-order ones to rising", () => {
    const text = JSON.stringify([
      { at: AT, event: "hello", fields: {} },
      { n: 10, at: AT, event: "welcome", fields: {} },
      { n: 4, at: AT, event: "sync.done", fields: {} },
    ]);
    const log = new AppLog();
    log.attach(memory(text));
    expect(log.getSnapshot().map((entry) => entry.n)).toEqual([11, 10, 1]);
    log.record("outdated");
    expect(log.last).toBe(12);
  });
});

describe("an entry's detail", () => {
  it("is never kept while Include error text is off, whatever a caller passes", () => {
    const log = new AppLog();
    log.record("error.reported", { site: "app.render" }, "Something broke in the chat");
    expect(log.getSnapshot()[0]).not.toHaveProperty("detail");
  });

  it("is kept masked while it is on", () => {
    const log = new AppLog();
    log.setDetail(true);
    // biome-ignore lint/security/noSecrets: a made-up message shaped like one with secrets in it, to be masked.
    log.record("error.reported", { site: "app.render" }, "Failed for ana@example.com with Bearer abcdefghijkl1234\nand code 123456");
    const detail = log.getSnapshot()[0]?.detail;
    expect(detail).toBe("Failed for [masked] with [masked] and code [masked]");
  });

  it("goes from the entries not yet sent when it is turned off, and what an earlier launch kept is dropped while it is off", () => {
    const store = memory();
    const log = new AppLog();
    log.setDetail(true);
    log.attach(store);
    log.record("error.reported", { site: "a" }, "words");
    log.record("nav", { route: "chat" });
    log.flush();
    expect(JSON.parse(store.text ?? "[]")[0].detail).toBe("words");
    log.setDetail(false);
    expect(log.getSnapshot().some((entry) => entry.detail !== undefined)).toBe(false);
    log.flush();
    expect(store.text).not.toContain("words");

    const kept = memory(JSON.stringify([{ n: 1, at: AT, event: "error.reported", fields: {}, detail: "old words" }]));
    const off = new AppLog();
    off.attach(kept);
    expect(off.getSnapshot()[0]).not.toHaveProperty("detail");
    const on = new AppLog();
    on.setDetail(true);
    on.attach(kept);
    expect(on.getSnapshot()[0]?.detail).toBe("old words");
  });
});
