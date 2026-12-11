import { describe, expect, test } from "vitest";
import { type Event, formatLine, logger } from "./log.ts";

describe("the bot's log", () => {
  test("a field of the wrong shape is dropped: a file's text or a token handed to it never reaches the sink", () => {
    const lines: string[] = [];
    const log = logger((line) => lines.push(line));
    // biome-ignore lint/security/noSecrets: a fake AWS-shaped id the field rule must drop
    const awsShaped = "AKIAIOSFODNN7EXAMPLE";
    // biome-ignore lint/security/noSecrets: a fake token shape the field rule must drop
    const tokenShaped = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    log({ event: "merged", pr: 5, head: awsShaped, entry: tokenShaped, code: "a file body\nwith lines", count: "x" } as unknown as Event);
    log({ event: "sk-live secret text" } as unknown as Event);
    expect(lines).toEqual(["event=merged pr=5"]);
  });

  test("ids, counts and codes are written", () => {
    expect(formatLine({ event: "finalised", pr: 3, head: "a".repeat(40), entry: "dry-wit", version: 2, code: "committed" })).toBe(
      `event=finalised pr=3 head=${"a".repeat(40)} entry=dry-wit version=2 code=committed`,
    );
  });
});
