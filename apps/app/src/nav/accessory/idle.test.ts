// The accessory is a status, not an invitation: with nothing happening it draws nothing (the "Ask Sylo…" pill only jumped to Chat's composer).
import { describe, expect, it } from "vitest";

import { accessoryShown, heldView, NEWS_MS, quietOn, restingView } from "./resting";

describe("the accessory when nothing is happening", () => {
  it("is idle and shows nothing", () => {
    for (const mood of ["idle", "working", "needsYou", "listening"] as const) {
      const view = restingView("Sylo", mood);
      expect(view.kind).toBe("idle");
      expect(accessoryShown(view)).toBe(false);
    }
  });

  it("still says Sealed and Offline, which the person must know", () => {
    for (const mood of ["sealed", "offline"] as const) {
      const view = restingView("Sylo", mood);
      expect(view.kind).toBe("presence");
      expect(view.variant).toBe(mood);
      expect(accessoryShown(view)).toBe(true);
    }
    expect(restingView("Mo", "sealed").line).toBe("Mo is sealed · Unlock");
  });

  it("never offers to ask", () => {
    for (const mood of ["idle", "sealed", "offline"] as const) {
      const v = restingView("Sylo", mood);
      expect(`${v.line} ${v.short} ${v.a11yLabel} ${v.a11yHint}`).not.toMatch(/\bask\b/i);
    }
  });
});

describe("the view a fading capsule keeps", () => {
  const working = {
    ...restingView("Pip", "idle"),
    kind: "presence" as const,
    variant: "offline" as const,
    line: "Pip is offline",
    a11yLabel: "Pip is offline",
  };
  it("keeps the last view that showed while idle, and lets it go once your Sylo is renamed", () => {
    const idle = restingView("Pip", "idle");
    const shown = heldView({ view: idle, name: "Pip" }, working, "Pip");
    expect(shown.view).toBe(working);
    // idle again under the same name: the words stay to the end of the fade
    expect(heldView(shown, idle, "Pip")).toBe(shown);
    // renamed meanwhile: the old name is not spoken
    const renamed = restingView("Rex", "idle");
    expect(heldView(shown, renamed, "Rex")).toEqual({ view: renamed, name: "Rex" });
  });
});

describe("what floats over a list", () => {
  it("leaves Working and News to Tasks, which draws them in its rows, and speaks on every other tab", () => {
    expect(quietOn("things")).toBe(true);
    for (const tab of ["chat", "today", "feed", "ideas", "library", "mepedia", null, undefined] as const) expect(quietOn(tab)).toBe(false);
  });

  it("lets News go by itself, within a few seconds", () => {
    expect(NEWS_MS).toBeGreaterThanOrEqual(5000);
    expect(NEWS_MS).toBeLessThanOrEqual(10000);
  });
});
