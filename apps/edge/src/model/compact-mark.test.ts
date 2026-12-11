import { COMPACT_AT_TOKENS, OWN_COMPACT_AT_TOKENS, REPLY_TOKENS } from "@sylo/loop/work-history";
import { describe, expect, test } from "vitest";
import { compactAtOf, roomOf } from "./compact-mark.ts";
import { DEFAULT_MAX_TOKENS } from "./request.ts";

describe("the mark a conversation is summarised at, from the model that reads it", () => {
  test("Sylo's own models (no own model) hold the full 128k", () => {
    expect(compactAtOf(undefined)).toBe(128_000);
    expect(compactAtOf(undefined)).toBe(COMPACT_AT_TOKENS);
  });

  test("a local model compacts at half of what its room leaves after a reply, the largest prompt and core memory, never past 128k", () => {
    const local = (context: number) => ({ local: { app: "lmstudio" as const, context } });
    expect(compactAtOf(local(32_768))).toBe(2_879);
    expect(compactAtOf(local(65_536))).toBe(19_263);
    expect(compactAtOf(local(8_192))).toBe(1_000);
    expect(compactAtOf(local(1_000_000))).toBe(128_000);
    expect(roomOf(local(32_768))).toBe(32_768);
    expect(roomOf({ local: undefined })).toBeUndefined();
    expect(roomOf(undefined)).toBeUndefined();
  });

  test("the reply a room keeps is the one every call asks for", () => {
    expect(REPLY_TOKENS).toBe(DEFAULT_MAX_TOKENS);
  });

  test("a person's own cloud key keeps today's 20k mark", () => {
    expect(compactAtOf({ local: undefined })).toBe(20_000);
    expect(compactAtOf({ local: undefined })).toBe(OWN_COMPACT_AT_TOKENS);
  });
});
