// The person's apps, saved skills and soul (client protocol, rules 836 to 842) and the routine's skills (rule 841), past what the vectors say: the frames'
// limits, who may send them, what an older connection is told, the merge of a change, and a device's change sent until the server shows it.

import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  ADDABLE_APPS,
  APPS_MINOR,
  type AppEntry,
  addsOrChangesSoul,
  applyChange,
  appsProblem,
  BAR_TABS,
  BUILT_IN_APPS,
  cappedApps,
  DEFAULT_APPS,
  DEFAULT_SAVED_SKILLS,
  DOCK_MINOR,
  emptyAppsRecord,
  HUB_SHOWN_MINOR,
  HUB_SPEND_MINOR,
  HUB_STATUS_MINOR,
  keepDocked,
  keptAppsSchema,
  MAX_HUB_SAYS,
  olderView,
  pastBarOf,
  placeAdded,
  readKeptApps,
  readRecord,
  sameRecord,
} from "./apps.ts";
import { CAPS } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, clientFrameSchema, forMinor, frameMinor, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema, typeMinors } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 23, 12, 0, 0);
const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const record = (extra: Partial<{ apps: AppEntry[] }> = {}) => ({
  type: "apps" as const,
  apps: DEFAULT_APPS.map((entry) => ({ ...entry })),
  saved: [],
  at: AT,
  ...extra,
});

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(minor = APPS_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, APPS_MINOR));
  }
  return chat;
}

describe("the frames of 1.85 that hold the record", () => {
  it("are of minor 85, which the session and the codec carry", () => {
    expect(typeMinors.get("apps_set")).toBe(APPS_MINOR);
    expect(typeMinors.get("apps")).toBe(APPS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(APPS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(APPS_MINOR);
  });

  it("take an apps_set with at least one member, and a soul or no soul but never both", () => {
    const accepts = (frame: object) => clientFrameSchema.safeParse({ type: "apps_set", ...frame }).success;
    expect(accepts({})).toBe(false);
    expect(accepts({ saved: [] })).toBe(true);
    expect(accepts({ soulOff: true })).toBe(true);
    expect(accepts({ soul: { entry: "gentle", hash: HASH } })).toBe(true);
    expect(accepts({ soul: { entry: "gentle", hash: HASH, before: "Warm." }, soulOff: true })).toBe(false);
    expect(accepts({ soul: { entry: "gentle", hash: "A".repeat(64) } })).toBe(false);
    expect(accepts({ soul: { entry: "gentle", hash: HASH, extra: 1 } })).toBe(false);
  });

  it("hold the apps spec's rule 4, items 1 to 3, and nothing that depends on a build", () => {
    const accepts = (apps: AppEntry[]) => clientFrameSchema.safeParse({ type: "apps_set", apps }).success;
    expect(accepts([{ app: "chat", place: "tab" }])).toBe(true);
    expect(
      accepts([
        { app: "chat", place: "tab" },
        { app: "remote", place: "hidden" },
      ]),
    ).toBe(true);
    // a built-in app missing is the client's to put right (rule 7), not the server's to refuse
    expect(
      accepts([
        { app: "chat", place: "tab" },
        { app: "tasks", place: "tab" },
      ]),
    ).toBe(true);
    expect(accepts([])).toBe(false);
    expect(
      accepts([
        { app: "tasks", place: "tab" },
        { app: "chat", place: "tab" },
      ]),
    ).toBe(false);
    expect(accepts([{ app: "chat", place: "sidebar" }])).toBe(false);
    expect(
      accepts([
        { app: "chat", place: "tab" },
        { app: "chat", place: "tab" },
      ]),
    ).toBe(false);
    const six = ["chat", "tasks", "feed", "ideas", "mepedia", "library"].map((app) => ({ app, place: "tab" as const }));
    // the record holds as many docked apps as the person put there: a wide window's rail draws more than a phone's bar, so no number of tabs is refused
    expect(accepts(six)).toBe(true);
    expect(accepts(six.map((entry, index) => (index === 5 ? { ...entry, place: "hidden" as const } : entry)))).toBe(true);
    expect(
      accepts([
        { app: "chat", place: "tab" },
        { app: "Remote", place: "tab" },
      ]),
    ).toBe(false);
    expect(
      accepts([
        { app: "chat", place: "tab" },
        { app: "a".repeat(25), place: "tab" },
      ]),
    ).toBe(false);
    expect(
      accepts([
        { app: "chat", place: "tab" },
        { app: "tasks", place: "elsewhere" as never },
      ]),
    ).toBe(false);
    const many = [{ app: "chat", place: "tab" as const }, ...Array.from({ length: 32 }, (_, index) => ({ app: `app-${index}`, place: "hidden" as const }))];
    expect(accepts(many)).toBe(false);
    expect(accepts(many.slice(0, 32))).toBe(true);
  });

  it("limit the saved skills to 100 names of 1 to 48, none twice", () => {
    const accepts = (saved: string[]) => clientFrameSchema.safeParse({ type: "apps_set", saved }).success;
    expect(accepts(Array.from({ length: 100 }, (_, index) => `skill-${index}`))).toBe(true);
    expect(accepts(Array.from({ length: 101 }, (_, index) => `skill-${index}`))).toBe(false);
    expect(accepts(["a", "a"])).toBe(false);
    expect(accepts(["x".repeat(49)])).toBe(false);
    expect(accepts(["Not A Name"])).toBe(false);
  });

  it("have the server's record say the saved skills always, and the apps and soul when set", () => {
    expect(serverFrameSchema.safeParse(record()).success).toBe(true);
    expect(serverFrameSchema.safeParse({ type: "apps", saved: ["gentle"], at: AT }).success).toBe(true);
    expect(serverFrameSchema.safeParse({ type: "apps", at: AT }).success).toBe(false);
    expect(serverFrameSchema.safeParse({ ...record(), soul: { entry: "gentle", hash: HASH } }).success).toBe(true);
  });
});

describe("who sends the record, and who is told", () => {
  const connection = { role: "client" as const, minor: APPS_MINOR };
  const wire = (frame: object) => JSON.stringify({ v: 1, ...frame });

  it("takes an apps_set from a connection of 85, and refuses it as unknown below", () => {
    const text = wire({ type: "apps_set", saved: ["gentle"] });
    expect(receiveClientFrame("open", text, connection).ok).toBe(true);
    const old = receiveClientFrame("open", text, { role: "client", minor: APPS_MINOR - 1 });
    expect(old).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  it("refuses a companion's change of the soul, and takes its other changes to the record", () => {
    const companion = { role: "companion" as const, minor: APPS_MINOR };
    const soul = receiveClientFrame("open", wire({ type: "apps_set", soul: { entry: "gentle", hash: HASH } }), companion);
    expect(soul).toMatchObject({ ok: false, code: "device_required" });
    const off = receiveClientFrame("open", wire({ type: "apps_set", soulOff: true }), companion);
    expect(off).toMatchObject({ ok: false, code: "device_required" });
    expect(receiveClientFrame("open", wire({ type: "apps_set", saved: ["gentle"] }), companion).ok).toBe(true);
  });

  it("takes `shown` from a connection of 225 or more and refuses the frame from one below, and refuses a companion's, whatever the record holds", () => {
    const text = wire({ type: "apps_set", apps: [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" }], shown: { "meeting-notes": HASH } });
    expect(frameMinor(JSON.parse(text))).toBe(HUB_SHOWN_MINOR);
    expect(receiveClientFrame("open", text, { role: "client", minor: HUB_SHOWN_MINOR }).ok).toBe(true);
    expect(receiveClientFrame("open", text, { role: "client", minor: HUB_SHOWN_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", text, { role: "companion", minor: HUB_SHOWN_MINOR })).toMatchObject({ ok: false, code: "device_required" });
  });

  it("tells a connection below 85 neither the record nor a routine card that names skills", () => {
    expect(frameMinor(record())).toBe(APPS_MINOR);
    expect(() => encodeServerFrame(record(), APPS_MINOR - 1)).toThrow();
    const card = {
      type: "card" as const,
      cardId: "card-1",
      kind: "routine" as const,
      state: "open" as const,
      schedule: { tz: "UTC", at: [60] },
      scopes: ["core" as const],
      expires: AT,
    };
    expect(frameMinor(card)).toBeLessThan(APPS_MINOR);
    const skilled = { ...card, skills: [{ name: "gentle", hash: HASH }] };
    expect(frameMinor(skilled)).toBe(APPS_MINOR);
    expect(() => encodeServerFrame(skilled, APPS_MINOR - 1)).toThrow();
    expect(encodeServerFrame(skilled, APPS_MINOR)).toContain('"skills"');
  });

  it("lists a routine's skills only to a connection of 85 or more", () => {
    const routines: ServerFrame = {
      type: "routines",
      routines: [
        {
          routine: "r".repeat(22),
          schedule: { tz: "UTC", at: [60] },
          scopes: [{ scope: "core", epoch: 1 }],
          root: "a".repeat(43),
          intent: "a".repeat(43),
          exp: AT,
          state: "active",
          skills: [{ name: "gentle", hash: HASH }],
        },
      ],
    } as ServerFrame;
    expect(encodeServerFrame(routines, APPS_MINOR)).toContain('"skills"');
    expect(encodeServerFrame(routines, APPS_MINOR - 1)).not.toContain('"skills"');
    expect(JSON.stringify(forMinor(routines, APPS_MINOR - 1))).not.toContain("skills");
  });

  it("limits a routine's skills to 8, none repeated by hash", () => {
    const base = { type: "routines", routines: [] };
    expect(serverFrameSchema.safeParse(base).success).toBe(true);
    const card = (skills: { name: string; hash: string }[]) =>
      serverFrameSchema.safeParse({
        type: "card",
        cardId: "c",
        kind: "routine",
        state: "open",
        schedule: { tz: "UTC", at: [60] },
        scopes: ["core"],
        expires: AT,
        skills,
      }).success;
    const skill = (index: number) => ({ name: `skill-${index}`, hash: index.toString(16).padStart(64, "0") });
    expect(card([skill(1)])).toBe(true);
    expect(card(Array.from({ length: 8 }, (_, index) => skill(index)))).toBe(true);
    expect(card(Array.from({ length: 9 }, (_, index) => skill(index)))).toBe(false);
    expect(card([])).toBe(false);
    expect(card([skill(1), { name: "other", hash: skill(1).hash }])).toBe(false);
  });
});

const NOT_OFFERED = { offered: false };

describe("the record's own rules", () => {
  it("applies a change member by member, the last winning", () => {
    const held = { apps: [{ app: "chat", place: "tab" as const }], saved: ["a"], soul: { entry: "gentle", hash: HASH } };
    expect(applyChange(held, { saved: ["b", "a"] })).toEqual({ apps: held.apps, saved: ["b", "a"], soul: held.soul });
    expect(applyChange(held, { soulOff: true })).toEqual({ apps: held.apps, saved: ["a"] });
    expect(applyChange(held, { soul: { entry: "brisk", hash: OTHER } }).soul).toEqual({ entry: "brisk", hash: OTHER });
    expect(applyChange(emptyAppsRecord(), { saved: [] })).toEqual({ saved: [] });
    expect(sameRecord(held, applyChange(held, {}))).toBe(true);
    expect(sameRecord(held, applyChange(held, { saved: [] }))).toBe(false);
  });

  it("calls a companion's change an add only when it lists an app the record did not, bar the built-in ones", () => {
    const held = { apps: [...DEFAULT_APPS], saved: [] };
    expect(addsOrChangesSoul({ apps: [...DEFAULT_APPS].reverse().map((entry) => ({ ...entry })) }, held, NOT_OFFERED)).toBe(false);
    expect(addsOrChangesSoul({ apps: [...DEFAULT_APPS, { app: "remote", place: "tab" }] }, held, NOT_OFFERED)).toBe(true);
    expect(
      addsOrChangesSoul(
        { apps: [...DEFAULT_APPS, { app: "remote", place: "hidden" }] },
        { ...held, apps: [...DEFAULT_APPS, { app: "remote", place: "tab" }] },
        NOT_OFFERED,
      ),
    ).toBe(false);
    expect(addsOrChangesSoul({ apps: [...DEFAULT_APPS, { app: "remote", place: "hidden" }] }, undefined, NOT_OFFERED)).toBe(true);
    expect(addsOrChangesSoul({ soulOff: true }, held, NOT_OFFERED)).toBe(true);
    expect(addsOrChangesSoul({ saved: ["a"] }, undefined, NOT_OFFERED)).toBe(false);
  });

  it("lets a companion that was told companion_offered_apps add Music and nothing else (rules 253 and 836)", () => {
    const held = { apps: [...DEFAULT_APPS], saved: [] };
    const music = { apps: [...DEFAULT_APPS, { app: "music", place: "tab" as const }] };
    expect(addsOrChangesSoul(music, held, { offered: true })).toBe(false);
    expect(addsOrChangesSoul(music, held, NOT_OFFERED)).toBe(true);
    expect(addsOrChangesSoul({ apps: [...DEFAULT_APPS, { app: "remote", place: "tab" }] }, held, { offered: true })).toBe(true);
    expect(addsOrChangesSoul({ apps: [...DEFAULT_APPS, { app: "some-hub-app", place: "tab" }] }, held, { offered: true })).toBe(true);
    expect(addsOrChangesSoul({ ...music, shown: { music: HASH } }, held, { offered: true })).toBe(true);
    expect(addsOrChangesSoul({ soul: { entry: "brisk", hash: HASH } }, held, { offered: true })).toBe(true);
    expect(addsOrChangesSoul({ soulOff: true }, held, { offered: true })).toBe(true);
  });

  it("puts the apps in the registry's two lists, the built-in ones and the one addable", () => {
    expect([...BUILT_IN_APPS, ...ADDABLE_APPS]).toEqual(["chat", "ideas", "feed", "tasks", "library", "mepedia", "remote"]);
    expect(appsProblem(DEFAULT_APPS)).toBeUndefined();
  });

  it("adds an app as a tab after the last tab, or as a sidebar app at the end when the bar is full", () => {
    expect(
      placeAdded(
        DEFAULT_APPS.map((entry) => (entry.app === "library" ? { ...entry, place: "hidden" as const } : entry)),
        "remote",
      ).map((entry) => entry.app),
    ).toEqual(["chat", "ideas", "feed", "tasks", "remote", "library", "mepedia"]);
    expect(placeAdded(DEFAULT_APPS, "remote").at(-1)).toEqual({ app: "remote", place: "sidebar" });
  });

  it("reads a record as a client does: the default with none, a missing built-in app at its place's end, an unknown id kept", () => {
    const shipped = [
      ...BUILT_IN_APPS.map((id) => ({ id, kind: "built-in" as const, place: DEFAULT_APPS.find((entry) => entry.app === id)?.place ?? ("tab" as const) })),
    ];
    expect(readRecord(undefined, shipped)).toEqual(DEFAULT_APPS);
    const older: AppEntry[] = [
      { app: "chat", place: "tab" },
      { app: "tasks", place: "tab" },
      { app: "recorder", place: "sidebar" },
    ];
    expect(readRecord(older, shipped).map((entry) => `${entry.app}:${entry.place}`)).toEqual([
      "chat:tab",
      "tasks:tab",
      "ideas:tab",
      "feed:tab",
      "library:tab",
      "recorder:sidebar",
      "mepedia:sidebar",
    ]);
    // a record whose tab bar is already full sends a missing tab app to the sidebar rather than break rule 4
    const full: AppEntry[] = ["chat", "ideas", "feed", "tasks", "mepedia"].map((app) => ({ app, place: "tab" as const }));
    expect(readRecord(full, shipped).find((entry) => entry.app === "library")?.place).toBe("sidebar");
    expect(readRecord([], shipped)[0]).toEqual({ app: "chat", place: "tab" });
  });
});

describe("a device's change to the record", () => {
  it("is sent at once, again after a sync that does not show it, and not once the server shows it", () => {
    const chat = opened();
    const step = chat.setApps({ saved: ["gentle"] });
    expect(sent(step)).toEqual([{ type: "apps_set", saved: ["gentle"] }]);
    // a later sync that shows an older record sends it again
    const resent = chat.received(encodeServerFrame({ type: "pong" } as ServerFrame, APPS_MINOR));
    expect(resent.frames).toEqual([]);
    chat.connected();
    chat.received(encodeServerFrame({ type: "welcome", minor: APPS_MINOR, latestSeq: 0, serverMinor: APPS_MINOR } as ServerFrame, APPS_MINOR));
    chat.received(encodeServerFrame(record(), APPS_MINOR));
    const after = chat.received(encodeServerFrame({ type: "pong" } as ServerFrame, APPS_MINOR));
    expect(sent(after)).toEqual([{ type: "apps_set", saved: ["gentle"] }]);
    // the server shows it: nothing more is sent
    const shown = chat.received(encodeServerFrame(record({ saved: ["gentle"] } as never), APPS_MINOR));
    expect(shown.events).toEqual([{ kind: "apps", apps: expect.objectContaining({ saved: ["gentle"] }) }]);
    expect(chat.appsRecord?.saved).toEqual(["gentle"]);
  });

  it("keeps a change made below 85 and refuses one the server would", () => {
    const old = opened(APPS_MINOR - 1);
    expect(old.takesApps).toBe(false);
    expect(old.setApps({ saved: ["gentle"] }).frames).toEqual([]);
    const refused = opened().setApps({ apps: [{ app: "tasks", place: "tab" }] });
    expect(refused.events).toContainEqual({ kind: "not_sent", problem: "malformed" });
    expect(refused.frames).toEqual([]);
  });

  it("shows at once what the person changed, over what the server last said, until the server shows it", () => {
    const chat = opened();
    expect(chat.appsView).toBeUndefined();
    chat.setApps({ saved: ["gentle"] });
    expect(chat.appsView).toEqual({ saved: ["gentle"] });
    chat.received(encodeServerFrame(record({ saved: ["other"] } as never), APPS_MINOR));
    // the server's word without this device's change yet shown: the change stays over it
    expect(chat.appsView).toMatchObject({ saved: ["gentle"], apps: DEFAULT_APPS });
    chat.received(encodeServerFrame(record({ saved: ["gentle"] } as never), APPS_MINOR));
    expect(chat.appsView).toMatchObject({ saved: ["gentle"], apps: DEFAULT_APPS });
    chat.setApps({ apps: DEFAULT_APPS.map((entry) => (entry.app === "feed" ? { ...entry, place: "hidden" as const } : entry)) });
    expect(chat.appsView?.apps?.find((entry) => entry.app === "feed")?.place).toBe("hidden");
  });

  it("merges changes made before the server answers: each member replaces, and a soul and its removal replace each other", () => {
    const chat = opened();
    chat.setApps({ saved: ["a"] });
    chat.setApps({ soul: { entry: "gentle", hash: HASH } });
    const step = chat.setApps({ soulOff: true });
    expect(sent(step)).toEqual([{ type: "apps_set", saved: ["a"], soulOff: true }]);
    expect(sent(chat.setApps({ soul: { entry: "brisk", hash: OTHER, before: "Warm." } }))).toEqual([
      { type: "apps_set", saved: ["a"], soul: { entry: "brisk", hash: OTHER, before: "Warm." } },
    ]);
  });
});

describe("the manifest a person was shown when adding a Hub tool app (the apps spec, rule 21)", () => {
  const With = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
  const frame = (patch: Record<string, unknown>) => clientFrameSchema.safeParse({ type: "apps_set", ...patch }).success;

  it("goes with the apps it is for: a hash for each listed app, never for one the change does not list or one that is not a hash", () => {
    expect(frame({ apps: With, shown: { "meeting-notes": HASH } })).toBe(true);
    expect(frame({ apps: DEFAULT_APPS, shown: { "meeting-notes": HASH } })).toBe(false);
    expect(frame({ shown: { "meeting-notes": HASH } })).toBe(false);
    expect(frame({ apps: With, shown: { "meeting-notes": "not a hash" } })).toBe(false);
  });

  it("is sent only to a server that takes it: below its minor the change goes without it, kept for a connection that does", () => {
    const old = opened(HUB_SHOWN_MINOR - 1);
    expect(sent(old.setApps({ apps: With, shown: { "meeting-notes": HASH } }))).toEqual([{ type: "apps_set", apps: With }]);
    // after any sync that doesn't show it, it goes again, still without `shown`, so one add can't make every later change be refused
    old.connected();
    old.received(encodeServerFrame({ type: "welcome", minor: HUB_SHOWN_MINOR - 1, latestSeq: 0, serverMinor: HUB_SHOWN_MINOR - 1 } as ServerFrame, APPS_MINOR));
    old.received(encodeServerFrame(record(), APPS_MINOR));
    expect(sent(old.received(encodeServerFrame({ type: "pong" } as ServerFrame, APPS_MINOR)))).toEqual([{ type: "apps_set", apps: With }]);
    expect(sent(opened(HUB_SHOWN_MINOR).setApps({ apps: With, shown: { "meeting-notes": HASH } }))).toEqual([
      { type: "apps_set", apps: With, shown: { "meeting-notes": HASH } },
    ]);
  });

  it("is sent with the add and again with it until the server shows the record, then forgotten", () => {
    const chat = opened(HUB_SHOWN_MINOR);
    expect(sent(chat.setApps({ apps: With, shown: { "meeting-notes": HASH } }))).toEqual([{ type: "apps_set", apps: With, shown: { "meeting-notes": HASH } }]);
    // a change made meanwhile to something else keeps it
    expect(sent(chat.setApps({ saved: ["a"] }))).toEqual([{ type: "apps_set", apps: With, saved: ["a"], shown: { "meeting-notes": HASH } }]);
    // an app taken out again before the server answers takes what was shown with it, so the frame stays well formed
    expect(sent(chat.setApps({ apps: DEFAULT_APPS }))).toEqual([{ type: "apps_set", apps: DEFAULT_APPS, saved: ["a"] }]);
  });
});

describe("how each Hub tool app stands (the client protocol, rule 837)", () => {
  const With = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
  const standing = (state: string) => ({ "meeting-notes": { state, manifest: HASH } });
  const told = (hub: object) => ({ ...record({ apps: With }), hub }) as ServerFrame;

  it("is a state and the manifest hash for an app, and nothing else", () => {
    const reads = (hub: object) => serverFrameSchema.safeParse(told(hub)).success;
    for (const state of ["running", "held", "failing", "off"]) {
      expect(reads(standing(state))).toBe(true);
    }
    expect(reads(standing("gone"))).toBe(false);
    expect(reads({ "meeting-notes": { state: "held" } })).toBe(false);
    expect(reads({ "meeting-notes": { state: "held", manifest: "not a hash" } })).toBe(false);
    expect(reads({ "meeting-notes": { state: "held", manifest: HASH, extra: 1 } })).toBe(false);
  });

  it("is left out of the record for a connection below the minor that added it, and kept for one at it", () => {
    const frame = told(standing("held"));
    expect(encodeServerFrame(frame, HUB_STATUS_MINOR)).toContain('"hub"');
    expect(encodeServerFrame(frame, HUB_STATUS_MINOR - 1)).not.toContain('"hub"');
    expect(encodeServerFrame(frame, HUB_STATUS_MINOR - 1)).toContain('"meeting-notes"');
  });

  it("is held by the session as it comes, and a change to it alone is told as a change of the record", () => {
    const chat = opened(HUB_STATUS_MINOR);
    expect(chat.hubStatus).toBeUndefined();
    const first = chat.received(encodeServerFrame(told(standing("held")), HUB_STATUS_MINOR));
    expect(chat.hubStatus).toEqual(standing("held"));
    expect(first.events.filter((event) => event.kind === "apps")).toHaveLength(1);
    // the same record with only the standing moved is news to a screen that shows it
    const again = chat.received(encodeServerFrame(told(standing("running")), HUB_STATUS_MINOR));
    expect(chat.hubStatus).toEqual(standing("running"));
    expect(again.events.filter((event) => event.kind === "apps")).toHaveLength(1);
    const same = chat.received(encodeServerFrame(told(standing("running")), HUB_STATUS_MINOR));
    expect(same.events.filter((event) => event.kind === "apps")).toHaveLength(0);
  });

  it("is updated with the add sent again: the apps as they stand and the hash of the manifest the page shows", () => {
    const chat = opened(HUB_STATUS_MINOR);
    chat.received(encodeServerFrame(told(standing("held")), HUB_STATUS_MINOR));
    expect(sent(chat.setApps({ apps: With, shown: { "meeting-notes": OTHER } }))).toEqual([
      { type: "apps_set", apps: With, shown: { "meeting-notes": OTHER } },
    ]);
  });
});

describe("the skills a record starts with saved (rule 839)", () => {
  it("starts a new record with the audit skill saved, a copy each time", () => {
    expect(emptyAppsRecord().saved).toEqual(["audit"]);
    expect(DEFAULT_SAVED_SKILLS).toEqual(["audit"]);
    expect(emptyAppsRecord().saved).not.toBe(emptyAppsRecord().saved);
  });

  it("keeps a first change that takes it out, and one that adds to it", () => {
    expect(applyChange(emptyAppsRecord(), { saved: [] }).saved).toEqual([]);
    expect(applyChange(emptyAppsRecord(), { apps: [...DEFAULT_APPS] }).saved).toEqual(["audit"]);
  });
});

describe("what a Hub tool app's AI calls cost, on its standing (the client protocol, rule 837)", () => {
  const With = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
  const costing = (sparks: object) => ({ "meeting-notes": { state: "running", manifest: HASH, sparks } });
  const told = (hub: object) => ({ ...record({ apps: With }), hub }) as ServerFrame;

  it("is whole Sparks today and in the week, and nothing else", () => {
    const reads = (sparks: object) => serverFrameSchema.safeParse(told(costing(sparks))).success;
    expect(reads({ today: 0, week: 0 })).toBe(true);
    expect(reads({ today: 12, week: 340 })).toBe(true);
    expect(reads({ today: 1.5, week: 3 })).toBe(false);
    expect(reads({ today: -1, week: 3 })).toBe(false);
    expect(reads({ today: 1 })).toBe(false);
    expect(reads({ today: 1, week: 2, month: 3 })).toBe(false);
  });

  it("is left out of each entry for a connection below the minor that added it, and kept for one at it", () => {
    const frame = told(costing({ today: 12, week: 340 }));
    expect(encodeServerFrame(frame, HUB_SPEND_MINOR)).toContain('"sparks"');
    const below = encodeServerFrame(frame, HUB_SPEND_MINOR - 1);
    expect(below).not.toContain('"sparks"');
    expect(JSON.parse(below)).toMatchObject({ hub: { "meeting-notes": { state: "running", manifest: HASH } } });
    expect(encodeServerFrame(frame, HUB_STATUS_MINOR - 1)).not.toContain('"hub"');
  });

  it("is held by the session, and a change of the cost alone is told as a change of the record", () => {
    const chat = opened(HUB_SPEND_MINOR);
    chat.received(encodeServerFrame(told(costing({ today: 1, week: 1 })), HUB_SPEND_MINOR));
    expect(chat.hubStatus).toEqual(costing({ today: 1, week: 1 }));
    const again = chat.received(encodeServerFrame(told(costing({ today: 2, week: 2 })), HUB_SPEND_MINOR));
    expect(again.events.filter((event) => event.kind === "apps")).toHaveLength(1);
  });
});

describe("what a Hub tool app says and when it stands paused (the client protocol, rule 837, capability hub_says)", () => {
  const With = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
  const told = (hub: object) => ({ ...record({ apps: With }), hub }) as ServerFrame;
  const entry = (extra: object) => ({ "meeting-notes": { state: "running", manifest: HASH, sparks: { today: 3, week: 9 }, ...extra } });
  const speaking = { minor: HUB_SPEND_MINOR, caps: new Set(["hub_says"]) };
  const silent = { minor: HUB_SPEND_MINOR, caps: new Set<string>() };
  const hubOf = (wire: string) => (JSON.parse(wire) as { hub: Record<string, Record<string, unknown>> }).hub["meeting-notes"];

  it("is a name of its own, advertised, and takes no minor", () => {
    const named: { readonly what?: string; readonly minor?: number } = CAPS.hub_says;
    expect(named.minor).toBeUndefined();
    expect(named.what).toMatch(/paused/u);
  });

  it("caps.hub_says-schema: paused is a state and says is 1 to 80 code points of well formed text, nothing else", () => {
    const reads = (extra: object) => serverFrameSchema.safeParse(told(entry(extra))).success;
    expect(reads({ state: "paused" })).toBe(true);
    expect(reads({ says: "Checked 3 feeds" })).toBe(true);
    expect(reads({ says: "😀".repeat(MAX_HUB_SAYS) })).toBe(true);
    expect(reads({ says: "😀".repeat(MAX_HUB_SAYS + 1) })).toBe(false);
    expect(reads({ says: "" })).toBe(false);
    expect(reads({ says: "bad \ud800 text" })).toBe(false);
    expect(reads({ says: 4 })).toBe(false);
  });

  it("caps.hub_says-lowered: a connection without the capability gets no says and paused as running, one with it gets both", () => {
    const frame = told(entry({ state: "paused", says: "Waiting for notes" }));
    const lowered = hubOf(encodeServerFrame(frame, silent));
    expect(lowered).toEqual({ state: "running", manifest: HASH, sparks: { today: 3, week: 9 } });
    expect(hubOf(encodeServerFrame(frame, HUB_SPEND_MINOR))).toEqual(lowered);
    expect(hubOf(encodeServerFrame(frame, speaking))).toMatchObject({ state: "paused", says: "Waiting for notes" });
    // A state that the older schema knows is not touched, and an entry with no words stays as it is.
    expect(hubOf(encodeServerFrame(told(entry({ state: "failing" })), silent))).toMatchObject({ state: "failing" });
    expect(hubOf(encodeServerFrame(told(entry({ state: "held", says: "x" })), silent))).toEqual({
      state: "held",
      manifest: HASH,
      sparks: { today: 3, week: 9 },
    });
    // What the lowering leaves is read by the schema of a connection that never heard of either.
    const older = z.strictObject({
      state: z.enum(["running", "held", "failing", "off"]),
      manifest: z.string(),
      sparks: z.object({ today: z.number(), week: z.number() }),
    });
    expect(older.safeParse(lowered).success).toBe(true);
  });

  it("is held by the session as it comes, and a change of the words alone is told as a change of the record", () => {
    const chat = opened(HUB_SPEND_MINOR);
    chat.received(encodeServerFrame(told(entry({ says: "one" })), speaking));
    expect(chat.hubStatus).toEqual(entry({ says: "one" }));
    const again = chat.received(encodeServerFrame(told(entry({ says: "two" })), speaking));
    expect(again.events.filter((event) => event.kind === "apps")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// More than five docked apps (rules 836 and 837, `DOCK_MINOR`)

const APP_IDS = ["chat", "tasks", "feed", "ideas", "mepedia", "remote", "drive", "notes", "library"];
/** The record a wide window docked: eight `tab` entries, the Library below them. */
const DOCKED: AppEntry[] = APP_IDS.map((app, index) => ({ app, place: index < 8 ? ("tab" as const) : ("sidebar" as const) }));
const places = (apps: readonly AppEntry[]) => apps.map((entry) => `${entry.app}:${entry.place}`);

/** The `apps` list as every client built before `DOCK_MINOR` reads it: chat first and a tab, at most five tabs, no id twice (the schema this change replaced). */
const legacyApps = z
  .array(z.strictObject({ app: z.string().min(1).max(24), place: z.enum(["tab", "sidebar", "hidden"]) }))
  .min(1)
  .max(32)
  .refine(
    (apps) =>
      apps[0]?.app === "chat" &&
      apps[0].place === "tab" &&
      new Set(apps.map((entry) => entry.app)).size === apps.length &&
      apps.filter((entry) => entry.place === "tab").length <= 5,
  );
const legacyFrame = z.strictObject({
  v: z.literal(1),
  type: z.literal("apps"),
  apps: legacyApps.optional(),
  saved: z.array(z.string()),
  soul: z.unknown().optional(),
  at: z.number(),
});

describe("a record that docks more than five apps (rules 836 and 837)", () => {
  it("is the minor 232 and is above the minor clients already say", () => {
    expect(DOCK_MINOR).toBe(232);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(DOCK_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(DOCK_MINOR);
  });

  it("is accepted whole at 232 and above, whatever the count of `tab` entries", () => {
    const wire = encodeServerFrame(record({ apps: DOCKED }), DOCK_MINOR);
    expect(JSON.parse(wire).apps).toEqual(DOCKED);
    expect(decodeServerFrame(wire).ok).toBe(true);
  });

  it("is what an older client refuses whole, which is why a connection below is sent a capped view", () => {
    // the reference the capped view is held to: the old reader refuses a sixth `tab`, and with it the person's saved skills and soul
    expect(legacyFrame.safeParse({ v: 1, type: "apps", apps: DOCKED, saved: ["audit"], at: AT }).success).toBe(false);
    for (const minor of [APPS_MINOR, HUB_SHOWN_MINOR, DOCK_MINOR - 1]) {
      const wire = JSON.parse(encodeServerFrame(record({ apps: DOCKED, saved: ["audit"] } as never), minor));
      expect(legacyFrame.safeParse(wire).success, `a connection of ${minor} reads the frame`).toBe(true);
      expect(wire.saved).toEqual(["audit"]);
      expect(places(wire.apps)).toEqual(places(cappedApps(DOCKED)));
    }
  });

  it("caps the view at the first five `tab` entries, in the record's order, the rest `sidebar`, and leaves every other entry alone", () => {
    const view = cappedApps([...DOCKED.slice(0, 3), { app: "gone", place: "hidden" }, ...DOCKED.slice(3)]);
    expect(places(view)).toEqual([
      "chat:tab",
      "tasks:tab",
      "feed:tab",
      "gone:hidden",
      "ideas:tab",
      "mepedia:tab",
      "remote:sidebar",
      "drive:sidebar",
      "notes:sidebar",
      "library:sidebar",
    ]);
    expect(view.filter((entry) => entry.place === "tab")).toHaveLength(BAR_TABS);
    expect(cappedApps(DEFAULT_APPS)).toEqual(DEFAULT_APPS);
  });

  it("is not changed for a connection at 232 or more, and the frames that hold no record are left alone", () => {
    expect(forMinor(record({ apps: DOCKED }), DOCK_MINOR)).toEqual(record({ apps: DOCKED }));
    expect(forMinor({ type: "apps", saved: [], at: AT } as ServerFrame, DOCK_MINOR - 1)).toEqual({ type: "apps", saved: [], at: AT });
  });
});

describe("what a connection below 232 writes back keeps the docked apps it was not shown (rule 837)", () => {
  const unseen = ["remote", "drive", "notes"];
  const view = olderView(DOCKED, unseen);

  it("tells such a connection the docked apps of the marker as `sidebar`, with the count behind it", () => {
    expect(pastBarOf(DOCKED)).toEqual(unseen);
    expect(places(view)).toEqual(places(cappedApps(DOCKED)));
    // a freed place stays empty in the view: the marker, not the count, says what the device was not shown
    const freed = DOCKED.map((entry) => (entry.app === "ideas" ? { ...entry, place: "sidebar" as const } : entry));
    const shown = olderView(freed, unseen);
    expect(shown.filter((entry) => entry.place === "tab").map((entry) => entry.app)).toEqual(["chat", "tasks", "feed", "mepedia"]);
    expect(
      cappedApps(freed)
        .filter((entry) => entry.place === "tab")
        .map((entry) => entry.app),
    ).toEqual(["chat", "tasks", "feed", "mepedia", "remote"]);
    // with no marker kept, the docked apps past the fifth; and the count stays behind a marker that lists too few
    expect(olderView(DOCKED)).toEqual(view);
    expect(olderView(DOCKED, [])).toEqual(cappedApps(DOCKED));
  });

  it("leaves an app docked when the change still lists it as `sidebar`, and the marker as it was", () => {
    const kept = keepDocked(DOCKED, undefined, view);
    expect(places(kept.apps)).toEqual(places(DOCKED));
    expect(kept.pastBar).toEqual(unseen);
  });

  it("keeps them docked through a change the person made to what they were shown, and follows what the person did", () => {
    // moved Feed after Mepedia and hid Ideas: the five they saw change, the docked three they did not see stay docked, and the marker names them still
    const moved = view.filter((entry) => entry.app !== "ideas" && entry.app !== "feed");
    moved.splice(3, 0, view[2] as AppEntry);
    const kept = keepDocked(DOCKED, unseen, moved.concat({ app: "ideas", place: "hidden" }));
    expect(kept.apps.filter((entry) => entry.place === "tab").map((entry) => entry.app)).toEqual([
      "chat",
      "tasks",
      "mepedia",
      "feed",
      "remote",
      "drive",
      "notes",
    ]);
    expect(kept.apps.find((entry) => entry.app === "ideas")?.place).toBe("hidden");
    expect(kept.pastBar).toEqual(unseen);
  });

  it("lets the person hide, leave out or dock an app they were not shown docked: what they said stands and the marker drops it", () => {
    const hid = view.map((entry) => (entry.app === "drive" ? { ...entry, place: "hidden" as const } : entry));
    const hidden = keepDocked(DOCKED, unseen, hid);
    expect(places(hidden.apps).filter((entry) => entry.startsWith("drive"))).toEqual(["drive:hidden"]);
    expect(hidden.pastBar).toEqual(["remote", "notes"]);
    const left = keepDocked(
      DOCKED,
      unseen,
      hid.filter((entry) => entry.app !== "notes"),
    );
    expect(left.apps.map((entry) => entry.app)).not.toContain("notes");
    expect(left.pastBar).toEqual(["remote"]);
    const placed: Record<string, AppEntry["place"]> = { remote: "tab", ideas: "sidebar" };
    const pinned = keepDocked(
      DOCKED,
      unseen,
      view.map((entry) => ({ ...entry, place: placed[entry.app] ?? entry.place })),
    );
    expect(places(pinned.apps)).toContain("remote:tab");
    expect(pinned.pastBar).toEqual(["drive", "notes"]);
  });

  it("gives a change back as it was when the kept record docks no more than five, and with no record", () => {
    expect(keepDocked(DEFAULT_APPS, undefined, DEFAULT_APPS)).toEqual({ apps: DEFAULT_APPS, pastBar: [] });
    expect(keepDocked(undefined, undefined, DEFAULT_APPS)).toEqual({ apps: DEFAULT_APPS, pastBar: [] });
  });

  it("holds the docked app where the change put it, so that what the device is shown after is what it sent", () => {
    const odd: AppEntry[] = [
      { app: "chat", place: "tab" },
      { app: "remote", place: "sidebar" },
      { app: "tasks", place: "tab" },
      { app: "library", place: "sidebar" },
    ];
    const kept = keepDocked(DOCKED, unseen, odd);
    expect(places(kept.apps)).toEqual(["chat:tab", "remote:tab", "tasks:tab", "library:sidebar"]);
    expect(olderView(kept.apps, kept.pastBar)).toEqual(odd);
  });
});

/** A small deterministic generator (mulberry32), so the property tests below say the same thing on every run and a failure names its seed. */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

type Random = () => number;
const POOL = ["tasks", "feed", "ideas", "mepedia", "library", "remote", "drive", "notes", "mail", "maps", "music", "photos", "plans", "notes-2"];
const tabsOf = (apps: readonly AppEntry[]) => apps.filter((each) => each.place === "tab").length;
const indexIn = (random: Random, count: number) => Math.floor(random() * count);

function placeAt(random: Random, docked: number): AppEntry["place"] {
  if (random() * 11 < docked) {
    return "tab";
  }
  return random() < 0.6 ? "sidebar" : "hidden";
}

/** A record a device of 232 or more wrote: any count of `tab` entries, Main chat first. */
function randomRecord(random: Random): AppEntry[] {
  const docked = random() * 11;
  const others = POOL.filter(() => random() < 0.8).sort(() => random() - 0.5);
  return [{ app: "chat", place: "tab" }, ...others.map((app) => ({ app, place: placeAt(random, docked) }))];
}

/** One edit a person makes on a device that shows `list` and docks at most five. Each answers undefined when it does not apply to the entry it was given. */
const EDITS: readonly ((random: Random, list: AppEntry[], at: number) => AppEntry[] | undefined)[] = [
  // unpin: the app goes to the sidebar, in its place or after the last entry
  (random, list, at) => {
    const target = list[at];
    if (target?.place !== "tab") {
      return undefined;
    }
    const moved = { ...target, place: "sidebar" as const };
    return random() < 0.5 ? list.map((each) => (each === target ? moved : each)) : [...list.filter((each) => each !== target), moved];
  },
  // hide
  (_random, list, at) => (list[at]?.place === "hidden" ? undefined : list.map((each, index) => (index === at ? { ...each, place: "hidden" as const } : each))),
  // uninstall
  (_random, list, at) => list.filter((_each, index) => index !== at),
  // pin: right after the last tab, as Pin and Add place it
  (_random, list, at) => {
    const target = list[at];
    if (target === undefined || target.place === "tab" || tabsOf(list) >= BAR_TABS) {
      return undefined;
    }
    const rest = list.filter((each) => each !== target);
    const last = rest.map((each) => each.place).lastIndexOf("tab");
    return [...rest.slice(0, last + 1), { ...target, place: "tab" as const }, ...rest.slice(last + 1)];
  },
  // reorder: two entries swap places
  (random, list, at) => {
    const other = 1 + indexIn(random, list.length - 1);
    const swapped = [...list];
    swapped[at] = list[other] as AppEntry;
    swapped[other] = list[at] as AppEntry;
    return swapped;
  },
  // add: a new app, docked while there is room and in the sidebar after
  (random, list) => {
    const fresh = POOL.find((app) => !list.some((each) => each.app === app));
    return fresh === undefined
      ? undefined
      : [...list, { app: fresh, place: tabsOf(list) < BAR_TABS && random() < 0.5 ? ("tab" as const) : ("sidebar" as const) }];
  },
];

function randomEdit(random: Random, list: AppEntry[]): AppEntry[] | undefined {
  return list.length < 2 ? undefined : EDITS[indexIn(random, EDITS.length)]?.(random, list, 1 + indexIn(random, list.length - 1));
}

/** What the server keeps of the apps: the list and the marker, as the store keeps them (no marker when none is docked past what an older device is shown). */
interface Held {
  readonly apps: AppEntry[];
  readonly pastBar: string[] | undefined;
}

const heldOf = (apps: AppEntry[], pastBar: readonly string[]): Held => {
  const docked = new Set(apps.filter((each) => each.place === "tab").map((each) => each.app));
  const kept = pastBar.filter((app) => docked.has(app));
  return { apps, pastBar: kept.length === 0 ? undefined : kept };
};

/** What the server keeps after an `apps_set` of `change` from a connection below 232. */
function settle(held: Held, change: readonly AppEntry[]): Held {
  const merged = keepDocked(held.apps, held.pastBar, change);
  return heldOf(merged.apps, merged.pastBar);
}

/** One edit from an older connection to `held`, and the two things it has to hold: it is shown what it sent, and sending it again changes nothing. */
function checkedEdit(held: Held, change: AppEntry[], label: string): Held {
  const unseen = new Set(held.pastBar ?? pastBarOf(held.apps));
  const after = settle(held, change);
  // (a) what it is shown is what it sent
  expect(olderView(after.apps, after.pastBar), `${label}: shown what it sent`).toEqual(change);
  // (b) sending it again, or the list it is shown after a fresh sync, changes nothing
  expect(settle(after, change), `${label}: a resend is a no-op`).toEqual(after);
  expect(settle(after, olderView(after.apps, after.pastBar)), `${label}: the resend after a fresh sync is a no-op`).toEqual(after);
  // what the desktop docked past the fifth stays docked, unless the person hid it, left it out or docked it themselves
  for (const app of unseen) {
    const said = change.find((each) => each.app === app)?.place;
    expect(after.apps.find((each) => each.app === app)?.place, `${label}: ${app}`).toBe(said === "sidebar" ? "tab" : said);
  }
  // and what the person did to any other app stands as they said it
  for (const each of change.filter((one) => !unseen.has(one.app))) {
    expect(after.apps.find((one) => one.app === each.app)?.place, `${label}: ${each.app}`).toBe(each.place);
  }
  return after;
}

describe("a connection below 232 that writes back settles in one send (rule 837)", () => {
  it("is shown what it sent, changes nothing when it sends the same list again, and keeps what the desktop docked past what the person changed", () => {
    let edits = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const random = randomOf(seed);
      // a record a device at 232 or more wrote, then up to three writes from a connection below 232, which leave a marker of their own
      const first = randomRecord(random);
      let held = heldOf(first, pastBarOf(first));
      for (let round = 0; round < 3; round += 1) {
        const shown = olderView(held.apps, held.pastBar);
        expect(legacyApps.safeParse(shown).success, `seed ${seed}: the view is a list an older client reads`).toBe(true);
        const change = randomEdit(random, shown);
        if (change !== undefined && legacyApps.safeParse(change).success) {
          edits += 1;
          held = checkedEdit(held, change, `seed ${seed} round ${round}`);
        }
      }
      // a write from a device at 232 or more resets the marker to the docked apps past its fifth
      const wrote = randomRecord(random);
      expect(olderView(wrote, pastBarOf(wrote))).toEqual(cappedApps(wrote));
    }
    expect(edits).toBeGreaterThan(300);
  });

  it("is what rule 838's resend does for the older client: an unpin made from five, sent again after every sync, undocks nothing", () => {
    // the desktop docks eight; the older phone is shown the first five and unpins its fifth, Mepedia
    const desktop = ["chat", "tasks", "feed", "ideas", "mepedia", "remote", "drive", "notes"].map((app) => ({ app, place: "tab" as const }));
    let held = heldOf(desktop, pastBarOf(desktop));
    const unpinned: AppEntry[] = [...olderView(held.apps, held.pastBar).filter((each) => each.app !== "mepedia"), { app: "mepedia", place: "sidebar" }];
    for (let send = 0; send < 4; send += 1) {
      held = settle(held, unpinned);
      expect(olderView(held.apps, held.pastBar), `send ${send + 1}`).toEqual(unpinned);
    }
    expect(held.apps.filter((each) => each.place === "tab").map((each) => each.app)).toEqual(["chat", "tasks", "feed", "ideas", "remote", "drive", "notes"]);
    expect(held.apps.find((each) => each.app === "mepedia")?.place).toBe("sidebar");
  });
});

describe("a client sends no more than five docked apps to a server below 232, and reads its capped view as its own change (rules 836 and 838)", () => {
  const sixDocked = APP_IDS.slice(0, 7).map((app, index) => ({ app, place: index < 6 ? ("tab" as const) : ("sidebar" as const) }));
  const capped = cappedApps(sixDocked);

  it("sends the docked apps past the fifth as `sidebar` to a server below, and the whole list to one at 232", () => {
    expect(sent(opened(DOCK_MINOR - 1).setApps({ apps: sixDocked })).map((frame) => (frame.type === "apps_set" ? places(frame.apps ?? []) : []))).toEqual([
      places(capped),
    ]);
    expect(sent(opened(DOCK_MINOR).setApps({ apps: sixDocked })).map((frame) => (frame.type === "apps_set" ? places(frame.apps ?? []) : []))).toEqual([
      places(sixDocked),
    ]);
  });

  it("refuses an apps_set that docks a sixth app from a connection below 232, and takes it from one at 232, as it takes five from any", () => {
    const wire = (frame: object) => JSON.stringify({ v: 1, ...frame });
    const six = wire({ type: "apps_set", apps: sixDocked });
    expect(frameMinor(JSON.parse(six))).toBeLessThan(DOCK_MINOR);
    expect(receiveClientFrame("open", six, { role: "client", minor: DOCK_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", six, { role: "client", minor: APPS_MINOR })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", six, { role: "client", minor: DOCK_MINOR }).ok).toBe(true);
    // five docked and the rest sidebar is the frame an older build makes (`cappedApps`), and it is taken as it was
    expect(receiveClientFrame("open", wire({ type: "apps_set", apps: capped }), { role: "client", minor: DOCK_MINOR - 1 }).ok).toBe(true);
    // a list that is not an array of entries is the schema's to refuse, not this check's to misread
    expect(receiveClientFrame("open", wire({ type: "apps_set", apps: "tab" }), { role: "client", minor: DOCK_MINOR - 1 })).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
  });

  it("says whether the server keeps more than five docked apps", () => {
    expect(opened(DOCK_MINOR - 1).docksMany).toBe(false);
    expect(opened(DOCK_MINOR).docksMany).toBe(true);
    expect(new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" }).docksMany).toBe(true);
  });

  it("takes the server's capped echo as its change shown, and sends it no more", () => {
    const chat = opened(DOCK_MINOR - 1);
    chat.setApps({ apps: sixDocked });
    expect(chat.appsView?.apps).toEqual(sixDocked);
    chat.received(encodeServerFrame(record({ apps: capped }), DOCK_MINOR - 1));
    expect(chat.appsRecord?.apps).toEqual(capped);
    // shown: a later sync sends nothing again
    chat.connected();
    chat.received(encodeServerFrame({ type: "welcome", minor: DOCK_MINOR - 1, latestSeq: 0, serverMinor: DOCK_MINOR - 1 } as ServerFrame, APPS_MINOR));
    chat.received(encodeServerFrame(record({ apps: capped }), DOCK_MINOR - 1));
    expect(sent(chat.received(encodeServerFrame({ type: "pong" } as ServerFrame, APPS_MINOR)))).toEqual([]);
  });
});

describe("the kept record as a reader takes it when a later build kept it (rule 837)", () => {
  const docked: AppEntry[] = [
    ...["chat", "tasks", "feed", "ideas", "mepedia", "remote", "drive", "notes"].map((app) => ({ app, place: "tab" as const })),
    { app: "library", place: "sidebar" },
  ];
  const kept = {
    v: 1,
    apps: docked,
    saved: ["gentle", "audit"],
    soul: { entry: "warm", hash: HASH, before: "Be brief." },
    seeded: ["audit"],
    grants: { remote: ["ai"] },
    shown: { remote: HASH },
    pastBar: ["remote", "drive", "notes"],
    at: 1_791_000_000_000,
  };

  it("takes a record that docks eight apps, and a server-only member it does not know, which it ignores", () => {
    expect(readKeptApps({ ...kept, futureMarker: ["drive"], other: { nested: true } })).toEqual(kept);
  });

  it("ignores a server-only member at every level of the record, in the soul and in each app's entry, as at the top, and keeps what is around it", () => {
    const nested = {
      ...kept,
      futureMarker: ["drive"],
      soul: { ...kept.soul, futureMarker: { deeper: true } },
      apps: docked.map((entry) => ({ ...entry, futureMarker: entry.app })),
    };
    expect(readKeptApps(nested)).toEqual(kept);
    // the writer is still strict at each level, so nothing this build does not know is ever kept
    expect(keptAppsSchema.safeParse(nested).success).toBe(false);
    expect(keptAppsSchema.safeParse({ ...kept, soul: nested.soul }).success).toBe(false);
    expect(keptAppsSchema.safeParse({ ...kept, apps: nested.apps }).success).toBe(false);
    // an unknown member makes nothing else acceptable: what each object does hold is still checked
    expect(readKeptApps({ ...kept, soul: { ...nested.soul, hash: "nope" } })).toBeUndefined();
    expect(readKeptApps({ ...kept, apps: nested.apps.map((entry, index) => (index === 1 ? { ...entry, place: "elsewhere" } : entry)) })).toBeUndefined();
  });

  it("is the writer's schema for what it keeps: any count of docked apps and the marker, and no member it does not know", () => {
    expect(keptAppsSchema.safeParse(kept).success).toBe(true);
    expect(keptAppsSchema.safeParse({ ...kept, futureMarker: [] }).success).toBe(false);
  });

  it("reads a record that still holds `removed` as the earlier list of ids as one with no `removed`, and keeps the rest", () => {
    expect(readKeptApps({ ...kept, removed: ["meeting-notes"] })).toEqual(kept);
    expect(readKeptApps({ ...kept, removed: [] })).toEqual(kept);
    // the writer never keeps that shape, and the time of each removal is read as it was written
    expect(keptAppsSchema.safeParse({ ...kept, removed: ["meeting-notes"] }).success).toBe(false);
    expect(readKeptApps({ ...kept, removed: { "meeting-notes": 1_790_000_000_000 } })).toEqual({ ...kept, removed: { "meeting-notes": 1_790_000_000_000 } });
    expect(readKeptApps({ ...kept, removed: { "meeting-notes": "yesterday" } })).toBeUndefined();
  });

  it("reads a record whose grants hold a use a later build made, leaving that use out, so a rollback never finds the record unreadable", () => {
    const later = { ...kept, grants: { remote: ["ai", "calendar.write", "journal.write", "ai"], notes: ["calendar.write"] } };
    expect(readKeptApps(later)).toEqual({ ...kept, grants: { remote: ["ai", "journal.write"], notes: [] } });
    // What is not a list of words is still not a record.
    expect(readKeptApps({ ...kept, grants: { remote: [4] } })).toBeUndefined();
    expect(readKeptApps({ ...kept, grants: { remote: "ai" } })).toBeUndefined();
    // The writer stays strict: nothing it does not know is kept.
    expect(keptAppsSchema.safeParse(later).success).toBe(false);
  });

  it("reads a record with none of its apps as it stands, and refuses what is not a record", () => {
    const { apps: _apps, ...noApps } = kept;
    expect(readKeptApps(noApps)).toEqual(noApps);
    expect(readKeptApps({ ...kept, apps: [{ app: "tasks", place: "tab" }] })).toBeUndefined();
    expect(readKeptApps({ ...kept, apps: [...docked, { app: "chat", place: "tab" }] })).toBeUndefined();
    expect(readKeptApps({ ...kept, saved: ["a", "a"] })).toBeUndefined();
    expect(readKeptApps({ ...kept, v: 2 })).toBeUndefined();
    expect(readKeptApps("nope")).toBeUndefined();
  });
});
