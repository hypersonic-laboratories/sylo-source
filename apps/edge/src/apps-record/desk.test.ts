// The apps record's desk (client protocol, rules 836 to 842) with a store of its own and no Durable Object: the order of changes, what a companion may
// do, what is held while no keys are, what is told and to whom, and what is logged.
import { type AppEntry, cappedApps, DEFAULT_APPS, DOCK_MINOR, type HubStatus, MAX_APPS, olderView, REMOVED_REMEMBERED_MS } from "@sylo/protocol/client/apps";
import type { AppsFrame, AppsSetFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { SealedStoreLocked } from "../sealed-store.ts";
import { AppsDesk } from "./desk.ts";
import { type AppsRecordStore, type KeptApps, removedAfter } from "./record.ts";

const HASH = "a".repeat(64);
const WITH_REMOTE: AppEntry[] = [...DEFAULT_APPS, { app: "remote", place: "sidebar" }];

function rig() {
  const live = {
    ready: true as boolean,
    /** A record is stored that the session's keys can't open. */
    locked: false as boolean,
    kept: undefined as KeptApps | undefined,
    clock: 1000,
    told: [] as AppsFrame[],
    /** What a connection below 232 is told, with each broadcast. */
    toldOlder: [] as AppsFrame[],
    rekeys: 0,
    failures: [] as unknown[],
    logged: [] as { event: string; fields: LogFields }[],
    writes: 0,
    /** How the Hub tool apps stand; a test moves it, as the reading that follows a change does. */
    hub: {} as HubStatus,
    /** What the reading that follows a device's change makes of it. */
    reading: undefined as (() => void) | undefined,
  };
  const store: AppsRecordStore = {
    get: async () => {
      if (live.locked) {
        throw new SealedStoreLocked();
      }
      return live.kept;
    },
    set: async (kept) => {
      if (!live.ready) {
        throw new SealedStoreLocked();
      }
      live.writes += 1;
      live.kept = kept;
    },
  };
  const desk = new AppsDesk({
    store,
    ready: () => live.ready,
    now: () => live.clock++,
    broadcast: (frame, older) => {
      live.told.push(frame);
      live.toldOlder.push(older);
    },
    rekey: () => {
      live.rekeys += 1;
    },
    failed: (error) => live.failures.push(error),
    log: (event, fields) => live.logged.push({ event, fields }),
    hub: () => live.hub,
    changed: async () => live.reading?.(),
  });
  return { desk, live };
}

const set = (change: Partial<AppsSetFrame>): AppsSetFrame => ({ type: "apps_set", ...change }) as AppsSetFrame;
const soul = (entry: string) => ({ entry, hash: HASH });

describe("a device's change", () => {
  it("is kept and told whole to every connection, the sender's included, the last winning in the order it arrived", async () => {
    const { desk, live } = rig();
    expect(await desk.set(set({ saved: ["first"] }), false)).toBe("kept");
    expect(await desk.set(set({ saved: ["second"] }), false)).toBe("kept");
    expect(live.kept?.saved).toEqual(["second"]);
    expect(live.told.map((frame) => frame.saved)).toEqual([["first"], ["second"]]);
    expect(live.told[1]?.at).toBeGreaterThan(live.told[0]?.at ?? 0);
  });

  it("replaces the members present and leaves the ones left out", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WITH_REMOTE, saved: ["gentle"], soul: soul("gentle") }), false);
    await desk.set(set({ saved: ["other"] }), false);
    expect(live.kept).toMatchObject({ apps: WITH_REMOTE, saved: ["other"], soul: soul("gentle") });
    await desk.set(set({ soulOff: true }), false);
    expect(live.kept?.soul).toBeUndefined();
    expect(live.kept).toMatchObject({ apps: WITH_REMOTE, saved: ["other"] });
  });

  it("is told even when it changed nothing", async () => {
    const { desk, live } = rig();
    await desk.set(set({ saved: ["gentle"] }), false);
    await desk.set(set({ saved: ["gentle"] }), false);
    expect(live.told).toHaveLength(2);
  });

  it("keeps no record until a device sets one, and a sync shows none then", async () => {
    const { desk, live } = rig();
    await desk.load();
    expect(desk.record).toBeUndefined();
    expect(desk.syncFrame(85, 85)).toBeUndefined();
    expect(live.writes).toBe(0);
  });

  it("reads the record the store holds, and shows it to a connection of minor 85 or more alone", async () => {
    const { desk, live } = rig();
    live.kept = { v: 1, apps: WITH_REMOTE, saved: ["gentle"], seeded: ["audit"], at: 7 };
    await desk.load();
    expect(desk.syncFrame(85, 85)).toEqual({ type: "apps", apps: WITH_REMOTE, saved: ["gentle"], at: 7 });
    expect(desk.syncFrame(84, 85)).toBeUndefined();
    expect(desk.record).toEqual({ apps: WITH_REMOTE, saved: ["gentle"] });
  });
});

describe("the manifest a person was shown when adding a Hub tool app (the apps spec, rule 21)", () => {
  const Other = "b".repeat(64);
  const WithApp: AppEntry[] = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" }];

  it("is kept with the record for a listed app, and a newer word for the same app replaces it", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false);
    expect(desk.shown).toEqual({ "meeting-notes": HASH });
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": Other } }), false);
    expect(live.kept?.shown).toEqual({ "meeting-notes": Other });
  });

  it("goes with the app: taking the app out drops it, so a later add that shows nothing is granted nothing", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false);
    await desk.set(set({ apps: [...DEFAULT_APPS] }), false);
    expect(live.kept?.shown).toBeUndefined();
    await desk.set(set({ apps: WithApp }), false);
    expect(desk.shown).toEqual({});
  });

  it("stays when the server keeps what an app was granted", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false);
    expect(await desk.keepGrants({ "meeting-notes": ["ai"] }, { "meeting-notes": { manifest: HASH, bundle: HASH } }, [])).toBe(true);
    expect(live.kept?.shown).toEqual({ "meeting-notes": HASH });
    expect(live.kept?.grants).toEqual({ "meeting-notes": ["ai"] });
    expect(live.kept?.pins).toEqual({ "meeting-notes": { manifest: HASH, bundle: HASH } });
    expect(desk.pins).toEqual({ "meeting-notes": { manifest: HASH, bundle: HASH } });
  });

  it("uses up what an app was shown when the server says a version that was not shown was taken, in the write that keeps the grant, and only for that app", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH, other: Other } }), false);
    expect(await desk.keepGrants({ "meeting-notes": ["ai"] }, { "meeting-notes": { manifest: Other, bundle: Other } }, ["meeting-notes"])).toBe(true);
    expect(live.kept?.shown).toBeUndefined();
    expect(desk.shown).toEqual({});
    expect(live.kept?.grants).toEqual({ "meeting-notes": ["ai"] });
    // What a device sends after that is a new consent: it is kept again.
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false);
    expect(desk.shown).toEqual({ "meeting-notes": HASH });
  });

  it("keeps the version that runs with the app, so a change to something else leaves it and taking the app out drops it", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false);
    await desk.keepGrants({ "meeting-notes": ["ai"] }, { "meeting-notes": { manifest: HASH, bundle: HASH } }, []);
    await desk.set(set({ saved: ["other"] }), false);
    expect(live.kept?.pins).toEqual({ "meeting-notes": { manifest: HASH, bundle: HASH } });
    await desk.set(set({ apps: [...DEFAULT_APPS] }), false);
    expect(live.kept?.pins).toBeUndefined();
  });

  it("tells how the Hub tool apps stand with the record, and again when reading a change moved it", async () => {
    const { desk, live } = rig();
    live.hub = { "meeting-notes": { state: "held", manifest: HASH } };
    live.reading = () => {
      live.hub = { "meeting-notes": { state: "running", manifest: HASH } };
    };
    await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false);
    expect(live.told.map((frame) => frame.hub?.["meeting-notes"]?.state)).toEqual(["held", "running"]);
    expect(desk.syncFrame(228, 85)?.hub).toEqual({ "meeting-notes": { state: "running", manifest: HASH } });
    // Nothing is said of Hub apps when there are none.
    live.hub = {};
    live.reading = undefined;
    await desk.set(set({ saved: ["x"] }), false);
    expect(live.told.at(-1)?.hub).toBeUndefined();
  });

  it("tells the record again with the standing as it is now when a run moves it, and says nothing before a record is kept", async () => {
    const { desk, live } = rig();
    desk.announce();
    expect(live.told).toEqual([]);
    await desk.set(set({ apps: WithApp }), false);
    const before = live.told.length;
    live.hub = { "meeting-notes": { state: "failing", manifest: HASH, sparks: { today: 4, week: 9 } } };
    desk.announce();
    expect(live.told).toHaveLength(before + 1);
    expect(live.told.at(-1)?.hub).toEqual({ "meeting-notes": { state: "failing", manifest: HASH, sparks: { today: 4, week: 9 } } });
    expect(live.writes).toBe(1);
  });

  it("cannot be given by a companion, not even for an app the record already lists: it is the person's consent, which only a full device gives", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp }), false);
    expect(await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), true)).toBe("refused");
    expect(live.kept?.shown).toBeUndefined();
    expect(await desk.set(set({ apps: WithApp, shown: { "meeting-notes": HASH } }), false)).toBe("kept");
  });
});

describe("the apps a person took out (the apps spec, rule 16)", () => {
  const WithApp: AppEntry[] = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" }];

  it("are kept with when, so a removed app is told from one never added", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp }), false);
    expect(desk.removed).toEqual({});
    await desk.set(set({ apps: [...DEFAULT_APPS] }), false);
    expect(Object.keys(desk.removed)).toEqual(["meeting-notes"]);
    expect(live.kept?.removed).toEqual(desk.removed);
    expect(desk.removed["meeting-notes"]).toBeGreaterThan(0);
  });

  it("forget an app that is added again, and are never sent to a device", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp }), false);
    await desk.set(set({ apps: [...DEFAULT_APPS] }), false);
    await desk.set(set({ apps: WithApp }), false);
    expect(desk.removed).toEqual({});
    expect(live.kept?.removed).toBeUndefined();
    await desk.set(set({ apps: [...DEFAULT_APPS] }), false);
    expect(JSON.stringify(live.told.at(-1))).not.toContain("removed");
  });

  it("are forgotten after 30 days, and no more than the latest MAX_APPS stay", () => {
    const at = 10 * REMOVED_REMEMBERED_MS;
    const entry = (app: string): AppEntry => ({ app, place: "hidden" });
    // an old one goes when the next change is kept, a recent one stays, a new one comes in with the time of the change
    expect(removedAfter({ old: at - REMOVED_REMEMBERED_MS - 1, recent: at - 1000 }, [entry("fresh")], [], at)).toEqual({ recent: at - 1000, fresh: at });
    const many = Object.fromEntries(Array.from({ length: MAX_APPS }, (_, n) => [`app-${n}`, at - 1000 + n]));
    const after = removedAfter(many, [entry("latest")], [], at);
    expect(Object.keys(after)).toHaveLength(MAX_APPS);
    expect(after.latest).toBe(at);
    expect(after["app-0"]).toBeUndefined();
  });

  it("stay when the server keeps what an app was granted", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WithApp }), false);
    await desk.set(set({ apps: [...DEFAULT_APPS] }), false);
    await desk.keepGrants({}, {}, []);
    expect(Object.keys(live.kept?.removed ?? {})).toEqual(["meeting-notes"]);
  });
});

describe("a companion's change", () => {
  it("may move and hide the apps listed, and save skills", async () => {
    const { desk, live } = rig();
    expect(await desk.set(set({ saved: ["gentle"] }), true)).toBe("kept");
    const moved = DEFAULT_APPS.map((entry) => (entry.app === "feed" ? { ...entry, place: "hidden" as const } : entry));
    expect(await desk.set(set({ apps: moved }), true)).toBe("kept");
    expect(live.kept?.apps).toEqual(moved);
  });

  it("may not add an addable app, even when the record is not yet kept", async () => {
    const { desk, live } = rig();
    expect(await desk.set(set({ apps: WITH_REMOTE }), true)).toBe("refused");
    expect(live.kept).toBeUndefined();
    expect(live.told).toEqual([]);
  });

  it("may keep an addable app that is listed, in another place", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WITH_REMOTE }), false);
    const hidden = WITH_REMOTE.map((entry) => (entry.app === "remote" ? { ...entry, place: "hidden" as const } : entry));
    expect(await desk.set(set({ apps: hidden }), true)).toBe("kept");
    expect(live.kept?.apps).toEqual(hidden);
  });

  it("may not set or clear the soul, whatever the record holds", async () => {
    const { desk, live } = rig();
    await desk.set(set({ soul: soul("gentle") }), false);
    expect(await desk.set(set({ soul: soul("blunt") }), true)).toBe("refused");
    expect(await desk.set(set({ soulOff: true }), true)).toBe("refused");
    expect(live.kept?.soul).toEqual(soul("gentle"));
  });

  it("is refused before anything is held when no keys are, and asks for none", async () => {
    const { desk, live } = rig();
    live.ready = false;
    expect(await desk.set(set({ apps: WITH_REMOTE }), true)).toBe("refused");
    expect(live.rekeys).toBe(0);
    live.ready = true;
    await desk.unlocked();
    expect(live.kept).toBeUndefined();
  });
});

describe("without keys", () => {
  it("holds the changes in memory in order, asks the devices for a session, writes nothing and tells nobody", async () => {
    const { desk, live } = rig();
    live.ready = false;
    expect(await desk.set(set({ saved: ["one"] }), false)).toBe("held");
    expect(await desk.set(set({ saved: ["two"], soul: soul("gentle") }), false)).toBe("held");
    expect(live.rekeys).toBe(2);
    expect(live.writes).toBe(0);
    expect(live.told).toEqual([]);
    expect(desk.record).toBeUndefined();
  });

  it("keeps what was held when keys come, in the order it came, telling each", async () => {
    const { desk, live } = rig();
    live.ready = false;
    await desk.set(set({ saved: ["one"] }), false);
    await desk.set(set({ saved: ["two"] }), false);
    await desk.set(set({ soul: soul("gentle") }), false);
    live.ready = true;
    await desk.unlocked();
    expect(live.kept).toMatchObject({ saved: ["two"], soul: soul("gentle") });
    expect(live.told.map((frame) => frame.saved)).toEqual([["one"], ["two"], ["two"]]);
    await desk.unlocked();
    expect(live.writes).toBe(3);
  });

  it("never builds on an empty record when a stored one can't be opened, and keeps the change for a session that can", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WITH_REMOTE, soul: soul("gentle") }), false);
    const stored = live.kept;
    live.locked = true;
    const fresh = new AppsDesk({
      store: {
        get: async () => {
          throw new SealedStoreLocked();
        },
        set: async () => {
          live.writes += 100;
        },
      },
      ready: () => true,
      now: () => 1,
      broadcast: (frame) => live.told.push(frame),
      rekey: () => {
        live.rekeys += 1;
      },
      failed: (error) => live.failures.push(error),
    });
    const writes = live.writes;
    expect(await fresh.set(set({ saved: ["one"] }), false)).toBe("held");
    expect(live.writes).toBe(writes);
    expect(live.kept).toBe(stored);
    expect(live.rekeys).toBe(1);
    expect(live.failures).toEqual([]);
  });

  it("holds no more than 32 changes, the newest kept", async () => {
    const { desk, live } = rig();
    live.ready = false;
    for (let n = 0; n < 40; n++) {
      await desk.set(set({ saved: [`skill-${n}`] }), false);
    }
    live.ready = true;
    await desk.unlocked();
    expect(live.writes).toBe(32);
    expect(live.kept?.saved).toEqual(["skill-39"]);
  });

  it("forgets what it held when the account's keys are erased", async () => {
    const { desk, live } = rig();
    live.ready = false;
    await desk.set(set({ saved: ["one"] }), false);
    desk.forget();
    live.ready = true;
    await desk.unlocked();
    expect(live.kept).toBeUndefined();
    expect(desk.record).toBeUndefined();
  });
});

describe("the log", () => {
  it("holds outcomes and counts, never an app, a skill, a soul or a personality", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WITH_REMOTE, saved: ["canary-skill"], soul: { ...soul("canary-soul"), before: "Canary personality text." } }), false);
    await desk.set(set({ apps: WITH_REMOTE }), true);
    live.ready = false;
    await desk.set(set({ saved: ["canary-held"] }), false);
    expect(live.logged).toEqual([
      { event: "apps.set", fields: { outcome: "kept", entries: 7, saved: 1 } },
      { event: "apps.set", fields: { outcome: "kept", entries: 7, saved: 0 } },
      { event: "apps.set", fields: { outcome: "held", entries: 0, saved: 1 } },
    ]);
    expect(JSON.stringify(live.logged)).not.toMatch(/canary|remote|sidebar|gentle/i);
  });
});

describe("the skills saved by default (client protocol, rule 839)", () => {
  const before = (saved: string[], seeded?: string[]): KeptApps => ({ v: 1, saved, ...(seeded === undefined ? {} : { seeded }), at: 5 });

  it("gives a record kept before the default existed the audit skill once, after what the person saved, and writes the marker", async () => {
    const { desk, live } = rig();
    live.kept = before(["book-a-flight"]);
    await desk.load();
    expect(desk.record?.saved).toEqual(["book-a-flight", "audit"]);
    expect(live.kept?.seeded).toEqual(["audit"]);
    expect(live.writes).toBe(1);
  });

  it("does not add it twice when the person had saved it already", async () => {
    const { desk, live } = rig();
    live.kept = before(["audit", "remind-me"]);
    await desk.load();
    expect(desk.record?.saved).toEqual(["audit", "remind-me"]);
    expect(live.kept?.seeded).toEqual(["audit"]);
  });

  it("leaves a record with the marker alone, so a person who removed it keeps it removed", async () => {
    const { desk, live } = rig();
    live.kept = before(["remind-me"], ["audit"]);
    await desk.load();
    expect(desk.record?.saved).toEqual(["remind-me"]);
    expect(live.writes).toBe(0);
  });

  it("builds a first change on the default, and marks the record it keeps", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WITH_REMOTE }), false);
    expect(live.kept?.saved).toEqual(["audit"]);
    expect(live.kept?.seeded).toEqual(["audit"]);
  });

  it("keeps a first change that removes it removed, and never gives it back on a later read", async () => {
    const { desk, live } = rig();
    await desk.set(set({ saved: [] }), false);
    expect(live.kept?.saved).toEqual([]);
    const again = rig();
    again.live.kept = live.kept;
    await again.desk.load();
    expect(again.desk.record?.saved).toEqual([]);
    await again.desk.set(set({ apps: WITH_REMOTE }), false);
    expect(again.live.kept?.saved).toEqual([]);
  });

  it("does not give a full list more than the 100 allow", async () => {
    const { desk, live } = rig();
    live.kept = before(Array.from({ length: 100 }, (_, n) => `skill-${n}`));
    await desk.load();
    expect(desk.record?.saved).toHaveLength(100);
  });
});

describe("a change from a connection below 232, which was sent the docked apps past the fifth as sidebar (client protocol, rule 837)", () => {
  const docked: AppEntry[] = [
    ...DEFAULT_APPS.map((entry) => (entry.app === "mepedia" ? { ...entry, place: "tab" as const } : entry)),
    { app: "remote", place: "tab" },
  ];
  const tabIds = (apps: readonly AppEntry[] | undefined) => (apps ?? []).filter((entry) => entry.place === "tab").map((entry) => entry.app);

  it("keeps them docked when it lists them as sidebar, and keeps a connection at 232 or more as it wrote", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: docked }), false);
    expect(desk.record?.apps).toEqual(docked);
    expect(live.toldOlder.at(-1)?.apps).toEqual(cappedApps(docked));
    await desk.set(set({ apps: cappedApps(docked), saved: ["gentle"] }), false, true);
    expect(live.kept?.apps).toEqual(docked);
    expect(live.told.at(-1)).toMatchObject({ apps: docked, saved: ["gentle"] });
    expect(live.toldOlder.at(-1)).toMatchObject({ apps: cappedApps(docked), saved: ["gentle"] });
    // a connection that takes more is believed: it moved Mepedia and Remote out of the rail
    await desk.set(set({ apps: cappedApps(docked) }), false);
    expect(live.kept?.apps).toEqual(cappedApps(docked));
    expect(live.kept?.pastBar).toBeUndefined();
  });

  it("is merged when it was held for keys, not as written", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: docked }), false);
    live.ready = false;
    expect(await desk.set(set({ apps: cappedApps(docked) }), false, true)).toBe("held");
    live.ready = true;
    await desk.unlocked();
    expect(live.kept?.apps).toEqual(docked);
  });

  it("changes nothing of a record that docks no more than five", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: WITH_REMOTE }), false);
    await desk.set(set({ apps: DEFAULT_APPS.map((entry) => (entry.app === "feed" ? { ...entry, place: "sidebar" as const } : entry)) }), false, true);
    expect(live.kept?.apps?.find((entry) => entry.app === "feed")?.place).toBe("sidebar");
    expect(live.kept?.pastBar).toBeUndefined();
  });

  it("is shown what it sent when it unpins one of its five, and sending the same list again, as its client does until it is, changes nothing", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: docked, saved: ["gentle"] }), false);
    expect(live.kept?.pastBar).toEqual(["mepedia", "remote"]);
    // the phone unpins Ideas: four docked, the freed place stays empty in what it is shown
    const sent = cappedApps(docked)
      .filter((entry) => entry.app !== "ideas")
      .concat({ app: "ideas", place: "sidebar" });
    await desk.set(set({ apps: sent, saved: ["gentle"] }), false, true);
    expect(live.toldOlder.at(-1)?.apps).toEqual(sent);
    const settled = structuredClone(live.kept);
    expect(tabIds(settled?.apps)).toEqual(["chat", "feed", "tasks", "library", "mepedia", "remote"]);
    for (let again = 0; again < 4; again += 1) {
      // the resend after a sync carries the saved skills it last saw, which must not overwrite what another device saved meanwhile
      await desk.set(set({ apps: sent }), false, true);
      expect(live.toldOlder.at(-1)?.apps).toEqual(sent);
      expect({ ...live.kept, at: 0 }).toEqual({ ...settled, at: 0 });
    }
    await desk.set(set({ saved: ["gentle", "from-another-device"] }), false);
    await desk.set(set({ apps: sent }), false, true);
    expect(live.kept?.saved).toEqual(["gentle", "from-another-device"]);
    // a device at 232 or more that docks again is believed, and the marker is the docked apps past its fifth
    const more: AppEntry[] = [...(live.kept?.apps ?? []), { app: "notes", place: "tab" }];
    await desk.set(set({ apps: more }), false);
    expect(live.kept?.pastBar).toEqual(["remote", "notes"]);
    expect(live.toldOlder.at(-1)?.apps).toEqual(cappedApps(more));
    expect(tabIds(live.toldOlder.at(-1)?.apps)).toEqual(["chat", "feed", "tasks", "library", "mepedia"]);
  });

  it("leaves the marker to a change that leaves the apps out and to the server's own removal of an app, and tells the connection the view each time", async () => {
    const { desk, live } = rig();
    await desk.set(set({ apps: docked }), false);
    await desk.set(set({ saved: ["gentle"] }), false);
    expect(live.kept?.pastBar).toEqual(["mepedia", "remote"]);
    expect(olderView(live.kept?.apps ?? [], live.kept?.pastBar)).toEqual(live.toldOlder.at(-1)?.apps);
    // the server removes Feed, which docks nothing: what the older connection is shown loses Feed, and Mepedia does not move up from the sixth place
    expect(await desk.change({ apps: docked.filter((entry) => entry.app !== "feed") })).toBe(true);
    expect(live.kept?.pastBar).toEqual(["mepedia", "remote"]);
    expect(tabIds(live.toldOlder.at(-1)?.apps)).toEqual(["chat", "ideas", "tasks", "library"]);
    expect(tabIds(live.told.at(-1)?.apps)).toEqual(["chat", "ideas", "tasks", "library", "mepedia", "remote"]);
  });

  it("tells a sync the view of the connection's own minor", async () => {
    const { desk } = rig();
    await desk.set(set({ apps: docked }), false);
    expect(desk.syncFrame(DOCK_MINOR - 1, 85)?.apps).toEqual(cappedApps(docked));
    expect(desk.syncFrame(DOCK_MINOR, 85)?.apps).toEqual(docked);
    expect(desk.syncFrame(84, 85)).toBeUndefined();
    const sent = cappedApps(docked).map((entry) => (entry.app === "ideas" ? { ...entry, place: "sidebar" as const } : entry));
    await desk.set(set({ apps: sent }), false, true);
    expect(desk.syncFrame(DOCK_MINOR - 1, 85)?.apps).toEqual(sent);
  });
});
