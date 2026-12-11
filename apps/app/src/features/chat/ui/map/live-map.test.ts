/**
 * A map in a card in the thread is built only while its message is on screen: the live view is the heavy part (./LiveMap), so a thread with five maps in
 * its history holds one or two native map views, not five.
 */
import { createElement, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../../fx/test-hook-root";
import { publishVisibleMessages, useCardLive } from "../card-live";

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  return { View: (p: object) => h("view", p) };
});
vi.mock("@/design", () => ({ useTheme: () => ({ colors: { bg: { sunken: "#eee" } } }) }));

const { LiveMap } = await import("./LiveMap");

const mounts = { built: 0, gone: 0 };
// a stand-in for the native view: built when it mounts, released when it goes
function Counted() {
  useEffect(() => {
    mounts.built += 1;
    return () => void (mounts.gone += 1);
  }, []);
  return null;
}

beforeEach(() => {
  mounts.built = 0;
  mounts.gone = 0;
  useCardLive.setState({ visible: [], briefs: [] });
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const card = (blockKey: string) => createElement(LiveMap, { blockKey, width: 300, height: 250, children: createElement(Counted) });

describe("the map in a card", () => {
  it("is not built while its message is off screen", () => {
    const root = hookRoot();
    root.render(createElement("div", null, [createElement("span", { key: "a" }, card("m1:0:0")), createElement("span", { key: "b" }, card("m2:0:0"))]));
    expect(mounts.built).toBe(0);
    root.unmount();
  });
  it("is built when its message comes on screen, and let go a moment after it leaves", () => {
    const root = hookRoot();
    root.render(card("m1:0:0"));
    publishVisibleMessages(["m1"]);
    root.flush();
    expect(mounts).toEqual({ built: 1, gone: 0 });
    publishVisibleMessages(["m2"]);
    root.flush();
    expect(mounts.gone).toBe(0);
    vi.advanceTimersByTime(2100);
    root.flush();
    expect(mounts).toEqual({ built: 1, gone: 1 });
    root.unmount();
  });
  it("is built where no list tracks the thread (a preview)", () => {
    useCardLive.setState({ visible: null });
    const root = hookRoot();
    root.render(card("m1:0:0"));
    expect(mounts.built).toBe(1);
    root.unmount();
  });
});
