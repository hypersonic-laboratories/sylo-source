// The desktop window's first run offers setup once per Mac, only on a Mac with hands that isn't set up, and the sidebar's This Mac row says
// where the Mac stands: Set up, Ready, Needs permission (and which) or Paused. Setup left part-way comes back to the page it was left on.
import { describe, expect, it, vi } from "vitest";

import type { HandsState } from "@/core/desktop/hands-commands";
import { readState } from "../../core/desktop/hands-commands";

import {
  comesBack,
  GREETING_WAIT_MAX_MS,
  greetingPending,
  isFirstRunAnswer,
  macLink,
  macName,
  macRow,
  offersSetup,
  RECONNECT_GRACE_MS,
  watchLinkGrace,
} from "./macState";

const NEW = readState({
  supported: true,
  version: 1,
  paused: false,
  linked: false,
  permissions: { accessibility: "notGranted", screenRecording: "notGranted", fullDiskAccess: "notGranted", calendars: "notAsked", contacts: "notAsked" },
  folders: [],
}) as HandsState;

const READY: HandsState = {
  ...NEW,
  linked: true,
  permissions: { ...NEW.permissions, accessibility: "granted", screenRecording: "granted" },
  folders: [{ folder: "~/Sylo", sylo: true, see: "allow", change: "allow", delete: "ask" }],
};

const ASK = { here: true, state: NEW, answered: undefined, open: true, over: false } as const;

describe("the first run's offer", () => {
  it("opens on a Mac with hands, signed in, nothing set up, nothing over the page", () => {
    expect(offersSetup(ASK)).toBe(true);
  });

  it("waits for your Sylo's opening on a new account, then offers; a part-way setup is not held back by it", () => {
    expect(offersSetup({ ...ASK, greeting: true })).toBe(false);
    expect(offersSetup({ ...ASK, greeting: false })).toBe(true);
    expect(offersSetup({ ...ASK, greeting: true, answered: "setUp", progress: "permissions" })).toBe(true);
  });

  it("holds the offer while the greeting is due and Sylo has said nothing, for two minutes at most, and not at all where none is due", () => {
    const at = 1_000_000;
    const waiting = { due: true, dueAt: at, spoke: false };
    expect(greetingPending({ ...waiting, now: at + 5000 })).toBe(true);
    expect(greetingPending({ ...waiting, spoke: true, now: at + 5000 })).toBe(false);
    expect(greetingPending({ ...waiting, now: at + GREETING_WAIT_MAX_MS })).toBe(false);
    expect(greetingPending({ due: false, dueAt: null, spoke: false, now: at })).toBe(false);
  });

  it("never opens twice on this Mac, whatever the answer was", () => {
    expect(offersSetup({ ...ASK, answered: "later" })).toBe(false);
    expect(offersSetup({ ...ASK, answered: "setUp" })).toBe(false);
  });

  it("never opens where there are no hands: a phone, a browser tab, a build without it, Windows, Linux", () => {
    expect(offersSetup({ ...ASK, here: false })).toBe(false);
    // Windows and Linux: the host answers it has no hands, which the page reads as null
    expect(offersSetup({ ...ASK, state: null })).toBe(false);
    expect(offersSetup({ ...ASK, state: readState({ supported: false }) })).toBe(false);
  });

  it("waits for the Mac's answer, the sign-in and anything over the page", () => {
    expect(offersSetup({ ...ASK, state: undefined })).toBe(false);
    expect(offersSetup({ ...ASK, open: false })).toBe(false);
    expect(offersSetup({ ...ASK, over: true })).toBe(false);
  });

  it("isn't needed on a Mac already set up or linked", () => {
    expect(offersSetup({ ...ASK, state: READY })).toBe(false);
    expect(offersSetup({ ...ASK, state: { ...NEW, linked: true } })).toBe(false);
  });

  it("reads back only an answer it wrote", () => {
    expect(["later", "setUp", "yes", null, undefined].map(isFirstRunAnswer)).toEqual([true, true, false, false, false]);
  });
});

describe("setup left part-way", () => {
  it("comes back by itself, to be finished, when the person was still in it (quit, or macOS reopened Sylo)", () => {
    for (const progress of ["permissions", "folders", "done"] as const) {
      expect(offersSetup({ ...ASK, answered: "setUp", progress }), progress).toBe(true);
      expect(offersSetup({ ...ASK, answered: undefined, progress }), progress).toBe(true);
      expect(comesBack("setUp", progress), progress).toBe(true);
    }
  });

  it("is not forced open at every launch once the person closed it part-way: the row's Continue setup is the way back", () => {
    for (const progress of ["permissions", "folders", "done"] as const) {
      expect(offersSetup({ ...ASK, answered: "later", progress }), progress).toBe(false);
      expect(offersSetup({ ...ASK, answered: "later", state: READY, progress }), progress).toBe(false);
      expect(comesBack("later", progress), progress).toBe(false);
      // and the row still takes them back to the page they left
      expect(macRow(NEW, progress)).toEqual({ kind: "setUp", opens: "setup", resumes: true });
    }
  });

  it("does not come back once it was finished, or where nothing may open it", () => {
    expect(offersSetup({ ...ASK, answered: "setUp", progress: "finished" })).toBe(false);
    expect(offersSetup({ ...ASK, answered: "setUp", progress: "permissions", over: true })).toBe(false);
    expect(offersSetup({ ...ASK, answered: "setUp", progress: "permissions", open: false })).toBe(false);
    expect(offersSetup({ ...ASK, answered: "setUp", progress: "permissions", here: false })).toBe(false);
    expect(offersSetup({ ...ASK, answered: "setUp", progress: "permissions", state: null })).toBe(false);
  });
});

describe("This Mac in the sidebar", () => {
  it("shows nothing until the Mac answered, and nothing without hands", () => {
    expect(macRow(undefined)).toBeNull();
    expect(macRow(null)).toBeNull();
  });

  it("is Set up while nothing is chosen or it isn't linked, opening setup", () => {
    expect(macRow(NEW)).toEqual({ kind: "setUp", opens: "setup", resumes: false });
    expect(macRow({ ...READY, linked: false })).toEqual({ kind: "setUp", opens: "setup", resumes: false });
  });

  it("goes back into setup on the page it was left on", () => {
    expect(macRow(READY, "folders")).toEqual({ kind: "setUp", opens: "setup", resumes: true });
    expect(macRow(NEW, "permissions")).toEqual({ kind: "setUp", opens: "setup", resumes: true });
  });

  it("is Ready once set up and linked with Accessibility, opening Computer use", () => {
    expect(macRow(READY)).toEqual({ kind: "ready", opens: "settings" });
    expect(macRow(READY, "finished")).toEqual({ kind: "ready", opens: "settings" });
    expect(macRow({ ...READY, acting: "com.apple.mail" })).toEqual({ kind: "ready", opens: "settings" });
  });

  it("is Ready after setup was finished even with nothing chosen, as long as Accessibility is on", () => {
    expect(macRow({ ...NEW, linked: true, permissions: { ...NEW.permissions, accessibility: "granted" } }, "finished")).toEqual({
      kind: "ready",
      opens: "settings",
    });
  });

  it("needs permission, naming what, from what macOS says now and nothing it said before", () => {
    const without = { ...READY, permissions: { ...READY.permissions, accessibility: "denied" as const } };
    expect(macRow(without)).toEqual({ kind: "needsPermission", opens: "settings", lacks: [{ kind: "accessibility" }] });
    // the grant shows at once: the same state with it on is Ready, and nothing remembers the earlier reading
    expect(macRow(READY)?.kind).toBe("ready");
    // Screen Recording alone is optional: the Mac reads apps through their text
    expect(macRow({ ...READY, permissions: { ...READY.permissions, screenRecording: "notGranted" } })?.kind).toBe("ready");
  });

  it("says what is missing on a Mac already set up, even when setup was reopened and left part-way", () => {
    const without = { ...READY, permissions: { ...READY.permissions, accessibility: "denied" as const } };
    expect(macRow(without, "folders")).toEqual({ kind: "needsPermission", opens: "settings", lacks: [{ kind: "accessibility" }] });
    expect(macRow(without, "permissions")?.kind).toBe("needsPermission");
    // a Mac that was never set up still goes into setup, whatever it lacks
    expect(macRow(NEW, "folders")).toEqual({ kind: "setUp", opens: "setup", resumes: true });
    // set up and nothing missing: Continue setup, as before
    expect(macRow(READY, "folders")).toEqual({ kind: "setUp", opens: "setup", resumes: true });
  });

  it("is Paused before anything else", () => {
    expect(macRow({ ...READY, paused: true }, "folders")).toEqual({ kind: "paused", opens: "settings" });
    expect(macRow({ ...NEW, paused: true })?.kind).toBe("paused");
  });
});

describe("the sidebar dot", () => {
  it("says nothing for a Mac that is not linked: the row says Set up", () => {
    expect(macLink({ linked: false, connection: "off" })).toBeNull();
    expect(macLink(null)).toBeNull();
    expect(macLink(undefined)).toBeNull();
  });

  it("is online when connected, reconnecting while the host connects or waits to try again by itself, and offline only when it will not connect", () => {
    expect(macLink({ linked: true, connection: "connected" })).toBe("online");
    for (const connection of ["connecting", "offline"]) expect(macLink({ linked: true, connection }), connection).toBe("reconnecting");
    expect(macLink({ linked: true, connection: "outdated" })).toBe("offline");
  });

  it("is reconnecting for a connection the page doesn't know, never online", () => {
    expect(macLink({ linked: true, connection: "something-new" })).toBe("reconnecting");
  });
});

describe("what this Mac is called in its own window", () => {
  const names = new Map([["machine-1", "Cody MacBook"]]);

  it("is the name the person gave its device, else the name System Settings gives, else This Mac", () => {
    expect(macName({ machine: "machine-1", computerName: "Jack's MacBook Pro" }, names, "This Mac")).toBe("Cody MacBook");
    expect(macName({ machine: "machine-2", computerName: "Jack's MacBook Pro" }, names, "This Mac")).toBe("Jack's MacBook Pro");
    expect(macName({ machine: undefined, computerName: "Jack's MacBook Pro" }, names, "This Mac")).toBe("Jack's MacBook Pro");
    expect(macName({ machine: "machine-1" }, undefined, "This Mac")).toBe("This Mac");
    expect(macName(null, names, "This Mac")).toBe("This Mac");
  });
});

describe("the dot's two-second grace", () => {
  const graced = () => {
    vi.useFakeTimers();
    const shown: (string | null)[] = [];
    return { shown, grace: watchLinkGrace((link) => shown.push(link)) };
  };

  it("shows nothing for a blip: a link back within 2 s never reads Reconnecting", () => {
    const { shown, grace } = graced();
    grace.set("online");
    grace.set("reconnecting");
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    grace.set("online");
    vi.advanceTimersByTime(RECONNECT_GRACE_MS * 2);
    expect(shown).toEqual(["online"]);
    vi.useRealTimers();
  });

  it("shows Reconnecting once the link has been down for 2 s, and Online again the moment it is back", () => {
    const { shown, grace } = graced();
    grace.set("online");
    grace.set("reconnecting");
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    expect(shown).toEqual(["online"]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual(["online", "reconnecting"]);
    grace.set("online");
    expect(shown).toEqual(["online", "reconnecting", "online"]);
    vi.useRealTimers();
  });

  it("shows Offline and an unlinked Mac at once, and a first reading as it is", () => {
    const { shown, grace } = graced();
    grace.set("reconnecting");
    grace.set("online");
    grace.set("offline");
    grace.set(null);
    expect(shown).toEqual(["reconnecting", "online", "offline", null]);
    vi.useRealTimers();
  });
});
