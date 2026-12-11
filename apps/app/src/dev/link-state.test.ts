import { describe, expect, it } from "vitest";

import { getLinkState, stateFromUrl, subscribeLinkState, takeLinkUrl } from "./link-state";

describe("stateFromUrl", () => {
  it("reads the dev state of a chat deep link", () => {
    expect(stateFromUrl("sylo://chat?state=task-card&_headless=1")).toBe("task-card");
    expect(stateFromUrl("sylo://chat?_headless=1&state=ui-sources-card")).toBe("ui-sources-card");
  });
  it("is null without one", () => {
    expect(stateFromUrl("sylo://chat")).toBeNull();
    expect(stateFromUrl("sylo://chat?state=")).toBeNull();
  });
});

describe("link state store", () => {
  it("tells a subscriber of each link, the same state again included", () => {
    const seen: number[] = [];
    const off = subscribeLinkState(() => seen.push(getLinkState().seq));
    takeLinkUrl("sylo://chat?state=task-card");
    takeLinkUrl("sylo://chat?state=task-card");
    takeLinkUrl("sylo://chat");
    off();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0] + 1);
    expect(getLinkState().state).toBe("task-card");
  });
});
