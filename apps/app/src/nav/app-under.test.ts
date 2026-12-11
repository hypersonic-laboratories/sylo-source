import { describe, expect, it } from "vitest";

import { opensWithoutApp } from "./app-under";

describe("a route opened alone over the app", () => {
  it("is each route that lies over the app: the live browser, a task, a routine, an idea, the notes, the feed's instructions, the history, a report's reply, the Mac set-up, the app list", () => {
    for (const first of ["browser", "task", "routine", "idea", "notes", "feed-instructions", "history", "report-reply", "mac-setup", "manage-apps"]) {
      expect(opensWithoutApp([first]), first).toBe(true);
    }
    expect(opensWithoutApp(["task", "[id]"])).toBe(true);
  });

  it("is not the app itself, its entry, onboarding or Settings (which draws its own backdrop)", () => {
    expect(opensWithoutApp([])).toBe(false);
    expect(opensWithoutApp(["index"])).toBe(false);
    expect(opensWithoutApp(["(app)", "chat"])).toBe(false);
    expect(opensWithoutApp(["(onboarding)", "phone"])).toBe(false);
    expect(opensWithoutApp(["settings", "index"])).toBe(false);
  });
});
