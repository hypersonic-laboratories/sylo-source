// What setup's last page and the Start over note promise must be true: the login line only when the Mac opens Sylo at login now, and no
// prompt for a permission that has none.
import { describe, expect, it } from "vitest";

import { APPS_ACCESS, BROWSER_ACCESS, FILES, folderClassTitle, folderPart, offLimitsNote, SETUP, START_OVER } from "./words";

describe("setup's last page", () => {
  it("says Sylo opens at login only when it does, and where to turn that off", () => {
    expect(SETUP.done.linked(true)).toContain("Sylo opens when you log in");
    expect(SETUP.done.linked(true)).toContain("Settings");
    expect(SETUP.done.linked(false)).not.toMatch(/log in|login/i);
    expect(SETUP.done.linked(false)).toContain("What’s on my calendar tomorrow?");
  });
});

describe("Start over", () => {
  it("does not promise a prompt: Full Disk Access has none, so the person presses Enable", () => {
    expect(START_OVER.done).not.toMatch(/asks|prompt/i);
    expect(START_OVER.done).toContain("Enable");
  });
});

describe("Browser access", () => {
  it("says what the extension is for in plain words, never the banned names", () => {
    const line = BROWSER_ACCESS.short("your Sylo");
    expect(line).toContain("sites you're signed in to");
    expect(line).toContain("block the cloud browser");
    expect(
      [BROWSER_ACCESS.title, line, BROWSER_ACCESS.waiting(true), BROWSER_ACCESS.waiting(false), BROWSER_ACCESS.add, BROWSER_ACCESS.connect].join(" "),
    ).not.toMatch(/agent|assistant|bot|—/i);
  });
});

describe("Apps", () => {
  it("names the apps macOS asks about, says it asks once for each, and never the banned names", () => {
    const line = APPS_ACCESS.short("your Sylo");
    for (const app of ["Notes", "Mail", "Messages"]) expect(line).toContain(app);
    // Calendar has its own question at first use, and no feature drives Reminders or Finder: no question is asked for them.
    for (const app of ["Calendar", "Reminders", "Finder"]) expect(line).not.toContain(app);
    expect(line).toContain("macOS asks once for each");
    expect([APPS_ACCESS.title, line, APPS_ACCESS.allow, APPS_ACCESS.done].join(" ")).not.toMatch(/\bagent\b|\bassistant\b|\bbot\b|—/i);
  });
});

describe("Files", () => {
  it("says what Full Disk Access adds, calls it off only when the Mac says so, and offers nothing to choose", () => {
    expect(FILES.line("Sylo", "granted")).toBe(FILES.on("Sylo"));
    expect(FILES.line("Sylo", "notGranted")).toBe(FILES.off("Sylo"));
    expect(FILES.line("Sylo", "denied")).toBe(FILES.off("Sylo"));
    expect(FILES.line("Sylo", "unknown")).toBe(FILES.unknown("Sylo"));
    expect(FILES.on("Sylo")).toContain("because Full Disk Access is on");
    for (const line of [FILES.on("Sylo"), FILES.off("Sylo"), FILES.unknown("Sylo")]) {
      expect(line).toContain("Full Disk Access");
      expect(line).not.toContain("starts in your Sylo folder");
      expect(line).not.toMatch(/—|\bagent\b|\bassistant\b|\bbot\b|Add a folder|Keep|above|Turn on/i);
    }
    expect(FILES.unknown("Sylo")).not.toMatch(/off|not on/i);
  });
});

describe("a folder's bin on a Mac", () => {
  it("is the Trash", () => {
    expect(folderClassTitle().delete).toBe("Move to the Trash");
    expect(folderPart().delete).toEqual({ allow: "Moves to the Trash", ask: "Asks before the Trash", deny: "Never trashes" });
  });

  it("keeps the Library off limits, in every folder", () => {
    expect(offLimitsNote()).toBe("Hidden files and your Library stay off limits, in every folder.");
  });
});
