import { beforeEach, describe, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => new Map<string, string>());
vi.mock("@/state/storage", () => ({
  kv: {
    getString: (key: string) => kept.get(key),
    set: (key: string, value: string) => kept.set(key, value),
    remove: (key: string) => kept.delete(key),
  },
}));

const { awayPanel, chooseWidth, closePanel, closeSidePanels, wayOut, dragWidth, openPanel, resetWidth, setPanelCloser, usePanelStore } = await import(
  "./store"
);

beforeEach(() => {
  kept.clear();
  usePanelStore.setState({ chosen: null, stack: [], start: 0 });
});

describe("the width the person chose", () => {
  it("is kept on this device and read back by the next session", async () => {
    chooseWidth(560);
    expect(usePanelStore.getState().chosen).toBe(560);
    expect(kept.get("sylo.panel.width")).toBe("560");
    vi.resetModules();
    const again = await import("./store");
    expect(again.usePanelStore.getState().chosen).toBe(560);
  });

  it("follows a drag on screen without keeping every step", () => {
    dragWidth(500);
    dragWidth(520);
    expect(usePanelStore.getState().chosen).toBe(520);
    expect(kept.has("sylo.panel.width")).toBe(false);
    chooseWidth(520);
    expect(kept.get("sylo.panel.width")).toBe("520");
  });

  it("goes back to the opening width on reset", () => {
    chooseWidth(600);
    resetWidth();
    expect(usePanelStore.getState().chosen).toBeNull();
    expect(kept.has("sylo.panel.width")).toBe(false);
  });

  it("ignores a stored value that is not a width", async () => {
    kept.set("sylo.panel.width", "banana");
    vi.resetModules();
    const again = await import("./store");
    expect(again.usePanelStore.getState().chosen).toBeNull();
  });
});

describe("the panel in front", () => {
  it("closes through the closer it left, and gives way only when one shows", () => {
    const closer = vi.fn();
    expect(closeSidePanels()).toBe(false);
    openPanel({ id: "a", kind: "detail" });
    setPanelCloser("a", closer);
    expect(closeSidePanels()).toBe(true);
    expect(closer).toHaveBeenCalledTimes(1);
    closePanel("a");
    setPanelCloser("a", null);
    expect(closeSidePanels()).toBe(false);
  });

  it("closes the live browser waiting behind a detail as well (Your Sylo opens on the same edge)", () => {
    const browser = vi.fn();
    const task = vi.fn();
    openPanel({ id: "browser", kind: "browser" });
    setPanelCloser("browser", browser);
    openPanel({ id: "task", kind: "detail" });
    setPanelCloser("task", task);
    expect(closeSidePanels()).toBe(true);
    expect(task).toHaveBeenCalledTimes(1);
    expect(browser).toHaveBeenCalledTimes(1);
  });

  it("gives way by a panel's own way out where it has one, not by its close (a browser opened from a task would return to the task)", () => {
    const close = vi.fn();
    const giveWay = vi.fn();
    openPanel({ id: "browser", kind: "browser" });
    setPanelCloser("browser", close, giveWay);
    expect(closeSidePanels()).toBe(true);
    expect(giveWay).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("closes a panel with no way of its own through its dismiss, as SidePanel registers it (a task, an idea, a file)", () => {
    const dismiss = vi.fn();
    openPanel({ id: "task", kind: "detail" });
    setPanelCloser("task", ...wayOut({ current: dismiss }, { current: undefined }));
    expect(closeSidePanels()).toBe(true);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("gives way by the panel's own onGiveWay when SidePanel registers one, and does not dismiss", () => {
    const dismiss = vi.fn();
    const giveWay = vi.fn();
    openPanel({ id: "browser", kind: "browser" });
    setPanelCloser("browser", ...wayOut({ current: dismiss }, { current: giveWay }));
    expect(closeSidePanels()).toBe(true);
    expect(giveWay).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("still closes the front panel through close when it gives no way out of its own", () => {
    const close = vi.fn();
    openPanel({ id: "task", kind: "detail" });
    setPanelCloser("task", close);
    expect(closeSidePanels()).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("leaves a panel on a tab that is not on show alone", () => {
    const reader = vi.fn();
    openPanel({ id: "reader", kind: "detail" });
    setPanelCloser("reader", reader);
    awayPanel("reader", true);
    expect(closeSidePanels()).toBe(false);
    expect(reader).not.toHaveBeenCalled();
  });

  it("leaves a swapped-out panel alone", () => {
    const first = vi.fn();
    openPanel({ id: "a", kind: "detail" });
    setPanelCloser("a", first);
    openPanel({ id: "b", kind: "detail" });
    closePanel("b");
    // a is in front again but dropped: it closes itself, the edge has nothing to give way
    expect(closeSidePanels()).toBe(false);
    expect(first).not.toHaveBeenCalled();
  });
});
