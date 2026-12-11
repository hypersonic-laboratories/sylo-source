// Your Mac on the phone: each linked Mac as the list says it stands, Pause once per press, Stop only for work this device can name on the one
// Mac acting, and nothing that gives a Mac back what was taken away. A new link is told for a week until it's seen.
import type { ListedHost } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import {
  ASKING_ON_MAC,
  macRow,
  macsOf,
  macTitle,
  NEW_LINK_MS,
  NO_WORK,
  newLinks,
  newLinkWords,
  PAUSE_WAIT_MS,
  stateLine,
  stillPausing,
  type WorkView,
  workOnMac,
} from "./model";

const NOW = new Date(2026, 9, 25, 15, 30).getTime();
const HOUR = 3_600_000;

function mac(extra: Partial<ListedHost> = {}): ListedHost {
  return { hostId: "mac-1", platform: "macos", state: "ready", since: NOW - HOUR, linkedAt: NOW - 30 * 24 * HOUR, label: "Studio", ...extra } as ListedHost;
}
const chrome = { hostId: "chrome-1", platform: "chrome", state: "ready", since: NOW, linkedAt: NOW, label: "Work laptop" } as ListedHost;

const IDLE: WorkView = { presence: { state: "idle" }, steps: [], runs: [] };

describe("the Macs", () => {
  it("are the hosts of platform macos alone: no Chrome", () => {
    expect(macsOf([chrome, mac(), mac({ hostId: "mac-2" })]).map((host) => host.hostId)).toEqual(["mac-1", "mac-2"]);
  });

  it("each say how they stand", () => {
    expect(stateLine(mac(), NOW)).toBe("On");
    expect(stateLine(mac({ acting: "mail" }), NOW)).toBe("Working in Mail");
    expect(stateLine(mac({ acting: "something-new" }), NOW)).toBe("Working in an app");
    expect(stateLine(mac({ state: "locked" }), NOW)).toBe("Locked");
    expect(stateLine(mac({ state: "paused" }), NOW)).toBe("Paused");
    const evening = new Date(2026, 9, 25, 9, 40).getTime();
    expect(stateLine(mac({ state: "offline", since: evening, label: undefined }), NOW)).toBe("Asleep since 9:40 AM");
    expect(stateLine(mac({ state: "offline", since: NOW - 24 * HOUR, label: undefined }), NOW)).toBe("Asleep since Yesterday");
  });

  it("an asleep one is listed without its name", () => {
    expect(macRow(mac({ state: "offline", label: undefined }), { now: NOW, pausing: new Map(), work: NO_WORK })).toMatchObject({
      title: "Your Mac",
      tone: "quiet",
    });
  });
});

describe("what this device can do", () => {
  const input = { now: NOW, pausing: new Map<string, number>(), work: NO_WORK };

  it("offers Pause on a Mac that isn't paused, an asleep one too (it pauses as it wakes)", () => {
    expect(macRow(mac(), input).pause).toEqual({ busy: false });
    expect(macRow(mac({ state: "offline", label: undefined }), input).pause).toEqual({ busy: false });
    expect(macRow(mac({ state: "locked" }), input).pause).toEqual({ busy: false });
  });

  it("offers nothing that resumes or loosens: a paused Mac has no action but Remove", () => {
    const row = macRow(mac({ state: "paused" }), input);
    expect(row.pause).toBeUndefined();
    expect(row.stop).toBeUndefined();
    expect(Object.keys(row).sort()).toEqual(["hostId", "line", "pause", "stop", "title", "tone"]);
  });

  it("waits while its pause is on its way, so one press sends one pause", () => {
    expect(macRow(mac(), { ...input, pausing: new Map([["mac-1", NOW]]) }).pause).toEqual({ busy: true });
  });

  it("stops waiting once the Mac is paused or gone, or after 10 s", () => {
    const sent = new Map([["mac-1", NOW - 1000]]);
    expect([...stillPausing(sent, [mac()], NOW).keys()]).toEqual(["mac-1"]);
    expect([...stillPausing(sent, [mac({ state: "paused" })], NOW).keys()]).toEqual([]);
    expect([...stillPausing(sent, [], NOW).keys()]).toEqual([]);
    expect([...stillPausing(new Map([["mac-1", NOW - PAUSE_WAIT_MS]]), [mac()], NOW).keys()]).toEqual([]);
  });

  it("offers Stop only while the Mac acts on work this device can name", () => {
    const work = { turn: true, runs: [] };
    expect(macRow(mac({ acting: "mail" }), { ...input, work }).stop).toEqual(work);
    expect(macRow(mac({ acting: "mail" }), input).stop).toBeUndefined();
    expect(macRow(mac(), { ...input, work }).stop).toBeUndefined();
    expect(macRow(mac({ state: "paused", acting: "mail" }), { ...input, work }).stop).toBeUndefined();
  });
});

describe("the work a Stop reaches", () => {
  const acting = [mac({ acting: "mail" })];

  it("is the turn while its running step is on a Mac", () => {
    const view: WorkView = { presence: { state: "thinking" }, steps: [{ kind: "device", state: "running" }], runs: [] };
    expect(workOnMac(acting, view)).toEqual({ turn: true, runs: [] });
    expect(
      workOnMac(acting, {
        ...view,
        steps: [
          { kind: "search", state: "running" },
          { kind: "device", state: "done" },
        ],
      }),
    ).toEqual(NO_WORK);
  });

  it("is each task whose running step is on a Mac, or that waits for an answer there", () => {
    const view: WorkView = {
      ...IDLE,
      runs: [
        {
          runId: "r1",
          steps: [
            { stepId: "a", state: "done", label: "Read", at: NOW, kind: "read" },
            { stepId: "b", state: "running", label: "Notes", at: NOW, kind: "device" },
          ],
        },
        { runId: "r2", label: ASKING_ON_MAC, steps: [] },
        { runId: "r3", steps: [{ stepId: "c", state: "running", label: "Search", at: NOW, kind: "search" }] },
      ],
    };
    expect(workOnMac(acting, view)).toEqual({ turn: false, runs: ["r1", "r2"] });
  });

  it("is nothing while no Mac acts, or while two do (it can't tell which work is whose)", () => {
    const view: WorkView = { presence: { state: "thinking" }, steps: [{ kind: "device", state: "running" }], runs: [] };
    expect(workOnMac([mac()], view)).toEqual(NO_WORK);
    expect(workOnMac([mac({ acting: "mail" }), mac({ hostId: "mac-2", acting: "notes" })], view)).toEqual(NO_WORK);
    // a Chrome at work is not a Mac acting
    expect(workOnMac([mac(), { ...chrome, acting: "chrome" } as ListedHost], view)).toEqual(NO_WORK);
  });
});

describe("a new link", () => {
  it("is told for a week, until it's seen, newest first, and only for Macs", () => {
    const fresh = mac({ hostId: "mac-new", linkedAt: NOW - HOUR, label: "Air" });
    const older = mac({ hostId: "mac-old", linkedAt: NOW - 3 * 24 * HOUR });
    const stale = mac({ hostId: "mac-stale", linkedAt: NOW - NEW_LINK_MS });
    const hosts = [older, stale, fresh, { ...chrome, linkedAt: NOW - HOUR } as ListedHost];
    expect(newLinks(hosts, new Set(), NOW).map((host) => host.hostId)).toEqual(["mac-new", "mac-old"]);
    expect(newLinks(hosts, new Set(["mac-new"]), NOW).map((host) => host.hostId)).toEqual(["mac-old"]);
  });

  it("says the Mac's name, or how many", () => {
    expect(newLinkWords([mac({ label: "Air" })], "Dex")).toEqual({ title: "Air was linked", line: "Dex can work there in the apps you chose on it." });
    expect(newLinkWords([mac(), mac()], "Dex")?.title).toBe("2 Macs were linked");
    expect(newLinkWords([], "Dex")).toBeUndefined();
  });
});

describe("a linked PC", () => {
  const pc = (extra: Partial<ListedHost> = {}): ListedHost => mac({ hostId: "pc-1", platform: "windows", label: "Desk", ...extra });

  // breaks if the list keeps only `macos` hosts: a PC then can't be paused, stopped or removed from the phone
  it("is listed with the Macs, as a device host is, and a Chrome still isn't", () => {
    expect(macsOf([mac(), pc(), chrome]).map((host) => host.hostId)).toEqual(["mac-1", "pc-1"]);
  });

  // breaks if a computer asleep is always "Your Mac"
  it("is 'Your PC' while it is asleep and lists no name", () => {
    expect(macTitle(pc({ state: "offline", label: undefined }))).toBe("Your PC");
    expect(macRow(pc({ state: "offline", label: undefined }), { now: NOW, pausing: new Map(), work: NO_WORK }).title).toBe("Your PC");
  });

  // breaks if new links are told for Macs alone, or counted as Macs whatever they are
  it("is told as a new link, and counted as a PC, or as a computer beside a Mac", () => {
    const fresh = pc({ linkedAt: NOW - HOUR });
    expect(newLinks([fresh], new Set(), NOW).map((host) => host.hostId)).toEqual(["pc-1"]);
    expect(newLinkWords([pc(), pc({ hostId: "pc-2" })], "Dex")?.title).toBe("2 PCs were linked");
    expect(newLinkWords([mac(), pc()], "Dex")?.title).toBe("2 computers were linked");
  });

  // breaks if Stop knows only the Mac's words for a task that waits on the person: your Sylo says "your PC" for one on a PC
  it("offers Stop for a task that waits for you on the PC acting", () => {
    const view: WorkView = { presence: { state: "idle" }, steps: [], runs: [{ runId: "r1", label: "Waiting for you on your PC", steps: [] }] };
    expect(workOnMac([pc({ acting: "chrome" })], view)).toEqual({ turn: false, runs: ["r1"] });
  });
});
