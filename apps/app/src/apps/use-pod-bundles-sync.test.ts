// The pod apps' sync waits for the glyph pack (the web fetches it): no app is listed, and so no glyph chosen and kept, from a pack that isn't there. A pack that
// failed is asked for again, and the apps are listed once it is in, with no reload.
import { afterEach, describe, expect, it, vi } from "vitest";

import { POD_PACK } from "@/design/glyphs/pod-pack";

const net = vi.hoisted(() => ({ fail: true, asked: 0, synced: 0, effects: [] as (() => unknown)[] }));

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  // the hook's effect, run as a mount runs it
  const useEffect = (effect: () => unknown) => {
    net.effects.push(effect);
  };
  return { ...real, default: { ...real, useEffect }, useEffect };
});
vi.mock("@/session/session", () => ({ useSession: (pick: (s: { chat: object }) => unknown) => pick({ chat: {} }) }));
vi.mock("../release", async (importOriginal) => {
  const real = await importOriginal<typeof import("../release")>();
  return { ...real, RELEASE: { ...real.RELEASE, podBundles: true } };
});
vi.mock("./pod-bundles-sync", () => ({
  syncPodBundles: () => {
    net.synced += 1;
    return () => undefined;
  },
}));
vi.mock("@/design/glyphs/pod-pack-load", () => ({
  loadPack: () => {
    net.asked += 1;
    return net.fail ? Promise.reject(new Error("offline")) : Promise.resolve(POD_PACK);
  },
}));

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe("the pod apps' sync", () => {
  // breaks when the sync starts after a pack that failed: each app's art is chosen and kept with no drawing, an empty box until a reload
  it("lists no app from a pack that failed, asks for it again, and lists them once it is in", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { usePodBundlesSync } = await import("./use-pod-bundles-sync");
    usePodBundlesSync();
    const stop = net.effects[0]?.();
    await settle();
    expect(net.synced).toBe(0);
    net.fail = false;
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(net.asked).toBeGreaterThanOrEqual(2);
    expect(net.synced).toBe(1);
    (stop as (() => void) | undefined)?.();
  });
});
