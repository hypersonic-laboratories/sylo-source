// The shell snapshot (./shell-snapshot.ts): what is written, what is read back, what is refused and deleted, and whose it is.
// A launch reads its key once, when the snapshot is made, so each test seeds an in-memory storage and makes one.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { freshBadges, SHELL_BADGES_KEEP_MS, SHELL_WRITE_AFTER_MS, ShellSnapshot, shellOwnerOf, shownBadges } from "./shell-snapshot.ts";

const OWNER_A = "AAAAAAAAAAAAAAAAAAAAAA";
const OWNER_B = "BBBBBBBBBBBBBBBBBBBBBB";
const SHIPPED = new Set(["chat", "tasks", "feed", "ideas", "mepedia", "library", "remote"]);

const TABS = [
  { app: "chat", place: "tab" },
  { app: "ideas", place: "tab" },
  { app: "tasks", place: "tab" },
  { app: "mepedia", place: "tab" },
  { app: "feed", place: "sidebar" },
  { app: "library", place: "sidebar" },
] as const;

/** The storage the snapshot lies in, and a snapshot made over it as a launch makes one. */
function launch(seed?: unknown) {
  let text: string | undefined;
  if (seed !== undefined) {
    text = typeof seed === "string" ? seed : JSON.stringify(seed);
  }
  const store = {
    get: () => text,
    set: (next: string) => {
      text = next;
    },
    remove: () => {
      text = undefined;
    },
  };
  const shell = new ShellSnapshot({ store, isApp: (id) => SHIPPED.has(id) });
  return { shell, disk: () => text };
}

const good = (patch: Record<string, unknown> = {}) => ({
  v: 1,
  owner: OWNER_A,
  build: 0,
  at: Date.now(),
  apps: TABS.map((t) => ({ id: t.app, place: t.place })),
  badges: { chat: "2", tasks: "1", dot: true },
  ...patch,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-06T10:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("what a run writes and the next run draws", () => {
  test("the order, the places and the badges come back as they were, once the account is known", () => {
    const first = launch();
    first.shell.adopt(OWNER_A);
    first.shell.keepApps([...TABS]);
    first.shell.keepBadges({ chat: "3", tasks: "9+", dot: true });
    first.shell.flush();
    expect(first.disk()).toBeDefined();

    const next = launch(first.disk());
    // before the account is known nothing is drawn from it
    expect(next.shell.entries()).toBeUndefined();
    expect(next.shell.badges()).toBeUndefined();
    next.shell.adopt(OWNER_A);
    expect(next.shell.entries()).toEqual(TABS);
    expect(next.shell.badges()).toEqual({ chat: "3", tasks: "9+", dot: true });
  });

  test("the account becoming known tells the readers, once, and what they read is stable between changes", () => {
    const { shell } = launch(good());
    const heard = vi.fn();
    shell.subscribe(heard);
    const before = shell.entries();
    shell.adopt(OWNER_A);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(shell.entries()).toBe(shell.entries());
    expect(shell.entries()).not.toBe(before);
    shell.adopt(OWNER_A);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test("an id this build does not ship (a Hub tool app) is never written", () => {
    const { shell, disk } = launch();
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS, { app: "hub-tool-private-name", place: "hidden" }]);
    shell.flush();
    const text = disk() ?? "";
    expect(text).not.toContain("hub-tool");
    expect(JSON.parse(text).apps.map((a: { id: string }) => a.id)).toEqual(TABS.map((t) => t.app));
  });

  test("a change is written a moment later, in one write, and nothing is written before the account is known", () => {
    const { shell, disk } = launch();
    shell.keepApps([...TABS]);
    shell.keepBadges({ chat: null, tasks: "1", dot: false });
    vi.advanceTimersByTime(SHELL_WRITE_AFTER_MS * 2);
    expect(disk()).toBeUndefined();
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS]);
    expect(disk()).toBeUndefined();
    vi.advanceTimersByTime(SHELL_WRITE_AFTER_MS);
    expect(disk()).toBeDefined();
  });

  test("what was only drawn from the last run is not written back as new: flushing with nothing live changes nothing", () => {
    const seed = JSON.stringify(good({ at: Date.now() - 3_600_000 }));
    const { shell, disk } = launch(seed);
    shell.adopt(OWNER_A);
    expect(shell.entries()).toBeDefined();
    shell.flush();
    vi.advanceTimersByTime(SHELL_WRITE_AFTER_MS * 5);
    expect(disk()).toBe(seed);
  });

  test("a live record alone leaves the last run's badges and their time as they were", () => {
    const at = Date.now() - 3_600_000;
    const { shell, disk } = launch(good({ at }));
    shell.adopt(OWNER_A);
    shell.keepApps([TABS[0], TABS[2], TABS[1]]);
    shell.flush();
    const written = JSON.parse(disk() ?? "{}");
    expect(written.apps.map((a: { id: string }) => a.id)).toEqual(["chat", "tasks", "ideas"]);
    expect(written.badges).toEqual({ chat: "2", tasks: "1", dot: true });
    expect(written.at).toBe(at);
  });
});

describe("what is refused, and deleted", () => {
  const cases: [string, unknown][] = [
    [
      "an app this build does not ship",
      good({
        apps: [
          { id: "chat", place: "tab" },
          { id: "hub-tool-x", place: "tab" },
        ],
      }),
    ],
    [
      "a place that is not one of the three",
      good({
        apps: [
          { id: "chat", place: "tab" },
          { id: "feed", place: "floating" },
        ],
      }),
    ],
    ["a badge outside the set", good({ badges: { chat: "10", tasks: null, dot: false } })],
    ["a badge that is words", good({ badges: { chat: "Mum replied", tasks: null, dot: false } })],
    ["Tasks showing a dot", good({ badges: { chat: null, tasks: "", dot: false } })],
    ["a dot that is not a yes or no", good({ badges: { chat: null, tasks: null, dot: "yes" } })],
    ["an extra key", good({ title: "Plans with Alice" })],
    ["an extra key on an app", good({ apps: [{ id: "chat", place: "tab", name: "x" }] })],
    ["an extra key in the badges", good({ badges: { chat: null, tasks: null, dot: false, last: "hi" } })],
    ["a newer version", good({ v: 2 })],
    ["a newer build's protocol minor", good({ build: 10 ** 6 })],
    ["an owner that is not a tag", good({ owner: "alice@example.com" })],
    [
      "Main chat not first",
      good({
        apps: [
          { id: "feed", place: "tab" },
          { id: "chat", place: "tab" },
        ],
      }),
    ],
    [
      "an app twice",
      good({
        apps: [
          { id: "chat", place: "tab" },
          { id: "feed", place: "tab" },
          { id: "feed", place: "sidebar" },
        ],
      }),
    ],
    ["a time that is not a whole number", good({ at: 1.5 })],
    ["text that is not JSON", "not json {"],
    ["a list", []],
  ];
  test.each(cases)("%s", (_name, seed) => {
    const { shell, disk } = launch(seed);
    shell.adopt(OWNER_A);
    expect(shell.entries()).toBeUndefined();
    expect(shell.badges()).toBeUndefined();
    // deleted, not left for the next launch to refuse again
    expect(disk()).toBeUndefined();
  });

  test("a snapshot of a person whose Sylo keeps no record of the bar is not refused: it draws the badges and no order (the build's own)", () => {
    const { shell, disk } = launch(good({ apps: [] }));
    shell.adopt(OWNER_A);
    expect(shell.entries()).toBeUndefined();
    expect(shell.badges()).toEqual({ chat: "2", tasks: "1", dot: true });
    expect(disk()).toBeDefined();
  });

  test("and a good one is not refused", () => {
    const { shell, disk } = launch(good());
    shell.adopt(OWNER_A);
    expect(shell.entries()).toHaveLength(TABS.length);
    expect(disk()).toBeDefined();
  });

  test("a storage that throws draws nothing and breaks nothing", () => {
    const shell = new ShellSnapshot({
      store: {
        get: () => {
          throw new Error("locked");
        },
        set: () => {
          throw new Error("full");
        },
        remove: () => {
          throw new Error("locked");
        },
      },
      isApp: (id) => SHIPPED.has(id),
    });
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS]);
    expect(() => shell.flush()).not.toThrow();
    expect(shell.entries()).toBeUndefined();
  });
});

describe("a person who never changed the bar", () => {
  test("the badges are kept with no order, and the next launch draws them with the build's own order", () => {
    const first = launch();
    first.shell.adopt(OWNER_A);
    // the sync read that their Sylo keeps no record (keepApps(null)), and the badges as the bar draws them
    first.shell.keepApps(null);
    first.shell.keepBadges({ chat: "2", tasks: "6", dot: false });
    first.shell.flush();
    expect(JSON.parse(first.disk() ?? "null")).toMatchObject({ owner: OWNER_A, apps: [], badges: { chat: "2", tasks: "6", dot: false } });
    const second = launch(first.disk());
    second.shell.adopt(OWNER_A);
    expect(second.shell.entries()).toBeUndefined();
    expect(second.shell.badges()).toEqual({ chat: "2", tasks: "6", dot: false });
  });

  test("a record the person later makes replaces the empty one, and the sync that finds none after a record clears the order", () => {
    const { shell, disk } = launch(good());
    shell.adopt(OWNER_A);
    expect(shell.entries()).toHaveLength(TABS.length);
    shell.keepApps(null);
    shell.flush();
    expect(JSON.parse(disk() ?? "null").apps).toEqual([]);
    shell.keepApps([...TABS]);
    shell.flush();
    expect(JSON.parse(disk() ?? "null").apps).toHaveLength(TABS.length);
  });
});

describe("whose it is", () => {
  test("a snapshot left by account A is not used by account B, and is deleted", () => {
    const { shell, disk } = launch(good());
    shell.adopt(OWNER_B);
    expect(shell.entries()).toBeUndefined();
    expect(shell.badges()).toBeUndefined();
    expect(disk()).toBeUndefined();
    // and A coming back later does not find it again
    shell.adopt(OWNER_A);
    expect(shell.entries()).toBeUndefined();
  });

  test("a launch with no sign-in (signed out) deletes it", () => {
    const { shell, disk } = launch(good());
    shell.adopt(undefined);
    expect(shell.entries()).toBeUndefined();
    expect(disk()).toBeUndefined();
  });

  test("the owner is a hash of the user id, never the id; a dev token has its own, and no credential has none", () => {
    const tag = shellOwnerOf({ kind: "session", user: "user-1234" });
    expect(tag).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(tag).not.toContain("user-1234");
    expect(shellOwnerOf({ kind: "session", user: "user-1234" })).toBe(tag);
    expect(shellOwnerOf({ kind: "session", user: "user-5678" })).not.toBe(tag);
    const dev = shellOwnerOf({ kind: "dev", token: "d".repeat(40) });
    expect(dev).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(dev).not.toBe(shellOwnerOf({ kind: "dev", token: "e".repeat(40) }));
    expect(dev).not.toBe(shellOwnerOf({ kind: "session", user: "d".repeat(40) }));
    expect(shellOwnerOf({ kind: "dev" })).toBeUndefined();
    expect(shellOwnerOf(undefined)).toBeUndefined();
  });

  test("forgetting drops what is waiting to be written, so the last owner's never reaches the next", () => {
    const { shell, disk } = launch();
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS]);
    shell.forget();
    shell.adopt(OWNER_B);
    vi.advanceTimersByTime(SHELL_WRITE_AFTER_MS * 5);
    expect(disk()).toBeUndefined();
  });

  test("a wipe while the same account is still adopted (sign-out, a removed device) drops what is waiting: the timer and a flush write nothing", () => {
    const { shell, disk } = launch();
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS]);
    shell.keepBadges({ chat: "2", tasks: "1", dot: false });
    shell.forget();
    vi.advanceTimersByTime(SHELL_WRITE_AFTER_MS * 5);
    expect(disk()).toBeUndefined();
    shell.flush();
    expect(disk()).toBeUndefined();
  });

  test("the writer refuses what would not read back as the closed shape: a badge that is words, a dot's empty string, is not written", () => {
    const { shell, disk } = launch();
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS]);
    shell.keepBadges({ chat: "Mum replied", tasks: null, dot: false });
    shell.flush();
    expect(disk()).toBeUndefined();
    shell.keepBadges({ chat: "", tasks: null, dot: false });
    shell.flush();
    expect(disk()).toBeUndefined();
    shell.keepBadges({ chat: "2", tasks: null, dot: false });
    shell.flush();
    expect(JSON.parse(disk() ?? "{}").badges.chat).toBe("2");
  });

  test("a change handed over for one account is not written under the next one", () => {
    const { shell, disk } = launch();
    shell.adopt(OWNER_A);
    shell.keepApps([...TABS]);
    shell.adopt(OWNER_B);
    vi.advanceTimersByTime(SHELL_WRITE_AFTER_MS * 5);
    expect(disk()).toBeUndefined();
  });
});

describe("badges are recent or not drawn", () => {
  test("a day-old badge is left out, and the order is kept", () => {
    const { shell } = launch(good({ at: Date.now() - 25 * 3_600_000 }));
    shell.adopt(OWNER_A);
    expect(shell.entries()).toHaveLength(TABS.length);
    expect(shell.badges()).toBeUndefined();
  });

  test("freshBadges", () => {
    const now = Date.now();
    expect(freshBadges(now - 1000, now)).toBe(true);
    expect(freshBadges(now - SHELL_BADGES_KEEP_MS - 1, now)).toBe(false);
    expect(freshBadges(now + 3_600_000, now)).toBe(false);
  });
});

describe("what the bar draws before and after the sync", () => {
  const kept = { chat: "2", tasks: "1", dot: true };
  const none = { chat: null, tasks: null, dot: false };

  test("before the live badges are complete, the last run's alone, whatever the session has said so far", () => {
    expect(shownBadges(false, none, kept)).toEqual(kept);
    expect(shownBadges(false, { chat: "5", tasks: null, dot: false }, kept)).toEqual(kept);
    expect(shownBadges(false, { chat: null, tasks: "3", dot: false }, kept)).toBe(kept);
  });

  test("after the sync, the session's word alone: a badge it no longer has goes", () => {
    expect(shownBadges(true, none, kept)).toEqual(none);
    expect(shownBadges(true, { chat: null, tasks: "1", dot: false }, kept)).toEqual({ chat: null, tasks: "1", dot: false });
  });

  test("with nothing kept, the live badges", () => {
    const live = { chat: "1", tasks: null, dot: false };
    expect(shownBadges(false, live, undefined)).toBe(live);
  });
});
