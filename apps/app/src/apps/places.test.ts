// The record's pure part (apps spec, rules 4 to 8) and the registry it reads (rules 1 to 3).
import { type AppEntry, DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  addApp,
  addHubApp,
  appsChangeOf,
  appsIn,
  entriesOf,
  hasRoomIn,
  isAdded,
  keepApp,
  moveApp,
  pinApp,
  placeApp,
  reconcile,
  recordArrived,
  removeHubApp,
  showRecord,
  uninstallApp,
  valid,
  writeTarget,
} from "./places";
import { APPS, addableApps, appById, builtInIds } from "./registry";

const ids = (entries: readonly AppEntry[]) => entries.map((entry) => entry.app);
const places = (entries: readonly AppEntry[]) => entries.map((entry) => `${entry.app}:${entry.place}`);

describe("the registry", () => {
  it("ships the seven first-party apps of rule 1, in the default record's order, when every flag is on", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.resetModules();
    const { APPS: shipped } = await import("./registry");
    expect(shipped.map((app) => [app.id, app.kind, app.namespace, app.place])).toEqual([
      ["chat", "built-in", undefined, "tab"],
      ["ideas", "built-in", undefined, "tab"],
      ["feed", "built-in", undefined, "tab"],
      ["tasks", "built-in", undefined, "tab"],
      ["library", "built-in", undefined, "tab"],
      ["mepedia", "built-in", undefined, "sidebar"],
      ["remote", "addable", "remote", "sidebar"],
      ["music", "addable", "music", "tab"],
    ]);
    expect(shipped.find((app) => app.id === "remote")?.needs).toBe("code-host");
  });

  it("ships Remote in a production build as in staging's, and Music in staging's alone", async () => {
    const shipped: string[][] = [];
    for (const env of ["staging", "production"]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.resetModules();
      const registry = await import("./registry");
      shipped.push(registry.APPS.map((app) => app.id));
      expect(
        registry.addableApps().map((app) => app.id),
        env,
      ).toEqual(env === "staging" ? ["remote", "music"] : ["remote"]);
    }
    expect(shipped[0]).toEqual(["chat", "ideas", "feed", "tasks", "library", "mepedia", "remote", "music"]);
    expect(shipped[1]).toEqual(["chat", "ideas", "feed", "tasks", "library", "mepedia", "remote"]);
  });

  it("compiles Remote out of a build for an environment it doesn't know, with nothing else changed", async () => {
    for (const env of ["preview", "Staging", "Production"]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.resetModules();
      const registry = await import("./registry");
      expect(
        registry.APPS.map((app) => app.id),
        env,
      ).toEqual(["chat", "ideas", "feed", "tasks", "library", "mepedia"]);
      expect(registry.appById("remote"), env).toBeUndefined();
      expect(registry.addableApps(), env).toEqual([]);
    }
  });

  it("has ids that are names of 1 to 24 characters, none twice", () => {
    const names = APPS.map((app) => app.id);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
      expect(name.length).toBeLessThanOrEqual(24);
    }
  });

  it("is the same list as the protocol's default record, so the app and the server agree on what is built in", () => {
    expect(builtInIds()).toEqual(DEFAULT_APPS.map((entry) => entry.app));
    expect(entriesOf(undefined)).toEqual(DEFAULT_APPS);
    expect(addableApps().map((app) => app.id)).toEqual(APPS.filter((app) => app.kind === "addable").map((app) => app.id));
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("reading a record", () => {
  it("is the default until a device writes one", () => {
    expect(places(entriesOf(undefined))).toEqual(["chat:tab", "ideas:tab", "feed:tab", "tasks:tab", "library:tab", "mepedia:sidebar"]);
  });

  it("puts a built-in app the record lacks at its default place, at the end of that place's entries", () => {
    const old: AppEntry[] = [
      { app: "chat", place: "tab" },
      { app: "mepedia", place: "sidebar" },
    ];
    expect(places(entriesOf(old))).toEqual(["chat:tab", "ideas:tab", "feed:tab", "tasks:tab", "library:tab", "mepedia:sidebar"]);
  });

  it("keeps an id this build doesn't ship, in its place and order, and shows it nowhere", () => {
    const newer: AppEntry[] = [...DEFAULT_APPS, { app: "recorder", place: "tab" }];
    const read = entriesOf(newer);
    expect(read).toEqual(newer);
    expect(appById("recorder")).toBeUndefined();
    expect(appsIn(read, "tab").map((app) => app.id)).toEqual(["chat", "ideas", "feed", "tasks", "library"]);
  });

  it("finds Code under both its names: `code` is the old Remote's `remote` (the id the record and the Hub keep)", () => {
    expect(appById("code")?.id).toBe("remote");
    expect(appById("remote")?.id).toBe("remote");
    expect(appById("code")).toBe(appById("remote"));
  });

  it("lists the apps by place in the record's order", () => {
    const read = entriesOf(placeApp(moveApp(entriesOf(undefined), "library", 1), "feed", "hidden"));
    expect(appsIn(read, "tab").map((app) => app.id)).toEqual(["chat", "library", "ideas", "tasks"]);
    expect(appsIn(read, "sidebar").map((app) => app.id)).toEqual(["mepedia"]);
    expect(appsIn(read, "hidden").map((app) => app.id)).toEqual(["feed"]);
  });
});

describe("Add and Uninstall (rule 8)", () => {
  const shipsRemote = APPS.some((app) => app.id === "remote");

  it.runIf(shipsRemote)("adds Remote right after the last tab while fewer than five are tabs, and otherwise at the end of the record as the sidebar's", () => {
    const fewer = entriesOf([
      { app: "chat", place: "tab" },
      { app: "tasks", place: "tab" },
      { app: "mepedia", place: "sidebar" },
    ]).map((entry) => (entry.app === "ideas" || entry.app === "feed" || entry.app === "library" ? { ...entry, place: "sidebar" as const } : entry));
    expect(places(addApp(fewer, "remote")).slice(0, 4)).toEqual(["chat:tab", "tasks:tab", "remote:tab", "ideas:sidebar"]);
    expect(places(addApp(entriesOf(undefined), "remote")).pop()).toBe("remote:sidebar");
    expect(isAdded(addApp(entriesOf(undefined), "remote"), "remote")).toBe(true);
  });

  it.runIf(shipsRemote)("adds nothing twice, no built-in app and no app this build doesn't ship", () => {
    const added = addApp(entriesOf(undefined), "remote");
    expect(addApp(added, "remote")).toEqual(added);
    expect(addApp(entriesOf(undefined), "tasks")).toEqual(entriesOf(undefined));
    expect(addApp(entriesOf(undefined), "recorder")).toEqual(entriesOf(undefined));
  });

  it.runIf(shipsRemote)("takes Remote out of the record, and hides a built-in app instead of removing it", () => {
    const added = addApp(entriesOf(undefined), "remote");
    expect(ids(uninstallApp(added, "remote"))).toEqual(ids(entriesOf(undefined)));
    expect(uninstallApp(entriesOf(undefined), "feed")).toEqual(entriesOf(undefined));
  });
});

describe("placing and moving (rules 4 and 6)", () => {
  const base = entriesOf(undefined);

  it("hides a built-in app and shows it again, keeping its order", () => {
    const hidden = placeApp(base, "feed", "hidden");
    expect(places(hidden)).toEqual(["chat:tab", "ideas:tab", "feed:hidden", "tasks:tab", "library:tab", "mepedia:sidebar"]);
    expect(placeApp(hidden, "feed", "tab")).toEqual(base);
  });

  it("keeps Main chat a tab in the first slot", () => {
    expect(placeApp(base, "chat", "hidden")).toEqual(base);
    expect(placeApp(base, "chat", "sidebar")).toEqual(base);
    expect(moveApp(base, "chat", 3)).toEqual(base);
    expect(ids(moveApp(base, "feed", 0))).toEqual(["chat", "feed", "ideas", "tasks", "library", "mepedia"]);
  });

  it("has no room in a phone's bar for a sixth tab, and the record itself takes one (a wider window docks it)", () => {
    expect(hasRoomIn(base, "tab")).toBe(false);
    expect(hasRoomIn(base, "sidebar")).toBe(true);
    expect(hasRoomIn(base, "tab", { room: 8, draws: Number.POSITIVE_INFINITY })).toBe(true);
    expect(places(placeApp(base, "mepedia", "tab"))).toEqual(["chat:tab", "ideas:tab", "feed:tab", "tasks:tab", "library:tab", "mepedia:tab"]);
    expect(valid(placeApp(base, "mepedia", "tab"))).toBe(true);
  });

  it("moves an app to an entry number, the others keeping their order, and clamps one out of range", () => {
    expect(ids(moveApp(base, "library", 1))).toEqual(["chat", "library", "ideas", "feed", "tasks", "mepedia"]);
    expect(ids(moveApp(base, "ideas", 99))).toEqual(["chat", "feed", "tasks", "library", "mepedia", "ideas"]);
    expect(ids(moveApp(base, "ideas", -4))).toEqual(["chat", "ideas", "feed", "tasks", "library", "mepedia"]);
    expect(ids(moveApp(base, "tasks", -4))).toEqual(["chat", "tasks", "ideas", "feed", "library", "mepedia"]);
    expect(moveApp(base, "recorder", 2)).toEqual(base);
  });

  it("changes nothing for an app that is not listed", () => {
    expect(placeApp(base, "remote", "tab")).toEqual(base);
  });
});

describe("Pin to tab bar", () => {
  const shipsRemote = APPS.some((app) => app.id === "remote");
  const full = () => addApp(entriesOf(undefined), "remote");

  it.runIf(shipsRemote)("takes the place of the last tab when the tab bar is full, and says which app moved to the sidebar", () => {
    const pinned = pinApp(full(), "remote");
    expect(places(pinned.entries)).toEqual(["chat:tab", "ideas:tab", "feed:tab", "tasks:tab", "remote:tab", "library:sidebar", "mepedia:sidebar"]);
    expect(pinned.moved).toBe("library");
    expect(valid(pinned.entries)).toBe(true);
  });

  it.runIf(shipsRemote)("takes a free tab without moving anything else", () => {
    const room = placeApp(full(), "feed", "hidden");
    const pinned = pinApp(room, "remote");
    expect(pinned.moved).toBeUndefined();
    expect(places(pinned.entries).filter((each) => each.endsWith(":tab"))).toContain("remote:tab");
  });

  it.runIf(shipsRemote)("changes nothing for an app that is a tab already, one that is not added, or Main chat", () => {
    const pinned = pinApp(full(), "remote").entries;
    expect(pinApp(pinned, "remote").entries).toEqual(pinned);
    expect(pinApp(entriesOf(undefined), "remote").entries).toEqual(entriesOf(undefined));
    expect(pinApp(entriesOf(undefined), "chat").entries).toEqual(entriesOf(undefined));
  });
});

describe("Keep: Pin on an app the bar's slot holds, listed or not", () => {
  const shipsRemote = APPS.some((app) => app.id === "remote");

  it.runIf(shipsRemote)("adds an app that was only opened, and pins it, in one write (Pin Remote used to do nothing)", () => {
    const fresh = entriesOf(undefined);
    expect(isAdded(fresh, "remote")).toBe(false);
    // pinApp alone refuses an app that is not listed: this is what the bar's Pin did
    expect(pinApp(fresh, "remote").entries).toEqual(fresh);
    const kept = keepApp(fresh, "remote");
    expect(isAdded(kept.entries, "remote")).toBe(true);
    expect(places(kept.entries)).toContain("remote:tab");
    expect(places(kept.entries).filter((each) => each.endsWith(":tab"))).toHaveLength(5);
    expect(kept.moved).toBe("library");
    expect(valid(kept.entries)).toBe(true);
  });

  it.runIf(shipsRemote)("takes a free tab without moving anything when there is room", () => {
    const room = placeApp(entriesOf(undefined), "feed", "hidden");
    const kept = keepApp(room, "remote");
    expect(kept.moved).toBeUndefined();
    expect(places(kept.entries)).toContain("remote:tab");
  });

  it.runIf(shipsRemote)("is the same as Pin for an app already listed, and does nothing for Main chat or an app this build does not ship", () => {
    const listed = addApp(entriesOf(undefined), "remote");
    expect(keepApp(listed, "remote")).toEqual(pinApp(listed, "remote"));
    const fresh = entriesOf(undefined);
    expect(keepApp(fresh, "chat").entries).toEqual(fresh);
    expect(keepApp(fresh, "no-such-app").entries).toEqual(fresh);
  });
});

describe("what the hook shows and writes", () => {
  const hiddenFeed = placeApp(entriesOf(undefined), "feed", "hidden");

  it("shows this device's places and writes nothing before your Sylo takes the record", () => {
    expect(reconcile(false, undefined, hiddenFeed)).toEqual({ entries: hiddenFeed, send: undefined, dropLocal: false });
    expect(reconcile(false, undefined, undefined)).toEqual({ entries: entriesOf(undefined), send: undefined, dropLocal: false });
  });

  it("shows the default and writes nothing when no device wrote a record (rule 5)", () => {
    expect(reconcile(true, undefined, undefined)).toEqual({ entries: entriesOf(undefined), send: undefined, dropLocal: false });
  });

  it("sends the places this device kept to a Sylo that has no record, once", () => {
    expect(reconcile(true, undefined, hiddenFeed)).toEqual({ entries: hiddenFeed, send: hiddenFeed, dropLocal: true });
  });

  it("shows your Sylo's record, leaving this device's old places aside, and writes nothing when it is whole", () => {
    expect(reconcile(true, hiddenFeed, entriesOf(undefined))).toEqual({ entries: hiddenFeed, send: undefined, dropLocal: false });
  });

  it("writes back a record that lacks a built-in app of this build, with it at its default place (rule 7)", () => {
    const lacking: AppEntry[] = [
      { app: "chat", place: "tab" },
      { app: "feed", place: "hidden" },
      { app: "recorder", place: "tab" },
    ];
    const read = reconcile(true, lacking, undefined);
    expect(places(read.entries)).toEqual(["chat:tab", "feed:hidden", "recorder:tab", "ideas:tab", "tasks:tab", "library:tab", "mepedia:sidebar"]);
    expect(read.send).toEqual(read.entries);
    expect(reconcile(true, read.entries, undefined).send).toBeUndefined();
  });

  it("takes a change only where it cannot replace another device's record: after the sync, or on a device that keeps places of its own", () => {
    expect(writeTarget(false, false)).toBe("device");
    expect(writeTarget(true, false)).toBe("refused");
    expect(writeTarget(true, true)).toBe("session");
  });

  it("counts the record as arrived once the sync has, and stays so when the connection drops (the session still holds it)", () => {
    expect(recordArrived(false, false, false)).toBe(false);
    expect(recordArrived(false, true, false)).toBe(false);
    expect(recordArrived(true, true, false)).toBe(true);
    expect(recordArrived(true, false, true)).toBe(true);
    // synced, offline, and nothing ever came in: only the defaults are held
    expect(recordArrived(true, false, false)).toBe(false);
  });

  it("sends nothing before the sync: a sealed Sylo's record comes only after the session keys, and old places must not replace it", () => {
    // a device that never met a Sylo keeping the record: its places show, and wait for the sync
    expect(showRecord(false, false, undefined, hiddenFeed)).toEqual({ entries: hiddenFeed, send: undefined, dropLocal: false });
    // after the sync: your Sylo's record wins; its old places go only to a Sylo that keeps none
    expect(showRecord(false, true, entriesOf(undefined), hiddenFeed).send).toBeUndefined();
    expect(showRecord(false, true, undefined, hiddenFeed)).toEqual({ entries: hiddenFeed, send: hiddenFeed, dropLocal: true });
  });

  it("a device that met a Sylo keeping the record never shows or sends its old places, offline or before the sync", () => {
    const removedRemote = entriesOf(undefined);
    const staleWithRemote = addApp(entriesOf(undefined), "remote");
    expect(showRecord(true, false, undefined, staleWithRemote)).toEqual({ entries: entriesOf(undefined), send: undefined, dropLocal: false });
    expect(showRecord(true, false, removedRemote, staleWithRemote)).toEqual({ entries: removedRemote, send: undefined, dropLocal: false });
  });

  it("before the sync it draws the last run's snapshot where the session holds no record, sends nothing, and the session's record wins when it has one", () => {
    const left = moveApp(entriesOf(undefined), "mepedia", 1);
    expect(ids(left)).not.toEqual(ids(entriesOf(undefined)));
    expect(showRecord(true, false, undefined, undefined, left)).toEqual({ entries: left, send: undefined, dropLocal: false });
    // this device's own old places are never what the snapshot stands in for
    expect(showRecord(true, false, undefined, addApp(entriesOf(undefined), "remote"), left).entries).toEqual(left);
    // the session's record, once it holds one, is drawn over it
    const theirs = placeApp(entriesOf(undefined), "feed", "hidden");
    expect(showRecord(true, false, theirs, undefined, left)).toEqual({ entries: theirs, send: undefined, dropLocal: false });
    // after the sync it is not read at all
    expect(showRecord(true, true, theirs, undefined, left).entries).toEqual(theirs);
    // a device that never met a Sylo keeping the record keeps its own places (the snapshot is not written for one)
    expect(showRecord(false, false, undefined, undefined, left).entries).toEqual(entriesOf(undefined));
  });
});

describe("a Hub tool app in the record", () => {
  it("is added hidden, at the end, once, and never for an id this build ships", () => {
    const added = addHubApp(DEFAULT_APPS, "meeting-notes");
    expect(places(added).at(-1)).toBe("meeting-notes:hidden");
    expect(addHubApp(added, "meeting-notes")).toEqual(added);
    expect(addHubApp(DEFAULT_APPS, "chat")).toEqual([...DEFAULT_APPS]);
    expect(valid(added)).toBe(true);
    // it has no screen in this build, so it shows in no place
    expect(appsIn(added, "hidden")).toEqual([]);
  });

  it("is removed whole, and only an id this build does not ship", () => {
    const added = addHubApp(DEFAULT_APPS, "meeting-notes");
    expect(removeHubApp(added, "meeting-notes")).toEqual([...DEFAULT_APPS]);
    expect(ids(removeHubApp(added, "chat"))).toContain("chat");
  });
});

describe("the change a written record sends (rule 21)", () => {
  const added = addHubApp(DEFAULT_APPS, "meeting-notes");

  it("carries the hash of the manifest the person was shown with a Hub add", () => {
    expect(appsChangeOf(added, { "meeting-notes": "a".repeat(64) }).shown).toEqual({ "meeting-notes": "a".repeat(64) });
  });

  it("carries no `shown` for any other change", () => {
    expect(appsChangeOf(added)).not.toHaveProperty("shown");
  });
});
