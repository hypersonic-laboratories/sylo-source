import { beforeEach, describe, expect, it, vi } from "vitest";

// The tab the iOS shell shows is read from the URL's segments. React fails a component whose hooks
// aren't the same hooks in the same order every render ("Rendered fewer hooks than expected"), so the hook is called under a dispatcher that
// holds its hooks as React does and throws what React throws.

const { shared, holding } = vi.hoisted(() => {
  const shared = { segments: [] as string[] };
  /** A hook that holds one state, as the real ones it stands in for (a navigation store read) hold at least one. */
  const holding = async <T>(value: () => T) => {
    const { useState } = await import("react");
    return (): T => {
      useState(0);
      return value();
    };
  };
  return { shared, holding };
});

vi.mock("expo-router", async () => {
  const useSegments = await holding(() => shared.segments);
  return { useSegments };
});

vi.mock("@/release", () => ({
  RELEASE: { tabs: { chat: true, feed: true, ideas: true, today: true, things: true, library: true, mepedia: true }, chat: { accessory: false }, apps: {} },
}));

import { useShownTab } from "./tabs";

type Dispatcher = Record<string, (...args: never[]) => unknown>;
const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const react = (await import("react")) as unknown as Record<string, Record<string, { H: Dispatcher | null }> | undefined>;

/** A hook mounted as React mounts one, and each call a render: the slots it took last render must be the ones it takes now. */
function mounted<T>(hook: () => T) {
  let held: string[] | undefined;
  return (): T => {
    const slots: string[] = [];
    const dispatcher: Dispatcher = {
      useState: ((start: unknown) => {
        const was = held?.[slots.length];
        if (held && was !== "state") throw new Error(`Hook order changed: ${was} then state`);
        slots.push("state");
        return [start, () => {}];
      }) as never,
    };
    const internals = react[INTERNALS] ?? react.default?.[INTERNALS];
    if (!internals) throw new Error("React has no dispatcher to hold");
    const outer = internals.H;
    internals.H = dispatcher;
    try {
      const out = hook();
      if (held && slots.length < held.length) {
        throw new Error("Rendered fewer hooks than expected. This may be caused by an accidental early return statement.");
      }
      if (held && slots.length > held.length) throw new Error("Rendered more hooks than during the previous render.");
      held = slots;
      return out;
    } finally {
      internals.H = outer;
    }
  };
}

beforeEach(() => {
  shared.segments = ["(app)", "today"];
});

describe("the tab the iOS shell shows", () => {
  it("is the URL's tab", () => {
    const render = mounted(useShownTab);
    expect(render()).toBe("today");
    shared.segments = ["(app)", "chat"];
    expect(render()).toBe("chat");
  });

  it("names Drive by its app id (library) whether its route is read from the navigator or the URL", () => {
    const render = mounted(useShownTab);
    shared.segments = ["(app)", "drive", "porter-k7q2"];
    expect(render()).toBe("library");
  });

  it("is null outside the tabs", () => {
    shared.segments = ["settings"];
    expect(mounted(useShownTab)()).toBeNull();
  });
});
