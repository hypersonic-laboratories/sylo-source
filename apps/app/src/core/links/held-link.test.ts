// The activity's record of the link that opened the app (./held-link.ts) over a fake of expo-linking's native module: a link that arrives after
// the app started is still heard, a link is taken once, and where there is no record every link is the caller's.
import { beforeEach, describe, expect, test, vi } from "vitest";

type Listener = (event: { url?: string | null }) => void;
const fake = vi.hoisted(() => ({
  platform: { OS: "android" },
  held: null as string | null,
  listener: undefined as undefined | ((event: { url?: string | null }) => void),
  present: true,
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: fake.platform }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () =>
    fake.present
      ? {
          // biome-ignore lint/style/useNamingConvention: expo-linking's own names.
          getLinkingURL: () => fake.held,
          // biome-ignore lint/style/useNamingConvention: expo-linking's own names.
          clearInitialURL: () => {
            fake.held = null;
          },
          addListener: (_event: string, listener: Listener) => {
            fake.listener = listener;
            return { remove() {} };
          },
        }
      : null,
}));

const CARD = "sylo-dev://notice?k=card&t=side-x&c=ask-1";
const OTHER = "sylo-dev://notice?k=card&t=side-y&c=ask-2";

/** A fresh copy of the module: it subscribes as it loads. */
async function load() {
  vi.resetModules();
  return import("./held-link.ts");
}

/** The native side: a new intent stores its link, then tells whoever observes. */
function arrives(url: string) {
  fake.held = url;
  fake.listener?.({ url });
}

beforeEach(() => {
  fake.platform.OS = "android";
  fake.present = true;
  fake.held = null;
  fake.listener = undefined;
});

describe("the link the activity holds", () => {
  test("a link that arrives after start reaches the first listener even when it subscribed later", async () => {
    const { onLinkArrived } = await load();
    arrives(CARD);
    const heard: string[] = [];
    onLinkArrived((link) => heard.push(link));
    expect(heard).toEqual([CARD]);
    // told once: a second listener finds nothing waiting, and a link while one listens goes to it directly
    const other: string[] = [];
    onLinkArrived((link) => other.push(link));
    expect(other).toEqual([]);
    arrives("sylo-dev://notice?k=task");
    expect(heard).toEqual([CARD, "sylo-dev://notice?k=task"]);
  });

  test("a listener that stopped is not told, and the link waits for the next", async () => {
    const { onLinkArrived } = await load();
    const heard: string[] = [];
    const stop = onLinkArrived((link) => heard.push(link));
    stop();
    arrives(CARD);
    expect(heard).toEqual([]);
    onLinkArrived((link) => heard.push(link));
    expect(heard).toEqual([CARD]);
  });

  test("takeHeld is true once for the held link and clears the record", async () => {
    const { heldLink, takeHeld } = await load();
    fake.held = CARD;
    expect(heldLink()).toBe(CARD);
    expect(takeHeld(CARD)).toBe(true);
    expect(fake.held).toBeNull();
    expect(heldLink()).toBeNull();
    expect(takeHeld(CARD)).toBe(false);
  });

  test("takeHeld is false for a link the record does not hold, and leaves the record", async () => {
    const { takeHeld } = await load();
    fake.held = CARD;
    expect(takeHeld(OTHER)).toBe(false);
    expect(fake.held).toBe(CARD);
    // the router may hand a path where the record holds the whole address
    expect(takeHeld("/notice?k=card&t=side-x&c=ask-1")).toBe(true);
  });

  test("a notice link opens its target once, whichever channel hears it first", async () => {
    const { routeNotice } = await load();
    fake.held = CARD;
    const opened: unknown[] = [];
    expect(routeNotice(CARD, (target) => opened.push(target))).toBe("/chat");
    expect(routeNotice(CARD, (target) => opened.push(target))).toBe("/chat");
    expect(opened).toEqual([{ seq: 0, thread: "side-x", card: { id: "ask-1" } }]);
    // a link that is not a notice is left alone and kept
    fake.held = "sylo-dev://pair?x=1";
    expect(routeNotice("sylo-dev://pair?x=1", () => undefined)).toBeUndefined();
    expect(fake.held).toBe("sylo-dev://pair?x=1");
  });

  test.each([
    ["ios", true],
    ["web", true],
    ["android", false],
  ])("on %s with no record: nothing held, every link is the caller's (%s)", async (os, present) => {
    fake.platform.OS = os;
    fake.present = present;
    const { heldLink, takeHeld, onLinkArrived } = await load();
    expect(heldLink()).toBeNull();
    expect(takeHeld(CARD)).toBe(true);
    expect(takeHeld(CARD)).toBe(true);
    expect(onLinkArrived(() => undefined)).toBeTypeOf("function");
    expect(fake.listener).toBeUndefined();
  });
});
