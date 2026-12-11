// A macOS permission that went missing is told once: turned off in System Settings, or found missing by a step of your Sylo's on the Mac.
// It stays quiet until it's back, and is told again only after it went missing again; Screen Recording granted mid-run asks for a reopen.
import { describe, expect, it } from "vitest";

import type { ActivityEntry, HandsPermissions, HandsState } from "@/core/desktop/hands-commands";

import { isBack, missingFor, NO_MEMO, type NoticeMemo, needsReopen, notice, stillShown, turnedOff } from "./notices";

const GRANTED: HandsPermissions = {
  accessibility: "granted",
  screenRecording: "granted",
  fullDiskAccess: "notGranted",
  calendars: "granted",
  contacts: "granted",
};

function mac(permissions: Partial<HandsPermissions> = {}): Pick<HandsState, "permissions"> {
  return { permissions: { ...GRANTED, ...permissions } };
}

function entry(seq: number, code: string | undefined, target = "com.apple.mail"): ActivityEntry {
  return { seq, at: 1_000 + seq, target, op: "look", outcome: code ? "not_allowed" : "allowed", code, ms: 5, label: "Looked" };
}

/** Reads after reads, as the store makes them: what each one told. */
function run(reads: { state: Pick<HandsState, "permissions">; entries?: ActivityEntry[] }[], from: NoticeMemo = NO_MEMO) {
  let memo = from;
  const told: string[][] = [];
  for (const read of reads) {
    const step = notice(memo, read.state, read.entries);
    memo = step.memo;
    told.push(step.tell.map((one) => `${one.how}:${one.missing.kind}`));
  }
  return { told, memo };
}

describe("a permission turned off in System Settings", () => {
  it("is told once, at the read where it went", () => {
    const { told } = run([{ state: mac() }, { state: mac({ accessibility: "notGranted" }) }, { state: mac({ accessibility: "notGranted" }) }]);
    expect(told).toEqual([[], ["off:accessibility"], []]);
  });

  it("is never told for one that was never granted", () => {
    expect(run([{ state: mac({ screenRecording: "notGranted" }) }, { state: mac({ screenRecording: "notGranted" }) }]).told).toEqual([[], []]);
  });

  it("is told again only after it was back on and went off again", () => {
    const { told } = run([{ state: mac() }, { state: mac({ accessibility: "denied" }) }, { state: mac() }, { state: mac({ accessibility: "denied" }) }]);
    expect(told).toEqual([[], ["off:accessibility"], [], ["off:accessibility"]]);
  });

  it("isn't told for a status the Mac couldn't read", () => {
    expect(run([{ state: mac() }, { state: mac({ calendars: "unknown" }) }, { state: mac() }]).told).toEqual([[], [], []]);
  });

  it("is told across a relaunch, from what this Mac kept", () => {
    const before = run([{ state: mac() }]).memo;
    expect(run([{ state: mac({ contacts: "notAsked" }) }], JSON.parse(JSON.stringify(before))).told).toEqual([["off:contacts"]]);
  });

  it("tells each of several at once, Full Disk Access never", () => {
    const { told } = run([{ state: mac({ fullDiskAccess: "granted" }) }, { state: mac({ accessibility: "notGranted", screenRecording: "notGranted" }) }]);
    expect(told[1]).toEqual(["off:accessibility", "off:screenRecording"]);
  });
});

describe("a step that came back needs_permission", () => {
  it("tells nothing about entries older than the first look", () => {
    expect(run([{ state: mac({ accessibility: "notGranted" }), entries: [entry(3, "needs_permission")] }]).told).toEqual([[]]);
  });

  it("is told once for the permission the status says is missing", () => {
    const off = mac({ accessibility: "notGranted" });
    const { told } = run([
      { state: off, entries: [entry(1, undefined)] },
      { state: off, entries: [entry(2, "needs_permission"), entry(1, undefined)] },
      { state: off, entries: [entry(3, "needs_permission"), entry(2, "needs_permission")] },
    ]);
    expect(told).toEqual([[], ["needed:accessibility"], []]);
  });

  it("names Full Disk Access for a step on a folder, even with Accessibility off", () => {
    const state = mac({ fullDiskAccess: "notGranted", accessibility: "notGranted" });
    const { told } = run([
      { state, entries: [entry(1, undefined)] },
      { state, entries: [entry(2, "needs_permission", "/Users/ana/Documents/plan"), entry(1, undefined)] },
    ]);
    expect(told).toEqual([[], ["needed:fullDiskAccess"]]);
  });

  it("names Full Disk Access for a file step turned away on a home folder that was chosen whole", () => {
    const state = mac({ fullDiskAccess: "notGranted", accessibility: "notGranted" });
    const refused = { ...entry(2, "needs_permission", "/Users/ana"), op: "files_read" };
    const { told } = run([
      { state, entries: [entry(1, undefined)] },
      { state, entries: [refused, entry(1, undefined)] },
    ]);
    expect(told).toEqual([[], ["needed:fullDiskAccess"]]);
  });

  it("isn't told again by a read without the log, nor by a turn-off already told", () => {
    const { told } = run([
      { state: mac(), entries: [] },
      { state: mac({ accessibility: "notGranted" }) },
      { state: mac({ accessibility: "notGranted" }), entries: [entry(1, "needs_permission")] },
    ]);
    expect(told).toEqual([[], ["off:accessibility"], []]);
  });

  it("says it can't name one when the status shows nothing missing, and stays quiet until a later step runs", () => {
    const { told, memo } = run([
      { state: mac(), entries: [] },
      { state: mac(), entries: [entry(4, "needs_permission", "~/Sylo")] },
      { state: mac(), entries: [entry(5, "needs_permission", "~/Sylo"), entry(4, "needs_permission", "~/Sylo")] },
      { state: mac(), entries: [entry(6, undefined), entry(5, "needs_permission", "~/Sylo")] },
      { state: mac(), entries: [entry(7, "needs_permission", "~/Sylo"), entry(6, undefined)] },
    ]);
    expect(told).toEqual([[], ["needed:unknown"], [], [], ["needed:unknown"]]);
    expect(memo.lastSeq).toBe(7);
  });

  it("an empty log on the first look still marks where it stands", () => {
    const off = mac({ accessibility: "notGranted" });
    expect(
      run([
        { state: off, entries: [] },
        { state: off, entries: [entry(1, "needs_permission")] },
      ]).told,
    ).toEqual([[], ["needed:accessibility"]]);
  });
});

describe("what went missing", () => {
  it("is the app's data, then Accessibility, then Screen Recording", () => {
    const at = (target: string) => ({ target });
    expect(missingFor(at("com.apple.iCal"), mac({ calendars: "denied", accessibility: "notGranted" }))).toEqual({ kind: "calendars" });
    expect(missingFor(at("com.apple.AddressBook"), mac({ contacts: "denied" }))).toEqual({ kind: "contacts" });
    expect(missingFor(at("com.apple.mail"), mac({ accessibility: "notGranted", screenRecording: "notGranted" }))).toEqual({ kind: "accessibility" });
    expect(missingFor(at("com.apple.mail"), mac({ screenRecording: "denied" }))).toEqual({ kind: "screenRecording" });
  });

  it("is back once the status says so", () => {
    expect(isBack({ kind: "accessibility" }, mac())).toBe(true);
    expect(isBack({ kind: "accessibility" }, mac({ accessibility: "unknown" }))).toBe(false);
    expect(isBack({ kind: "unknown" }, mac())).toBe(false);
  });

  it("leaves the banner by itself once it's back", () => {
    const shown = [{ missing: { kind: "accessibility" as const }, how: "off" as const }];
    expect(stillShown(shown, mac({ accessibility: "notGranted" }))).toHaveLength(1);
    expect(stillShown(shown, mac())).toHaveLength(0);
  });

  it("turnedOff reads only what was granted", () => {
    expect(turnedOff({ accessibility: true, screenRecording: false }, { ...GRANTED, accessibility: "notGranted", screenRecording: "notGranted" })).toEqual([
      "accessibility",
    ]);
  });
});

describe("Screen Recording or Full Disk Access granted while Sylo runs", () => {
  it("asks for a reopen once this page asked macOS and the status still says no", () => {
    expect(needsReopen("notGranted", true)).toBe(true);
    expect(needsReopen("unknown", true)).toBe(true);
    expect(needsReopen("notGranted", false)).toBe(false);
    expect(needsReopen("granted", true)).toBe(false);
  });
});
