import { describe, expect, it } from "vitest";
import { answeringFailures } from "./guard.ts";

describe("a failing music frame", () => {
  it("is reported and answered as refused with its ref", async () => {
    const refused: string[] = [];
    const reported: unknown[] = [];
    await answeringFailures(
      "r1",
      () => {
        throw new Error("boom");
      },
      (ref, code) => refused.push(`${ref}:${code}`),
      (error) => reported.push(error),
    );
    expect(refused).toEqual(["r1:unavailable"]);
    expect(reported).toHaveLength(1);
  });

  it("answers nothing for a frame that has no ref, and nothing when it succeeds", async () => {
    const refused: string[] = [];
    await answeringFailures(
      undefined,
      () => Promise.reject(new Error("x")),
      (ref) => refused.push(ref),
      () => undefined,
    );
    await answeringFailures(
      "r2",
      () => undefined,
      (ref) => refused.push(ref),
      () => undefined,
    );
    expect(refused).toEqual([]);
  });
});
