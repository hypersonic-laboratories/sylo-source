import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYBOARD_DOWN_MS, lowerKeyboard } from "./lower-keyboard";

describe("lowerKeyboard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing when the keyboard isn't up", async () => {
    const dismiss = vi.fn(async () => undefined);
    await lowerKeyboard({ isVisible: () => false, dismiss });
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("goes on only once the keyboard has finished hiding", async () => {
    let hidden: () => void = () => undefined;
    const dismiss = () =>
      new Promise<void>((resolve) => {
        hidden = resolve;
      });
    let went = false;
    const lowered = lowerKeyboard({ isVisible: () => true, dismiss }).then(() => {
      went = true;
    });
    await vi.advanceTimersByTimeAsync(KEYBOARD_DOWN_MS - 1);
    expect(went).toBe(false);
    hidden();
    await lowered;
    expect(went).toBe(true);
  });

  it("goes on after a wait when the keyboard never answers (no field to hide from)", async () => {
    const lowered = lowerKeyboard({ isVisible: () => true, dismiss: () => new Promise<void>(() => undefined) });
    await vi.advanceTimersByTimeAsync(KEYBOARD_DOWN_MS);
    await expect(lowered).resolves.toBeUndefined();
  });

  it("never rejects when the controller fails", async () => {
    await expect(lowerKeyboard({ isVisible: () => true, dismiss: () => Promise.reject(new TypeError("view gone")) })).resolves.toBeUndefined();
    await expect(
      lowerKeyboard({
        isVisible: () => true,
        dismiss: () => {
          throw new TypeError("no native module");
        },
      }),
    ).resolves.toBeUndefined();
  });
});
