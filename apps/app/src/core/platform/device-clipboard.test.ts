import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ result: true as boolean | "throws" | undefined, options: [] as unknown[] }));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (_text: string, options?: unknown) => {
    native.options.push(options);
    if (native.result === "throws") {
      throw new Error("SecurityException");
    }
    return native.result;
  },
}));

import { writeDeviceClipboard } from "./device-clipboard.ts";

describe("the phone's clipboard write reports what happened", () => {
  beforeEach(() => {
    native.result = true;
    native.options = [];
  });
  it("is true when the platform took the text", async () => {
    expect(await writeDeviceClipboard("hello")).toBe(true);
  });
  it("is false when the platform says no, or throws, or says nothing", async () => {
    native.result = false;
    expect(await writeDeviceClipboard("hello")).toBe(false);
    native.result = "throws";
    expect(await writeDeviceClipboard("hello")).toBe(false);
    native.result = undefined;
    expect(await writeDeviceClipboard("hello")).toBe(false);
  });
  it("marks a secret sensitive for Android, and writes anything else plainly", async () => {
    expect(await writeDeviceClipboard("hello")).toBe(true);
    expect(await writeDeviceClipboard("hunter2", { sensitive: true })).toBe(true);
    expect(native.options).toEqual([undefined, { android: { isSensitive: true } }]);
  });
  it("a sensitive write still says no when the platform does", async () => {
    native.result = false;
    expect(await writeDeviceClipboard("hunter2", { sensitive: true })).toBe(false);
  });
});
