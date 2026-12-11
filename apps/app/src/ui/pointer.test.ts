// A computer's hover is read once, from the platform and the browser's own answer: a phone (native), and a browser on a touch screen, have none,
// so what lives on hover (a message's actions, ../features/chat/HoverActions.tsx) is never made there.
import { afterEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "web" as string }));
vi.mock("react-native", () => ({ Platform: platform }));

const withPointer = async (os: string, hovers: boolean | undefined) => {
  platform.OS = os;
  vi.stubGlobal("matchMedia", hovers === undefined ? undefined : (q: string) => ({ matches: hovers && q === "(hover: hover) and (pointer: fine)" }));
  vi.resetModules();
  return (await import("./pointer")).FINE_POINTER;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a fine pointer that hovers", () => {
  it("is a mouse or a trackpad on the web", async () => {
    expect(await withPointer("web", true)).toBe(true);
  });

  it("is never a phone, nor a browser on a touch screen", async () => {
    expect(await withPointer("ios", true)).toBe(false);
    expect(await withPointer("android", true)).toBe(false);
    expect(await withPointer("web", false)).toBe(false);
    expect(await withPointer("web", undefined)).toBe(false);
  });
});
