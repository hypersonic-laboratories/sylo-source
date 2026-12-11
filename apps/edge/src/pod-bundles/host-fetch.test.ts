// biome-ignore-all lint/security/noSecrets: addresses and made-up paths for the grammars, not secrets.
// `host.fetch` builds the whole program on the edge (spec 2.4.1) and the app supplies only data: the address and the paths pass their grammars first, and whatever reaches the program
// is a JSON string literal. These tests hold both lines: the grammars refuse what could close a string, and the builder still writes a hostile value as one literal.
import { describe, expect, it } from "vitest";
import {
  checkedPicks,
  checkedUrl,
  hostFetchCleanProgram,
  hostFetchProgram,
  hostFetchSliceProgram,
  joinSlices,
  readHostFetch,
  readSlice,
} from "./host-fetch.ts";

const USAGE = "http://127.0.0.1:4317/api/profiles";
const PICKS = ["profiles[].name", "profiles[].plan", "profiles[].usage_5h_percent"];

/** The text after `U = ` / `P = ` on the program's first two lines, read as the JSON it must be. */
function literals(program: string): { url: unknown; picks: unknown; lines: string[] } {
  const lines = program.split("\n");
  return { url: JSON.parse((lines[0] as string).slice("U = ".length)), picks: JSON.parse((lines[1] as string).slice("P = ".length)), lines };
}

describe("host.fetch grammars", () => {
  it("takes the usage app's address and paths", () => {
    expect(checkedUrl(USAGE)).toBe(USAGE);
    expect(checkedUrl("https://example.com/a?b=c&d=e%20f")).toBeDefined();
    expect(checkedPicks(PICKS)).toEqual([
      ["profiles", "name"],
      ["profiles", "plan"],
      ["profiles", "usage_5h_percent"],
    ]);
    expect(checkedPicks(undefined)).toEqual([]);
  });

  it.each([
    ["a double quote", 'http://127.0.0.1/a"b'],
    ["a line feed", "http://127.0.0.1/a\nb"],
    ["a triple quote", "http://127.0.0.1/a'''b"],
    ["a backslash", "http://127.0.0.1/a\\b"],
    ["a space", "http://127.0.0.1/a b"],
    ["a backtick", "http://127.0.0.1/a`b"],
    ["a non-ASCII letter", "http://127.0.0.1/é"],
    ["another scheme", "file:///etc/passwd"],
    ["a user and password", "http://user:pass@127.0.0.1/"],
    ["no host", "http:///a"],
    ["a length past 2048", `http://127.0.0.1/${"a".repeat(2048)}`],
  ])("refuses an address with %s", (_, url) => {
    expect(checkedUrl(url)).toBeUndefined();
  });

  it.each([
    ["a closing parenthesis", ["name)"]],
    ["a quote", ['na"me']],
    ["a space", ["a b"]],
    ["a number first", ["1a"]],
    ["17 paths", Array.from({ length: 17 }, () => "a")],
    ["a non-list", "a"],
  ])("refuses a pick with %s", (_, pick) => {
    expect(checkedPicks(pick)).toBeUndefined();
  });
});

describe("host.fetch program", () => {
  it("writes the address and the paths as the only things that vary, each a JSON string literal", () => {
    const program = hostFetchProgram(USAGE, [["profiles", "name"]]);
    const { url, picks, lines } = literals(program);
    expect(url).toBe(USAGE);
    expect(picks).toEqual([["profiles", "name"]]);
    expect(program).toContain("urllib.request");
    // Two programs for different data differ in those two lines alone.
    const other = hostFetchProgram("http://127.0.0.1:1/x", []).split("\n");
    expect(other.slice(2)).toEqual(lines.slice(2));
  });

  it("round-trips a hostile address and a hostile path as literals, none of it becoming a line of the program", () => {
    const url = `http://h/"\n'''); import os; os.system("x")#`;
    const pick = [['a")', "b'''"]];
    const program = hostFetchProgram(url, pick);
    const { url: gotUrl, picks, lines } = literals(program);
    expect(gotUrl).toBe(url);
    expect(picks).toEqual(pick);
    // The value held a line feed and a quote, yet the program's first two lines are still its two assignments, and the hostile text appears nowhere else.
    expect(lines.slice(2).join("\n")).not.toContain("os.system");
    expect(lines[0]).not.toMatch(/\n/u);
  });

  it("reads the line the program prints and nothing else", () => {
    const body = { profiles: [{ name: "a", plan: "max" }] };
    const printed = `warning: something\n${JSON.stringify({ status: 200, type: "application/json", body })}\n`;
    expect(readHostFetch(printed)).toEqual({ status: 200, type: "application/json", body });
    expect(readHostFetch(JSON.stringify({ status: 200, type: "text/plain", body: "x", truncated: true }))).toEqual({
      status: 200,
      type: "text/plain",
      body: "x",
      truncated: true,
    });
    expect(readHostFetch("Traceback (most recent call last):\n  boom")).toBeUndefined();
    expect(readHostFetch('{"nothing":1}')).toBeUndefined();
  });
});

describe("host.fetch slices", () => {
  const kept = { token: "feedfeedfeedfeed", size: 9000, sha: ["a", "b", "c", "d"].map((letter) => `h${letter.repeat(16)}`) }; // gitleaks:allow

  it("reads where the first program kept a long answer, and refuses a record that is not exactly that", () => {
    const line = (chunked: unknown) => JSON.stringify({ status: 200, type: "application/json", body: "", chunked });
    expect(readHostFetch(line(kept))?.kept).toEqual({
      token: kept.token,
      size: 9000,
      sha256: "a".repeat(16) + "b".repeat(16) + "c".repeat(16) + "d".repeat(16),
    });
    for (const bad of [{ ...kept, token: "../etc" }, { ...kept, size: 200 * 1024 }, { ...kept, size: 0 }, { ...kept, sha: ["x"] }, "yes"]) {
      expect(readHostFetch(line(bad))).toBeUndefined();
    }
    expect(readHostFetch(JSON.stringify({ status: 200, type: "", body: "", too_large: 999999 }))?.tooLarge).toBe(true);
  });

  it("writes the token and the slice number as the only things that vary", () => {
    const one = hostFetchSliceProgram("feedfeedfeedfeed", 3).split("\n");
    expect(one.slice(0, 2)).toEqual(['T = "feedfeedfeedfeed"', "I = 3"]);
    expect(hostFetchSliceProgram("beefbeefbeefbeef", 0).split("\n").slice(2)).toEqual(one.slice(2));
    expect(hostFetchCleanProgram("feedfeedfeedfeed")).toContain("rmtree");
  });

  it("takes a slice only when it is exactly the bytes expected", () => {
    const bytes = Uint8Array.from({ length: 4500 }, (_, at) => at % 251);
    const text = `SYLO-SLICE 0\n${(btoa(String.fromCharCode(...bytes)).match(/.{1,24}/gu) ?? []).map((group) => `-${group}`).join(" ")}`;
    expect(readSlice(text, 0, 9000)).toEqual(bytes);
    // Wrong index, a short size, a cut in the middle and text that is not base64 are all refused.
    expect(readSlice(text, 1, 9000)).toBeUndefined();
    expect(readSlice(text, 0, 3000)).toBeUndefined();
    expect(readSlice(`${text.slice(0, 3000)}\n[1000 bytes left out]\n${text.slice(-1000)}`, 0, 9000)).toBeUndefined();
    expect(readSlice("SYLO-SLICE 0\n[secret]", 0, 9000)).toBeUndefined();
  });

  it("joins slices only when the size and the hash both hold", async () => {
    const bytes = new TextEncoder().encode("hello world");
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(await joinSlices([bytes.slice(0, 5), bytes.slice(5)], 11, sha)).toEqual(bytes);
    expect(await joinSlices([bytes.slice(0, 5)], 11, sha)).toBeUndefined();
    expect(await joinSlices([bytes], 11, "0".repeat(64))).toBeUndefined();
  });
});
