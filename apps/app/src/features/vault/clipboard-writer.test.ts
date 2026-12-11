// A secret reaches the clipboard only through the one honest writer (core/platform/device-clipboard), so "Copied" follows what the platform said, on the web too
// (where that writer is the browser one, not expo-clipboard). The writer is faked here and expo-clipboard's own write fails the test if it is reached.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  os: "web",
  held: "" as string,
  /** What the writer answers; false is a browser refusing a write that is too long after the tap. */
  lands: true,
  calls: [] as { text: string; sensitive: boolean | undefined }[],
  readable: false,
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return world.os;
    },
  },
  AppState: { currentState: "active", addEventListener: () => undefined },
}));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async () => {
    throw new Error("expo-clipboard was written to directly");
  },
  getStringAsync: async () => {
    if (!world.readable) throw new Error("not allowed");
    return world.held;
  },
}));
vi.mock("../../../modules/sylo-pasteboard", () => ({ SyloPasteboard: null }));
vi.mock("../../core/platform/device-clipboard", () => ({
  writeDeviceClipboard: async (text: string, options?: { sensitive?: boolean }) => {
    world.calls.push({ text, sensitive: options?.sensitive });
    if (!world.lands) return false;
    world.held = text;
    return true;
  },
}));

async function load() {
  vi.resetModules();
  return import("./clipboard.ts");
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(world, { os: "web", held: "", lands: true, calls: [], readable: false });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the Vault's copy goes through the one writer", () => {
  it("writes the secret marked sensitive, and is true only when it landed", async () => {
    const { copySecret } = await load();
    expect(await copySecret("4242424242424242")).toBe(true);
    expect(world.calls).toEqual([{ text: "4242424242424242", sensitive: true }]);
    world.lands = false;
    expect(await copySecret("4242424242424242")).toBe(false);
  });

  it("a refused copy starts no clear, so nothing is written a minute later", async () => {
    world.lands = false;
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS * 2);
    expect(world.calls).toHaveLength(1);
  });

  it("clears through it too, once, a minute after a copy that landed", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.calls.map((call) => call.text)).toEqual(["4242424242424242", ""]);
    expect(world.held).toBe("");
  });

  it("clears only a clipboard that still holds the secret, where it can look", async () => {
    world.readable = true;
    // a browser that has granted the page a read
    vi.stubGlobal("navigator", { permissions: { query: async () => ({ state: "granted" }) } });
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    world.held = "a note from another tab";
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.calls).toHaveLength(1);
    expect(world.held).toBe("a note from another tab");
  });
});
