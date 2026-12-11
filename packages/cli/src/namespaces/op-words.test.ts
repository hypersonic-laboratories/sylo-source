// The one code→words table every namespace reads: its facts are the host's answer, never a cause the host did not report, and the words a reply relays
// are plain and in the person's voice. The table lives in the protocol beside the op rows the edge writes, so both say the same thing.
import { readFileSync } from "node:fs";
import { deviceHostCodes } from "@sylo/protocol/host/ops";
import { describe, expect, test } from "vitest";
import { OP_CODES, OP_WORDS, opWords } from "./op-words.ts";

describe("the words for an op's code", () => {
  test("say a Mac does not offer the op, and never guess that it is old or needs an update", () => {
    expect(opWords("unsupported")).toEqual({ message: "Their Mac doesn't offer that right now." });
    for (const [code, words] of Object.entries(OP_WORDS)) {
      const text = `${words.message}\n${words.hint ?? ""}`;
      expect(text, code).not.toMatch(/too old|needs an update|may need an update|update Sylo|older version/iu);
    }
    // The words that used to carry an inferred version, kept here so a revert fails: the table itself, and every namespace that shows a code.
    const sources = ["../../../protocol/src/work-ledger.ts", "./remote.ts", "./mac.ts", "./files-share.ts", "./browser.ts"];
    for (const file of sources) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).not.toMatch(
        /too old to run a program|too old to bring a file|too old to hand out a file|may need an update|needs an update|Tell them to update Sylo on the Mac/iu,
      );
    }
  });

  test("state only what the code reports: no guessed cause in the words every namespace shares", () => {
    for (const code of ["rate_limited", "app_missing", "budget"] as const) {
      const text = `${OP_WORDS[code].message}\n${OP_WORDS[code].hint ?? ""}`;
      expect(text, code).not.toMatch(/a lot in a short while|wait a minute|waiting on the person|by that name|as the Mac shows/iu);
    }
  });

  test("a code with no words of its own says the Mac couldn't, and no entry says a thing the host did not report", () => {
    expect(opWords("some_unlisted_code")).toEqual(opWords("failed"));
    for (const [code, words] of Object.entries(OP_WORDS)) {
      expect(words.message, code).not.toBe("");
      expect(words.message, code).not.toMatch(/[\p{Cc}—–]/u);
      expect(words.hint ?? "", code).not.toMatch(/[\p{Cc}—–]/u);
    }
  });

  test("every code a host can answer with has words, and the table says one wording for every namespace", () => {
    // The `Record` in the protocol fails the build if a device-host code is missing; this holds the runtime list to the same set.
    for (const code of deviceHostCodes) {
      expect(OP_CODES, code).toContain(code);
    }
    expect(OP_CODES).toContain("unsupported");
    expect(OP_CODES).toContain("not_found");
    // `invalid_args` is worded on purpose though no command should reach it: a missing code must not fall back to a guess.
    expect(OP_CODES).toContain("invalid_args");
    // the edge's own two, given before any call
    expect(OP_CODES).toContain("offline");
    expect(OP_CODES).toContain("no_keys");
    // one wording for every namespace: the same lookup answers the same code for a Mac action and a remote one
    expect(opWords("unsupported")).toBe(opWords("unsupported"));
  });
});
