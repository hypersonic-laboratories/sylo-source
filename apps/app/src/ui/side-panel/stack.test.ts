import { describe, expect, it } from "vitest";

import { frontPanel, type PanelEntry, panelStanding, registerPanel, roomFor, setAway, setExpanded, unregisterPanel } from "./stack";

const open = (stack: readonly PanelEntry[], id: string, kind: "browser" | "detail" = "detail") => registerPanel(stack, { id, kind });
const leftOver = (stack: readonly PanelEntry[], id: string) => registerPanel(stack, { id, kind: "detail", quiet: true });

describe("panels in the one side panel", () => {
  it("shows the only panel, and it takes the room", () => {
    const stack = open([], "task");
    expect(panelStanding(stack, "task")).toBe("show");
    expect(roomFor(stack, 480)).toBe(480);
  });

  it("gives the page nothing while none is open", () => {
    expect(roomFor([], 480)).toBe(0);
    expect(frontPanel([])).toBeUndefined();
  });

  it("swaps a detail for the next one: the first is dropped and closes itself once it is in front again", () => {
    const stack = open(open([], "a"), "b");
    expect(panelStanding(stack, "b")).toBe("show");
    expect(panelStanding(stack, "a")).toBe("wait");
    const after = unregisterPanel(stack, "b");
    expect(panelStanding(after, "a")).toBe("close");
    expect(roomFor(after, 480)).toBe(0);
  });

  it("keeps the live browser waiting behind a detail, and shows it again when the detail closes", () => {
    const stack = open(open([], "browser", "browser"), "task");
    expect(panelStanding(stack, "task")).toBe("show");
    expect(panelStanding(stack, "browser")).toBe("wait");
    const after = unregisterPanel(stack, "task");
    expect(panelStanding(after, "browser")).toBe("show");
    expect(roomFor(after, 480)).toBe(480);
  });

  it("drops a detail when the browser opens over it", () => {
    const stack = open(open([], "task"), "browser", "browser");
    expect(panelStanding(stack, "browser")).toBe("show");
    expect(panelStanding(unregisterPanel(stack, "browser"), "task")).toBe("close");
  });

  it("keeps the browser through a swap of the details in front of it, and drops each detail under the newest", () => {
    const stack = open(open(open([], "browser", "browser"), "a"), "b");
    expect(stack.map((e) => [e.id, e.dropped])).toEqual([
      ["browser", false],
      ["a", true],
      ["b", false],
    ]);
    const closed = unregisterPanel(unregisterPanel(stack, "b"), "a");
    expect(panelStanding(closed, "browser")).toBe("show");
  });

  it("registering a panel again moves it to the front without duplicating it", () => {
    const stack = open(open(open([], "a"), "b"), "a");
    expect(stack.map((e) => e.id)).toEqual(["b", "a"]);
  });

  it("gives the page back its room while the front panel is expanded over it", () => {
    const stack = setExpanded(open([], "reader"), "reader", true);
    expect(roomFor(stack, 480)).toBe(0);
    expect(roomFor(setExpanded(stack, "reader", false), 480)).toBe(480);
  });
});

describe("a closed browser's view, the panel of what a task left", () => {
  it("shows as any panel does when none is open", () => {
    const stack = leftOver([], "closed");
    expect(panelStanding(stack, "closed")).toBe("show");
    expect(roomFor(stack, 480)).toBe(480);
  });

  it("does not come back uninvited when a detail opened over it closes: it closes itself, as a swapped-out detail does", () => {
    const stack = open(leftOver([], "closed"), "task");
    expect(panelStanding(stack, "closed")).toBe("wait");
    expect(panelStanding(unregisterPanel(stack, "task"), "closed")).toBe("close");
  });

  it("leaves the detail being read in front when the live browser behind it ends and its closed view mounts", () => {
    const behind = open(open([], "live", "browser"), "detail");
    const ended = leftOver(unregisterPanel(behind, "live"), "closed");
    expect(panelStanding(ended, "detail")).toBe("show");
    expect(panelStanding(ended, "closed")).toBe("wait");
    expect(roomFor(ended, 480)).toBe(480);
    // and the closed view is gone with the detail, not shown after it
    expect(panelStanding(unregisterPanel(ended, "detail"), "closed")).toBe("close");
  });

  it("is a detail that a later detail swaps out, never a browser that waits behind it", () => {
    const stack = open(leftOver([], "closed"), "task");
    expect(stack.find((e) => e.id === "closed")?.kind).toBe("detail");
    expect(stack.find((e) => e.id === "closed")?.dropped).toBe(true);
  });
});

describe("a panel on a tab that is not on show", () => {
  it("takes no room, no front place and no standing while its tab is left behind", () => {
    const stack = setAway(open([], "reader"), "reader", true);
    expect(roomFor(stack, 480)).toBe(0);
    expect(frontPanel(stack)).toBeUndefined();
    expect(panelStanding(stack, "reader")).toBe("wait");
  });

  it("is not dropped by a panel that opens on another tab meanwhile, and is in front again when its tab is", () => {
    const left = setAway(open([], "reader"), "reader", true);
    const stack = open(left, "idea");
    expect(panelStanding(stack, "idea")).toBe("show");
    expect(stack.find((e) => e.id === "reader")?.dropped).toBe(false);
    const closed = unregisterPanel(stack, "idea");
    expect(roomFor(closed, 480)).toBe(0);
    const back = setAway(closed, "reader", false);
    expect(panelStanding(back, "reader")).toBe("show");
    expect(roomFor(back, 480)).toBe(480);
  });

  it("swaps nothing out when it mounts on a tab that is not on show", () => {
    const stack = registerPanel(open([], "task"), { id: "reader", kind: "detail", away: true });
    expect(panelStanding(stack, "task")).toBe("show");
    expect(roomFor(stack, 480)).toBe(480);
  });

  it("leaves a panel alone when its tab is already as asked", () => {
    const stack = open([], "reader");
    expect(setAway(stack, "reader", false)).toEqual(stack);
    expect(setAway(stack, "nothing", true)).toEqual(stack);
  });
});
