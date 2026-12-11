import { manifestSchema } from "@sylo/bundle/manifest";
import { describe, expect, it } from "vitest";

import { activityLine, agoWords, detailCapabilities, newestFirst, scheduleStatus, withoutCapability, withRefusals } from "./detail";

const manifest = manifestSchema.parse({
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Limits",
  description: "d",
  by: "Your Sylo",
  can: ["Read"],
  cannot: ["Send"],
  app: {
    view: "view/index.html",
    capabilities: [
      { api: "files", why: "Keep a picture" },
      { api: "drive.read", why: "Read statements" },
      { api: "drive.write", why: "Save a report" },
    ],
  },
});
if (manifest.kind !== "app") throw new Error("not an app");

const held = {
  app: "usage",
  version: 1,
  capabilities: ["files", "drive.read", "drive.write"],
  folders: [
    { capability: "drive.read" as const, folders: ["Statements"] },
    { capability: "drive.write" as const, folders: ["Reports", "Taxes"] },
  ],
};

describe("detailCapabilities", () => {
  it("lists Drive (sensitive) first, with its reason, whether it is held and the folders it is limited to", () => {
    const list = detailCapabilities(manifest, held);
    expect(list.map((each) => each.api)).toEqual(["drive.read", "drive.write", "files"]);
    expect(list[0]).toMatchObject({ sensitive: true, allowed: true, why: "Read statements", scope: "Only in Statements" });
    expect(list[1]?.scope).toBe("Only in Reports, Taxes");
    expect(list[2]).toMatchObject({ sensitive: false, allowed: true });
    expect(list[2]?.scope).toBeUndefined();
  });

  it("marks what is not held as not allowed", () => {
    expect(detailCapabilities(manifest, undefined).every((each) => !each.allowed)).toBe(true);
    expect(detailCapabilities(manifest, { ...held, capabilities: ["files"], folders: undefined }).find((each) => each.api === "drive.read")?.allowed).toBe(
      false,
    );
  });
});

describe("withoutCapability", () => {
  it("takes one capability back and keeps the folders of the rest, so no remaining Drive grant widens to the whole Drive", () => {
    expect(withoutCapability(held, "files")).toEqual({ capabilities: ["drive.read", "drive.write"], folders: held.folders });
    expect(withoutCapability(held, "drive.read")).toEqual({ capabilities: ["files", "drive.write"], folders: [held.folders[1]] });
  });

  it("sends no folders when no Drive grant is left", () => {
    expect(withoutCapability({ ...held, capabilities: ["drive.read"], folders: [held.folders[0] as never] }, "drive.read")).toEqual({ capabilities: [] });
  });
});

describe("activity words", () => {
  it("says a call in plain words, flags one that did not go through, and shows no content", () => {
    expect(activityLine({ at: 1, method: "files.write", ok: true })).toBe("Saved a file");
    expect(activityLine({ at: 1, method: "net.fetch", ok: false })).toBe("net.fetch (didn't go through)");
  });

  it("says how long ago, and lists newest first", () => {
    const now = 10 * 60 * 60_000;
    expect(agoWords(now - 20_000, now)).toBe("just now");
    expect(agoWords(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(agoWords(now - 3 * 60 * 60_000, now)).toBe("3 h ago");
    expect(agoWords(now - 49 * 60 * 60_000, now)).toBe("2 d ago");
    expect(
      newestFirst([
        { at: 1, method: "a", ok: true },
        { at: 2, method: "b", ok: true },
      ]).map((each) => each.at),
    ).toEqual([2, 1]);
  });

  it("words a refused call by the code this device saw, and adds a refusal the pod never listed", () => {
    const lines = withRefusals(
      [
        { at: 1000, method: "ai.ask", ok: false },
        { at: 90_000, method: "files.read", ok: false },
      ],
      [
        { at: 2000, method: "ai.ask", code: "not_granted" },
        { at: 50_000, method: "notify", code: "unavailable" },
      ],
    );
    expect(lines.map((each) => activityLine(each))).toEqual([
      "ai.ask (not allowed)",
      "Notified you (your Sylo didn't answer)",
      "Read one of its files (didn't go through)",
    ]);
    expect(activityLine({ method: "net.fetch", ok: false, code: "limited" })).toBe("net.fetch (too many calls)");
  });
});

describe("scheduleStatus", () => {
  const allowed = { app: "usage", version: 1, capabilities: ["background"] };
  const told = (...states: ("kept" | "none" | "refused" | "full")[]) => ({
    type: "app_routines" as const,
    app: "usage",
    items: states.map((state, at) => ({ run: `run${at}`, state })),
  });

  it("says Runs while Sylo is open, with the button, where a signed schedule was not kept", () => {
    expect(scheduleStatus(allowed, told("none"))).toEqual({ line: "Runs while Sylo is open", keep: true });
    expect(scheduleStatus(allowed, told("kept", "refused"))).toEqual({ line: "Runs while Sylo is open", keep: true });
  });

  it("offers no button when the pod holds too many routines, and says all is well when every one is kept", () => {
    expect(scheduleStatus(allowed, told("full"))).toEqual({ line: "Runs while Sylo is open (too many routines)", keep: false });
    expect(scheduleStatus(allowed, told("kept"))).toEqual({ line: "Keeps running while your phone is closed", keep: false });
  });

  it("says nothing without background, without a word from the pod, or without a signed entry", () => {
    expect(scheduleStatus({ ...allowed, capabilities: ["files"] }, told("none"))).toBeUndefined();
    expect(scheduleStatus(undefined, told("none"))).toBeUndefined();
    expect(scheduleStatus(allowed, undefined)).toBeUndefined();
    expect(scheduleStatus(allowed, told())).toBeUndefined();
  });
});
