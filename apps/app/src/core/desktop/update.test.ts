// The desktop window's update banner and what "Check for updates" says: when each shows, what it offers, and that ✕ holds only until the
// update changes.
import { describe, expect, it } from "vitest";

import type { UpdateStatus } from "./hands-commands.ts";
import {
  ASK_DOWNLOADING_MS,
  ASK_EVERY_MS,
  askAgainIn,
  BANNER_ACTION,
  bannerFor,
  checkLine,
  FAILED_LINE,
  finishing,
  gettingNewest,
  NO_PRESS,
  NOTHING_SHOWN_MS,
  nothingNew,
  PRESS_LOST_MS,
  PROBLEM_ACTION,
  PROBLEM_LINE,
  type Press,
  restarting,
  settlePress,
  shownStatus,
  updateWaiting,
} from "./update.ts";

const READY: UpdateStatus = { state: "ready", version: "1.4.1" };

describe("the update banner", () => {
  it("shows nothing while there is nothing for the person to do", () => {
    for (const status of [
      undefined,
      { state: "current" },
      { state: "downloading", version: "1.4.1", percent: 40 },
      { state: "failed", code: "signature", version: "1.4.1" },
    ] as const) {
      expect(bannerFor(status, undefined), JSON.stringify(status)).toBeNull();
    }
  });

  it("offers Restart once a build is ready, Move from a read-only place, and Download on a .deb", () => {
    expect(bannerFor(READY, undefined)).toEqual({ text: "A new version is ready", action: "restart", key: "ready:1.4.1" });
    expect(bannerFor({ state: "move" }, undefined)).toEqual({ text: "Move Sylo to Applications to update it", action: "move", key: "move" });
    expect(bannerFor({ state: "available", version: "1.4.1" }, undefined)).toEqual({
      text: "A new version is out",
      action: "download",
      key: "available:1.4.1",
    });
    expect(BANNER_ACTION).toEqual({ restart: "Restart", move: "Move", download: "Download" });
  });

  it("says a pressed restart waits for the Mac, with nothing to press or hide", () => {
    expect(bannerFor({ state: "waiting", version: "1.4.1" }, undefined)).toEqual({
      text: "Sylo restarts when your Mac is done",
      action: undefined,
      key: undefined,
    });
  });

  it("stays hidden after ✕ until the update changes", () => {
    expect(bannerFor(READY, "ready:1.4.1")).toBeNull();
    expect(bannerFor({ state: "ready", version: "1.4.2" }, "ready:1.4.1")?.text).toBe("A new version is ready");
    expect(bannerFor({ state: "available", version: "1.4.1" }, "ready:1.4.1")?.action).toBe("download");
  });

  it("says when its action came back undone, and keeps the action to try again", () => {
    expect(bannerFor(READY, undefined, "restart")).toEqual({ text: "Couldn’t restart just now. Try again.", action: "restart", key: "ready:1.4.1" });
    expect(bannerFor({ state: "move" }, undefined, "move")?.text).toBe("Couldn’t move Sylo. Drag it to Applications.");
    expect(bannerFor(READY, undefined, "download")?.text, "another action's failure says nothing here").toBe("A new version is ready");
  });

  it("never names the build: a staging build's name is a run number", () => {
    const staging: UpdateStatus = { state: "ready", version: "0.0.0-staging.1452" };
    expect(bannerFor(staging, undefined)?.text).toBe("A new version is ready");
    expect(bannerFor({ state: "waiting", version: "0.0.0-staging.1452" }, undefined)?.text).not.toContain("staging");
    expect(bannerFor({ state: "available", version: "0.0.0-staging.1452" }, undefined)?.text).not.toContain("staging");
  });

  it("says why a restart couldn't put the build in place, and offers what can be done instead", () => {
    for (const problem of ["permission", "space", "moved", "other"] as const) {
      const banner = bannerFor({ state: "ready", version: "1.4.1", problem }, undefined);
      expect(banner, problem).toEqual({ text: PROBLEM_LINE[problem], action: PROBLEM_ACTION[problem], key: "ready:1.4.1" });
    }
    expect(PROBLEM_ACTION).toEqual({ permission: "download", space: "restart", moved: undefined, other: "download" });
    // the reason stays on the line even when the press that was offered came back undone: it is why it did
    expect(bannerFor({ state: "ready", version: "1.4.1", problem: "space" }, undefined, "restart")?.text).toBe(PROBLEM_LINE.space);
    expect(bannerFor({ state: "ready", version: "1.4.1", problem: "other" }, "ready:1.4.1")).toBeNull();
    expect(bannerFor({ state: "ready", version: "1.4.1", problem: "other" }, undefined, "download")?.text).toBe("Couldn’t open the download page. Try again.");
  });

  it("names no one system in the reasons, since the updater runs on a Mac, Windows and Linux", () => {
    expect(PROBLEM_LINE.space).not.toMatch(/\bMac\b/);
    expect(gettingNewest()).toBe("Getting the newest version…");
  });

  it("asks the app often while a build downloads, and seldom otherwise", () => {
    expect(askAgainIn({ state: "downloading", version: "1.4.1", percent: undefined })).toBe(ASK_DOWNLOADING_MS);
    expect(askAgainIn(READY)).toBe(ASK_EVERY_MS);
    expect(askAgainIn(undefined)).toBe(ASK_EVERY_MS);
  });
});

describe("a press of Restart", () => {
  const Pressed: Press = { pressed: true, answeredAt: 1_000, nothingAt: undefined, failed: undefined };

  it("reads as under way from the press until the window goes, with nothing to press again", () => {
    expect(bannerFor({ state: "restarting", version: "1.4.1" }, undefined)).toEqual({ text: restarting(), action: undefined, key: undefined });
    expect(bannerFor({ state: "restarting", version: undefined }, "ready:1.4.1")?.text, "✕ never hides it").toBe(restarting());
    expect(shownStatus(READY, Pressed), "the app hasn't caught up yet").toEqual({ state: "restarting", version: "1.4.1" });
    expect(shownStatus(READY, NO_PRESS)).toEqual(READY);
    for (const status of [READY, { state: "restarting", version: "1.4.1" }, { state: "waiting", version: "1.4.1", on: "sylo" }] as const) {
      expect(settlePress(Pressed, status, 1_000 + PRESS_LOST_MS - 1).pressed, JSON.stringify(status)).toBe(true);
    }
    expect(settlePress(Pressed, { state: "restarting", version: "1.4.1" }, 1_000 + 10 * PRESS_LOST_MS).pressed, "a long drain still holds").toBe(true);
  });

  it("stays on the line while the build it pressed for is downloaded first", () => {
    const downloading = { state: "downloading", version: "1.4.1", percent: undefined } as const;
    expect(settlePress(Pressed, downloading, 1_000 + 10 * PRESS_LOST_MS).pressed).toBe(true);
    expect(bannerFor(shownStatus(downloading, Pressed), undefined)).toEqual({ text: restarting(), action: undefined, key: undefined });
    expect(shownStatus(downloading, NO_PRESS), "a download nobody pressed for stays Settings' to show").toEqual(downloading);
    expect(bannerFor(downloading, undefined)).toBeNull();
  });

  it("says your Sylo finishes something first on the computer that hosts it", () => {
    expect(bannerFor({ state: "waiting", version: "1.4.1", on: "sylo" }, undefined)).toEqual({ text: finishing(), action: undefined, key: undefined });
    expect(finishing()).toContain("your Sylo");
  });

  it("ends when the app says it found nothing to install, and says so for a while", () => {
    const nothing = settlePress(Pressed, { state: "current" }, 5_000);
    expect(nothing).toEqual({ pressed: false, answeredAt: undefined, nothingAt: 5_000, failed: undefined });
    expect(bannerFor({ state: "current" }, undefined, undefined, true)).toEqual({ text: nothingNew(), action: undefined, key: undefined });
    expect(settlePress(nothing, { state: "current" }, 5_000 + NOTHING_SHOWN_MS).nothingAt, "then the line goes").toBeUndefined();
  });

  it("ends when the app says why it couldn't, and Restart or the reason comes back", () => {
    expect(settlePress(Pressed, { state: "failed", code: "download", version: undefined }, 2_000).pressed).toBe(false);
    expect(settlePress(Pressed, { state: "ready", version: "1.4.1", problem: "space" }, 2_000).pressed).toBe(false);
  });

  it("gives Restart back, saying it couldn't, when the app still reads ready long after it answered: the press was lost", () => {
    const lost = settlePress(Pressed, READY, 1_000 + PRESS_LOST_MS);
    expect(lost.pressed).toBe(false);
    expect(lost.failed).toBe("restart");
    expect(bannerFor(shownStatus(READY, lost), undefined, lost.failed)).toEqual({
      text: "Couldn’t restart just now. Try again.",
      action: "restart",
      key: "ready:1.4.1",
    });
    const awaited: Press = { ...Pressed, answeredAt: undefined };
    expect(settlePress(awaited, READY, 10 * PRESS_LOST_MS).pressed, "while the app's answer is awaited (it gets the newest build first)").toBe(true);
  });

  it("asks the app often while it is under way", () => {
    expect(askAgainIn({ state: "restarting", version: "1.4.1" })).toBe(ASK_DOWNLOADING_MS);
    expect(askAgainIn({ state: "waiting", version: "1.4.1", on: "sylo" })).toBe(ASK_DOWNLOADING_MS);
    expect(askAgainIn(READY, true)).toBe(ASK_DOWNLOADING_MS);
  });

  it("is never marked on the sidebar as one to act on", () => {
    expect(updateWaiting({ state: "restarting", version: "1.4.1" })).toBe(false);
  });
});

describe("Check for updates", () => {
  it("says nothing before it is asked, and Checking… while it asks", () => {
    expect(checkLine(false, undefined)).toBeUndefined();
    expect(checkLine(true, undefined)).toBe("Checking…");
    expect(checkLine(true, { checked: "none", status: { state: "current" } })).toBe("Checking…");
  });

  it("says what the check came to", () => {
    expect(checkLine(false, { checked: "none", status: { state: "current" } })).toBe("Sylo is up to date.");
    expect(checkLine(false, { checked: "failed", status: { state: "current" } })).toBe("Couldn’t check just now. Try again later.");
    expect(checkLine(false, { checked: "newer", status: { state: "downloading", version: "1.4.1", percent: undefined } })).toBe("Downloading Sylo 1.4.1…");
    expect(checkLine(false, { checked: "newer", status: READY })).toBe("Sylo 1.4.1 is ready.");
    expect(checkLine(false, { checked: "newer", status: { state: "waiting", version: "1.4.1" } })).toBe("Sylo 1.4.1 is ready.");
    expect(checkLine(false, { checked: "newer", status: { state: "restarting", version: "1.4.1" } })).toBe(restarting());
    expect(checkLine(false, { checked: "newer", status: { state: "available", version: "1.4.1" } })).toBe("Sylo 1.4.1 is out.");
    expect(checkLine(false, { checked: "newer", status: { state: "ready", version: "1.4.1", problem: "permission" } })).toBe(PROBLEM_LINE.permission);
    expect(checkLine(false, { checked: "newer", status: { state: "failed", code: "publisher", version: "1.4.1" } })).toBe(FAILED_LINE.publisher);
    expect(checkLine(false, { checked: "none", status: { state: "move" } })).toBe("Move Sylo to Applications first.");
  });

  it("never calls Sylo an agent, an assistant or a bot, and uses no em dash", () => {
    const words = [
      ...Object.values(FAILED_LINE),
      ...Object.values(PROBLEM_LINE),
      gettingNewest(),
      restarting(),
      finishing(),
      nothingNew(),
      bannerFor(READY, undefined)?.text,
      bannerFor({ state: "move" }, undefined)?.text,
    ].join(" ");
    expect(words).not.toMatch(/\b(agent|assistant|bot|machine)s?\b/i);
    expect(words).not.toContain("—");
  });
});

describe("the sidebar's mark for a waiting update", () => {
  it("marks a ready build and a .deb's newer version, and nothing else", () => {
    expect(updateWaiting(READY)).toBe(true);
    expect(updateWaiting({ state: "available", version: "1.4.1" })).toBe(true);
    for (const status of [
      undefined,
      { state: "current" },
      { state: "downloading", version: "1.4.1", percent: 3 },
      { state: "waiting", version: "1.4.1" },
    ] as const) {
      expect(updateWaiting(status), JSON.stringify(status)).toBe(false);
    }
  });
});
