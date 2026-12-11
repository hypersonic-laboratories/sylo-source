// The clipboard clear: it removes what Sylo copied only while the clipboard still holds it, and leaves what the person copied since.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  os: "android",
  appState: "active",
  clipboard: "" as string,
  writes: [] as string[],
  options: [] as unknown[],
  /** What the platform answers to a write: false is a refusal (a browser whose tap is too old), "throws" an exception. */
  accepts: true as boolean | "throws",
  readable: true,
  native: null as null | Record<string, unknown>,
  listeners: [] as ((state: string) => void)[],
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return world.os;
    },
  },
  AppState: {
    get currentState() {
      return world.appState;
    },
    addEventListener: (_: string, fn: (state: string) => void) => {
      world.listeners.push(fn);
    },
  },
}));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string, options?: unknown) => {
    world.options.push(options);
    if (world.accepts === "throws") throw new Error("SecurityException");
    if (world.accepts === false) return false;
    world.clipboard = text;
    world.writes.push(text);
    return true;
  },
  getStringAsync: async () => {
    if (!world.readable) throw new Error("not allowed");
    return world.clipboard;
  },
}));
vi.mock("../../../modules/sylo-pasteboard", () => ({
  get SyloPasteboard() {
    return world.native;
  },
}));

async function load() {
  vi.resetModules();
  return import("./clipboard.ts");
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(world, {
    os: "android",
    appState: "active",
    clipboard: "",
    writes: [],
    options: [],
    accepts: true,
    readable: true,
    native: null,
    listeners: [],
  });
});
afterEach(() => vi.useRealTimers());

describe("the timer's clear", () => {
  it("clears what it copied when the clipboard still holds it", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.clipboard).toBe("");
  });

  it("leaves what the person copied since", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    world.clipboard = "a note from another app";
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.clipboard).toBe("a note from another app");
  });

  it("clears without reading where the app is behind, since a phone refuses the read then", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    world.appState = "background";
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.clipboard).toBe("");
  });

  it("clears the number only once when the read fails", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    world.readable = false;
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.writes.filter((each) => each === "")).toHaveLength(1);
  });

  it("does not clear a newer copy of Sylo's at the older one's time", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("one");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS / 2);
    await copySecret("two");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS / 2);
    expect(world.clipboard).toBe("two");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS / 2);
    expect(world.clipboard).toBe("");
  });
});

describe("Android's labelled clip", () => {
  it("is set and removed by the module, with no timer and no read of the clipboard", async () => {
    const setSecret = vi.fn(async () => "token");
    const clearStale = vi.fn(async () => false);
    world.native = { setSecret, clearIfOurs: vi.fn(), clearStale };
    world.readable = false;
    const { copySecret, CLEAR_AFTER_MS } = await load();
    expect(await copySecret("4242424242424242")).toBe(true);
    expect(setSecret).toHaveBeenCalledWith("4242424242424242", CLEAR_AFTER_MS / 1000);
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.writes).toEqual([]);
  });

  it("removes a stale copy when the app comes back", async () => {
    const clearStale = vi.fn(async () => true);
    world.native = { setSecret: async () => "token", clearIfOurs: vi.fn(), clearStale };
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("x");
    clearStale.mockClear();
    for (const listener of world.listeners) listener("active");
    expect(clearStale).toHaveBeenCalledWith(CLEAR_AFTER_MS / 1000);
  });
});

describe("Android's labelled clip, when the app was closed and comes back", () => {
  it("removes a stale copy as the module loads, and asks again after the window has its focus", async () => {
    const clearStale = vi.fn(async () => false);
    world.native = { setSecret: async () => "token", clearIfOurs: vi.fn(), clearStale };
    await load();
    expect(clearStale).toHaveBeenCalledTimes(1);
    // a cold start gets no "active" event: the first ask came before the window had its focus, so there is a second one
    await vi.advanceTimersByTimeAsync(800);
    expect(clearStale).toHaveBeenCalledTimes(2);
    for (const listener of world.listeners) listener("active");
    expect(clearStale).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(800);
    expect(clearStale).toHaveBeenCalledTimes(4);
    for (const listener of world.listeners) listener("background");
    expect(clearStale).toHaveBeenCalledTimes(4);
  });
});

describe("the timer's clear, an empty read", () => {
  it("is a refused read, not proof of another copy: the number is still cleared", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("4242424242424242");
    world.clipboard = "";
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.writes).toEqual(["4242424242424242", ""]);
  });
});

describe("iOS", () => {
  it("leaves the expiry to the system", async () => {
    world.os = "ios";
    const setSecret = vi.fn(async () => undefined);
    world.native = { setSecret, clear: vi.fn() };
    const { copySecret } = await load();
    await copySecret("4242424242424242");
    expect(setSecret).toHaveBeenCalledWith("4242424242424242", 60);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(world.writes).toEqual([]);
  });
});

describe("a copy that says what happened", () => {
  it("is true over a clipboard that took it, and marks it sensitive on Android", async () => {
    const { copySecret } = await load();
    expect(await copySecret("4242424242424242")).toBe(true);
    expect(world.clipboard).toBe("4242424242424242");
    expect(world.options).toEqual([{ android: { isSensitive: true } }]);
  });

  it("is false when the platform refuses the write, and starts no clear", async () => {
    world.accepts = false;
    const { copySecret, CLEAR_AFTER_MS } = await load();
    expect(await copySecret("4242424242424242")).toBe(false);
    world.accepts = true;
    world.clipboard = "something the person copied";
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS * 2);
    expect(world.clipboard).toBe("something the person copied");
    expect(world.writes).toEqual([]);
  });

  it("is false when the write throws", async () => {
    world.accepts = "throws";
    const { copySecret } = await load();
    expect(await copySecret("4242424242424242")).toBe(false);
  });

  it("on the web is false for a refused write, and true with its clear still to come for an accepted one", async () => {
    world.os = "web";
    world.accepts = false;
    const { copySecret, CLEAR_AFTER_MS } = await load();
    expect(await copySecret("4242424242424242")).toBe(false);
    world.accepts = true;
    expect(await copySecret("4242424242424242")).toBe(true);
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.clipboard).toBe("");
  });

  it("clears what it copied through the same writer, and leaves a note the person copied since", async () => {
    const { copySecret, CLEAR_AFTER_MS } = await load();
    await copySecret("one");
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.writes).toEqual(["one", ""]);
    await copySecret("two");
    world.clipboard = "a note";
    await vi.advanceTimersByTimeAsync(CLEAR_AFTER_MS);
    expect(world.clipboard).toBe("a note");
  });

  it("native modules answer for themselves: a refused native write is false", async () => {
    world.os = "ios";
    world.native = { setSecret: async () => Promise.reject(new Error("no")), clear: vi.fn() };
    const { copySecret } = await load();
    expect(await copySecret("4242424242424242")).toBe(false);
  });
});
