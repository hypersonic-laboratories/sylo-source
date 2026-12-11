import { describe, expect, it } from "vitest";

import { movedHint } from "./hint";

describe("what Manage apps says after a move that gave a place up", () => {
  it("names the app and says nothing when none moved, on both surfaces", () => {
    expect(movedHint(null, "bar")).toBeNull();
    expect(movedHint(null, "rail")).toBeNull();
  });

  it("says the tab bar and the sidebar on a phone", () => {
    expect(movedHint("Mepedia", "bar")).toBe("The tab bar is full. Mepedia moves to your sidebar.");
  });

  it("says the rail and the divider beside the rail, never a tab bar, a sidebar or a phone", () => {
    const line = movedHint("Mepedia", "rail");
    expect(line).toBe("The rail is full. Mepedia moves below the divider.");
    expect(line).not.toMatch(/tab bar|sidebar|phone/i);
  });
});
