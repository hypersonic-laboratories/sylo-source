import { describe, expect, it } from "vitest";
import type { UpdatePhase } from "./updater-core.ts";
import { actionFor, cardShows, checkWords, laterHolds, noticeWords, shouldAnnounce, stripPhase, updateWords } from "./words.ts";

describe("updateWords", () => {
  it("says the card's line and its one action", () => {
    expect(updateWords("available", "Sylo Dev", 0)).toEqual({ text: "New version ready", action: "Install" });
  });
  it("shows the percentage while downloading, with no action", () => {
    expect(updateWords("downloading", "Sylo Dev", 0.424)).toEqual({ text: "Downloading the update · 42%" });
    expect(updateWords("downloading", "Sylo Dev", 0.424, undefined, true)).toEqual({ text: "Waiting for a connection · 42%" });
  });
  it("names the app in the permission ask", () => {
    expect(updateWords("permission", "Sylo Dev", 1)).toEqual({ text: "Allow Sylo Dev to install updates", action: "Open Settings" });
  });
  it("says an error as given", () => {
    expect(updateWords("error", "Sylo Dev", 0, "The connection dropped.")).toEqual({ text: "The connection dropped.", action: "Try again" });
  });
});

describe("cardShows", () => {
  it("shows a newer build the moment it is found, with no wait for a restart", () => {
    expect(cardShows("available", true, false)).toBe(true);
  });
  it("hides for Later only, and a snooze never hides a step of getting the build", () => {
    expect(cardShows("available", true, true)).toBe(false);
    for (const phase of ["downloading", "verifying", "ready", "permission", "installing", "error"] as UpdatePhase[]) {
      expect(cardShows(phase, true, true)).toBe(true);
      expect(cardShows(phase, true, false)).toBe(true);
    }
  });
  it("is quiet while idle or current, and when the build on offer is not newer", () => {
    for (const phase of ["idle", "current"] as UpdatePhase[]) {
      expect(cardShows(phase, true, false)).toBe(false);
    }
    expect(cardShows("available", false, false)).toBe(false);
  });
  it("keeps an offer up while a check reads behind it, so the card never blinks", () => {
    expect(cardShows("checking", true, false)).toBe(true);
    expect(stripPhase("checking")).toBe("available");
    expect(stripPhase("downloading")).toBe("downloading");
    // nothing on offer: a check shows nothing
    expect(cardShows("checking", false, false)).toBe(false);
    expect(cardShows("checking", true, true)).toBe(false);
  });
});

describe("the notification", () => {
  it("is for a newer build on offer that was not announced yet, once", () => {
    expect(shouldAnnounce("available", 5184, undefined)).toBe(true);
    expect(shouldAnnounce("available", 5184, 5183)).toBe(true);
    expect(shouldAnnounce("available", 5184, 5184)).toBe(false);
    expect(shouldAnnounce("current", 5184, undefined)).toBe(false);
    expect(shouldAnnounce("available", undefined, undefined)).toBe(false);
  });
  it("names the build and the one thing to do, in plain words", () => {
    const { title, body } = noticeWords("Sylo Dev", 5184);
    expect(`${title} ${body}`).toBe("New version ready Sylo Dev build 5184 is ready. Open it and tap Install.");
    expect(`${title} ${body}`).not.toMatch(/agent|assistant|bot|\u2014/i);
  });
});

describe("actionFor", () => {
  it("maps each phase to the one thing its action does", () => {
    expect(actionFor("available")).toBe("update");
    expect(actionFor("error")).toBe("update");
    expect(actionFor("ready")).toBe("install");
    expect(actionFor("permission")).toBe("openPermission");
    expect(actionFor("downloading")).toBeUndefined();
  });
});

describe("checkWords", () => {
  const base = { phase: "current", manifest: null, progress: 0 } as const;
  it("says the result of a check in words", () => {
    expect(checkWords({ ...base, phase: "checking" }, false, "Sylo Dev", "13")).toBe("Checking…");
    expect(checkWords(base, false, "Sylo Dev", "13")).toBe("You're on the latest version, build 13.");
    expect(checkWords({ ...base, phase: "available" }, true, "Sylo Dev", "13")).toBe("A new Sylo Dev is ready.");
    expect(checkWords({ ...base, phase: "idle", checkError: "Couldn't check: no signal." }, false, "Sylo Dev", "13")).toBe("Couldn't check: no signal.");
  });
});

describe("laterHolds", () => {
  it("holds for the build Later was said to, and lets a newer build offer again", () => {
    expect(laterHolds(5184, 5184)).toBe(true);
    expect(laterHolds(5185, 5184)).toBe(false);
    expect(laterHolds(5184, undefined)).toBe(false);
    expect(laterHolds(undefined, 5184)).toBe(false);
  });
});
