import { describe, expect, test } from "vitest";
import { line, logger } from "./log.ts";

describe("the signer's log", () => {
  test("a signature is one line of ids and numbers", () => {
    const out = line(
      { event: "signed", env: "staging", seq: 8, generation: 1, index: "a".repeat(64), monorepo: "b".repeat(40), community: "c".repeat(40) },
      () => new Date(0),
    );
    expect(out).toBe(
      `at=1970-01-01T00:00:00.000Z event=signed env=staging seq=8 generation=1 index=${"a".repeat(64)} monorepo=${"b".repeat(40)} community=${"c".repeat(40)}`,
    );
  });

  test("key bytes and a file body fed to the logger never reach the sink", () => {
    const seed = "ab".repeat(32);
    const body = "Dear person, here is the whole of a file the author wrote";
    const lines: string[] = [];
    const log = logger((each) => lines.push(each));
    log({ event: "left-out", env: "staging", entry: seed, code: body } as never);
    log({ event: "signed", env: "staging", index: seed.slice(0, 63), monorepo: body, seq: Number.NaN } as never);
    log({ event: "refused", code: `secret ${seed}` } as never);
    log({ event: "halt", unknown: body, extra: { seed } } as never);
    const all = lines.join("\n");
    expect(all).not.toContain(seed);
    expect(all).not.toContain(seed.slice(0, 63));
    expect(all).not.toContain("Dear person");
    expect(all).not.toContain("secret");
    expect(lines.every((each) => each.includes("bad="))).toBe(true);
  });
});
