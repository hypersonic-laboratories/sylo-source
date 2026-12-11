import { describe, expect, it } from "vitest";

import { stagesDrop } from "./drop-stage";

const on = (inside: boolean) => ({ closest: (selector: string) => (inside && selector.includes("dialog") ? {} : null) });

describe("which drops are staged on the chat", () => {
  it("stages a drop on the thread or the composer while Chat's tab is on show, with or without a task's panel over it", () => {
    // the panel is a route over the tabs: it does not change whether the tab is on show, so nothing here depends on it
    expect(stagesDrop(true, on(false), "/chat")).toBe(true);
    expect(stagesDrop(true, null, "/chat")).toBe(true);
  });

  it("does not stage a drop on another tab (the page still cancels it, so the browser stays on the app)", () => {
    expect(stagesDrop(false, on(false), "/chat")).toBe(false);
  });

  it("does not stage a drop that landed on a dialog over the page", () => {
    expect(stagesDrop(true, on(true), "/chat")).toBe(false);
  });

  it("stages under the routes that dock a panel beside Chat, and refuses under any other route over it", () => {
    for (const path of ["/chat", "/task/dev-run-3", "/idea", "/browser"]) expect(stagesDrop(true, on(false), path)).toBe(true);
    for (const path of ["/settings/emergency-kit", "/settings", "/call", "/email-draft", "/document", "/sylo", "/history", "/things/t-1"]) {
      expect(stagesDrop(true, on(false), path)).toBe(false);
    }
  });
});
