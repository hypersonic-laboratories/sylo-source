import { describe, expect, it } from "vitest";
import { quietMediaPlay } from "./media-play.ts";

class FakeMedia {
  readonly answer: () => Promise<void> | undefined;
  constructor(answer: () => Promise<void> | undefined) {
    this.answer = answer;
  }
  play(): Promise<void> | undefined {
    return this.answer();
  }
}

describe("quietMediaPlay", () => {
  it("marks a refused play handled, so nothing rejects unhandled, and hands the caller the same refusal", async () => {
    class Media extends FakeMedia {}
    expect(quietMediaPlay(Media)).toBe(true);
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listen);
    try {
      const refusal = new Error("NotAllowedError");
      // dropped, as expo-video drops it
      void new Media(() => Promise.reject(refusal)).play();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      await expect(new Media(() => Promise.reject(refusal)).play()).rejects.toBe(refusal);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });

  it("lets a play that starts resolve as before, and one with no promise (an old browser) answer nothing", async () => {
    class Media extends FakeMedia {}
    quietMediaPlay(Media);
    await expect(new Media(() => Promise.resolve()).play()).resolves.toBeUndefined();
    expect(new Media(() => undefined).play()).toBeUndefined();
  });

  it("installs once, and nowhere without media elements", () => {
    class Media extends FakeMedia {}
    expect(quietMediaPlay(Media)).toBe(true);
    expect(quietMediaPlay(Media)).toBe(false);
    expect(quietMediaPlay(undefined)).toBe(false);
  });
});
