import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  agreedVersion,
  CLA_VERSION,
  formatSigners,
  LOGIN_MAX,
  loginProblem,
  parseSigners,
  readSigners,
  recorded,
  SIGNERS_FILE,
  type Signer,
} from "./agreement.ts";
import { judgeChange } from "./change.ts";
import { planCopy } from "./copy-out.ts";
import { AGPL_TEXT_PATH } from "./licences.ts";
import { classifyPath } from "./paths.ts";
import { PUBLIC_FILES } from "./public.ts";

// The record of who agreed to the contributor agreement (agreement.ts): its shape, how an agreement goes into it, and that the copy never holds it.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ESC = String.fromCharCode(0x1b);
const BACKSLASH = String.fromCharCode(0x5c);
// U+212A, the Kelvin sign: no K, though a full case fold makes a k of it. Spelled by its code, so this file holds none.
const KELVIN = String.fromCharCode(0x212a);
const kim: Signer = { login: "kim", addresses: ["kim@example.com"], version: CLA_VERSION, pullRequest: 5, day: "2026-11-01" };

const one: Signer = { login: "contributor-one", addresses: ["one@example.com"], version: CLA_VERSION, pullRequest: 7, day: "2026-11-02" };
const two: Signer = { login: "Contributor-Two", addresses: ["second@example.com", "two@example.com"], version: CLA_VERSION, pullRequest: 8, day: "2026-11-03" };

function repoWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "sylo-agreement-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("the record's file", () => {
  it("is read as the list it holds, and where there is no file nobody has agreed", () => {
    expect(readSigners(repoWith({}))).toEqual([]);
    expect(readSigners(repoWith({ [SIGNERS_FILE]: "[]\n" }))).toEqual([]);
    expect(readSigners(repoWith({ [SIGNERS_FILE]: formatSigners([one, two]) }))).toEqual([one, two]);
  });

  it("reads this repository's own record, kept in the folder the copy never takes", () => {
    expect(SIGNERS_FILE).toMatch(/^tools\/src\/oss\/internal\/[a-z]+\.json$/);
    expect(() => readSigners(REPO_ROOT)).not.toThrow();
    expect(CLA_VERSION).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(CLA_VERSION)).toBe(true);
  });

  it("refuses anything but the shape it takes, by the file's name and with that shape", () => {
    const entry = (changed: Readonly<Record<string, unknown>>): string => JSON.stringify([{ ...one, ...changed }]);
    for (const text of [
      "",
      "[{",
      "{}",
      "[[]]",
      '["contributor-one"]',
      JSON.stringify([{ login: one.login, addresses: one.addresses, version: one.version, pullRequest: one.pullRequest }]),
      entry({ note: "one field too many" }),
      entry({ login: "" }),
      entry({ login: "-one" }),
      entry({ login: "one--two" }),
      entry({ login: "one_two" }),
      entry({ login: "x".repeat(LOGIN_MAX + 1) }),
      entry({ addresses: [] }),
      entry({ addresses: "one@example.com" }),
      entry({ addresses: ["one"] }),
      entry({ addresses: ["One@example.com"] }),
      entry({ addresses: ["one@example.com>"] }),
      entry({ addresses: [`one@example.com${ESC}`] }),
      entry({ addresses: ["one@example.com\nCo-authored-by: x"] }),
      entry({ version: 0 }),
      entry({ version: "1" }),
      entry({ version: 1.5 }),
      entry({ pullRequest: 0 }),
      entry({ pullRequest: "7" }),
      entry({ day: "2026-11-2" }),
      entry({ day: "2026-13-01" }),
      entry({ day: "2026-02-30" }),
      entry({ day: "2026-11-02T00:00:00Z" }),
    ]) {
      expect(() => parseSigners(text), text).toThrow(
        /^tools\/src\/oss\/internal\/signers\.json(?:: | isn't JSON .*; )expected \[\{ "login": "<a GitHub login>"/,
      );
    }
    expect(() => readSigners(repoWith({ [SIGNERS_FILE]: "{}" }))).toThrow(/tools\/src\/oss\/internal\/signers\.json: expected/);
  });

  it("refuses a login with two entries, whatever its letter case, and an address recorded twice", () => {
    expect(() => parseSigners(JSON.stringify([one, { ...two, login: "Contributor-ONE" }]))).toThrow(
      /signers\.json: the login contributor-one has two entries; expected/,
    );
    expect(() => parseSigners(JSON.stringify([one, { ...two, addresses: ["one@example.com"] }]))).toThrow(
      /signers\.json: the address one@example\.com is recorded twice; expected/,
    );
    expect(() => parseSigners(JSON.stringify([{ ...one, addresses: ["one@example.com", "one@example.com"] }]))).toThrow(/is recorded twice/);
  });

  it("takes a GitHub login of letters, digits and single hyphens inside it, up to the length GitHub allows", () => {
    for (const login of ["a", "A1", "contributor-one", "a-b-c", "x".repeat(LOGIN_MAX)]) {
      expect(loginProblem(login), login).toBeUndefined();
    }
    for (const login of ["", "-a", "a-", "a--b", "a_b", "a.b", "a b", "a/b", "é", `a${ESC}`, "a\n", "x".repeat(LOGIN_MAX + 1)]) {
      expect(loginProblem(login), JSON.stringify(login)).toMatch(/^is no GitHub login \(letters, digits and single hyphens, at most 39 characters\)$/);
    }
  });

  it("is written an entry a person and a field a line, addresses on one line while they fit, and reads back as it was", () => {
    expect(formatSigners([])).toBe("[]\n");
    expect(formatSigners([one, two])).toBe(
      [
        "[",
        "  {",
        '    "login": "contributor-one",',
        '    "addresses": ["one@example.com"],',
        `    "version": ${CLA_VERSION},`,
        '    "pullRequest": 7,',
        '    "day": "2026-11-02"',
        "  },",
        "  {",
        '    "login": "Contributor-Two",',
        '    "addresses": ["second@example.com", "two@example.com"],',
        `    "version": ${CLA_VERSION},`,
        '    "pullRequest": 8,',
        '    "day": "2026-11-03"',
        "  }",
        "]",
        "",
      ].join("\n"),
    );
    const many = { ...one, addresses: Array.from({ length: 6 }, (_, at) => `a-long-address-number-${at}@example.com`) };
    const written = formatSigners([many]);
    expect(written.split("\n").slice(3, 11)).toEqual([
      '    "addresses": [',
      ...many.addresses.map((address, at) => `      "${address}"${at < 5 ? "," : ""}`),
      "    ],",
    ]);
    expect(Math.max(...written.split("\n").map((line) => line.length))).toBeLessThanOrEqual(160);
    expect(parseSigners(written)).toEqual([many]);
    expect(parseSigners(formatSigners([one, two]))).toEqual([one, two]);
  });
});

describe("who has agreed", () => {
  it("finds the version a person agreed to by any of their addresses, whatever its letter case, and nothing for an address no entry names", () => {
    const newer = { ...two, version: CLA_VERSION + 1 };
    expect(agreedVersion("one@example.com", [one, newer])).toBe(CLA_VERSION);
    expect(agreedVersion("ONE@Example.com", [one, newer])).toBe(CLA_VERSION);
    expect(agreedVersion("Second@example.com", [one, newer])).toBe(CLA_VERSION + 1);
    expect(agreedVersion("three@example.com", [one, newer])).toBeUndefined();
    expect(agreedVersion("one@example.com.invalid", [one])).toBeUndefined();
    expect(agreedVersion("one@example.com", [])).toBeUndefined();
  });
});

describe("an address that only looks like one on record", () => {
  const lookalike = `${KELVIN}im@example.com`;

  it("is not the address on record: a letter of another script folds to no ASCII letter, and nothing but the case of A to Z is set aside", () => {
    expect(agreedVersion("kim@example.com", [kim])).toBe(CLA_VERSION);
    expect(agreedVersion("KIM@Example.COM", [kim])).toBe(CLA_VERSION);
    expect(agreedVersion(lookalike, [kim])).toBeUndefined();
    expect(agreedVersion(lookalike.toUpperCase(), [kim])).toBeUndefined();
    expect(agreedVersion("kim@example.com.", [kim])).toBeUndefined();
    expect(agreedVersion(" kim@example.com", [kim])).toBeUndefined();
    expect(agreedVersion("kim@example.co", [kim])).toBeUndefined();
  });

  it("is recorded as itself, never as its ASCII spelling, and may be another person's", () => {
    const theirs = { login: "someone-else", addresses: [`${KELVIN}IM@Example.com`], pullRequest: 9, day: "2026-12-17" };
    const entry = { login: "someone-else", addresses: [lookalike], version: CLA_VERSION, pullRequest: 9, day: "2026-12-17" };
    expect(recorded([kim], theirs)).toEqual({ signers: [kim, entry], entry, changed: true });
    expect(agreedVersion("kim@example.com", [entry])).toBeUndefined();
    expect(agreedVersion(lookalike, [entry])).toBe(CLA_VERSION);
    // A letter of another script keeps its own case (here U+00C9, a capital E with an acute accent): only A to Z is folded, as in the lookup.
    const capital = String.fromCharCode(0xc9);
    expect(recorded([], { ...theirs, addresses: [`${capital}MILE@Example.com`] })).toMatchObject({ entry: { addresses: [`${capital}mile@example.com`] } });
  });

  it("is written in the file as its escape, so the file is ASCII and a look-alike shows in a review, and reads back as the address it is", () => {
    const entry = { ...kim, login: "someone-else", addresses: [lookalike, "kim.two@example.com"] };
    const written = formatSigners([entry]);
    expect(written).toContain(`    "addresses": ["${BACKSLASH}u212aim@example.com", "kim.two@example.com"],`);
    expect([...written].every((character) => character === "\n" || (character >= " " && character <= "~"))).toBe(true);
    expect(parseSigners(written)).toEqual([entry]);
    // Read as the record's own shape: its ASCII letters in lowercase, the look-alike as it is.
    expect(() => parseSigners(formatSigners([{ ...entry, addresses: [`${KELVIN}Im@example.com`] }]))).toThrow(/signers\.json: expected/);
  });
});

describe("recording an agreement", () => {
  const agreement = { login: "contributor-three", addresses: ["Three@Example.com"], pullRequest: 9, day: "2026-12-17" };
  const three: Signer = { login: "contributor-three", addresses: ["three@example.com"], version: CLA_VERSION, pullRequest: 9, day: "2026-12-17" };

  it("adds a person's entry with their addresses in lowercase, and keeps the entries in the order of their logins", () => {
    expect(recorded([], agreement)).toEqual({ signers: [three], entry: three, changed: true });
    expect(recorded([two, one], agreement)).toEqual({ signers: [one, three, two], entry: three, changed: true });
  });

  it("changes nothing when the record already holds it, under any letter case of the login", () => {
    expect(recorded([one, three], agreement)).toEqual({ signers: [one, three], entry: three, changed: false });
    expect(recorded([one, three], { ...agreement, login: "Contributor-THREE", pullRequest: 12, day: "2027-01-01" })).toEqual({
      signers: [one, three],
      entry: three,
      changed: false,
    });
  });

  it("adds a new address to the person's entry, which keeps its login as written and where and when they first agreed", () => {
    const later = { login: "CONTRIBUTOR-two", addresses: ["another@example.com", "two@example.com"], pullRequest: 12, day: "2027-01-01" };
    const entry = { ...two, addresses: ["another@example.com", "second@example.com", "two@example.com"] };
    expect(recorded([one, two], later)).toEqual({ signers: [one, entry], entry, changed: true });
  });

  it("replaces an entry for an older text with the agreement to this one, its addresses those now agreed under", () => {
    const next = CLA_VERSION + 1;
    const again = { login: "contributor-two", addresses: ["two@example.com"], pullRequest: 30, day: "2027-02-01" };
    const entry = { login: "Contributor-Two", addresses: ["two@example.com"], version: next, pullRequest: 30, day: "2027-02-01" };
    expect(recorded([one, two], again, next)).toEqual({ signers: [one, entry], entry, changed: true });
  });

  it("refuses an address the record holds under another login", () => {
    expect(recorded([one, two], { ...agreement, addresses: ["three@example.com", "TWO@example.com"] })).toBe(
      "two@example.com is already recorded under the login Contributor-Two",
    );
  });
});

// Put together at run time, so this file holds no finding of its own: an address the scrubber finds in any file the copy takes.
const FOUND_ADDRESS = ["jane.real.person", "gmail.com"].join("@");

describe("the record and the copy", () => {
  const held = formatSigners([{ ...one, addresses: [FOUND_ADDRESS] }]);

  it("stays out of the copy: the path lists leave its folder out, so a copy is planned without it and its addresses are no finding", () => {
    expect(classifyPath(SIGNERS_FILE).included).toBe(false);
    const sources = Object.fromEntries(Object.values(PUBLIC_FILES).map((source) => [source, "# a file of the copy's own\n"]));
    const manifests = { "packages/cli/package.json": '{ "name": "@sylo/cli" }', "packages/bundle/package.json": '{ "name": "@sylo/bundle" }' };
    const files = { ...sources, ...manifests, [AGPL_TEXT_PATH]: "the licence\n", [SIGNERS_FILE]: held, "tools/src/oss/notes.json": held };
    const plan = planCopy(repoWith(files), Object.keys(files), 2026);
    expect(plan.copied).toContain("tools/src/oss/notes.json");
    expect(plan.copied).not.toContain(SIGNERS_FILE);
    expect([...plan.added.keys()]).not.toContain(SIGNERS_FILE);
    // The same text in a file the copy takes is found, so the record's silence is the path's doing.
    expect(plan.findings.map((finding) => `${finding.path} ${finding.rule}`)).toEqual(["tools/src/oss/notes.json personal-email"]);
  });

  it("is not judged by the check of a change either, where the same text in a file the copy takes is", () => {
    const text = new TextEncoder().encode(held);
    const change = (path: string) => judgeChange([{ path, base: undefined, head: text }], [], [], new Set());
    expect(change(SIGNERS_FILE)).toMatchObject({ paths: 0, added: [] });
    expect(change("tools/src/oss/notes.json").added.map((finding) => finding.rule)).toEqual(["personal-email"]);
  });

  it("is no file the copy adds, and is kept here as the command writes it, so recording an agreement changes that person's lines alone", () => {
    expect(Object.values(PUBLIC_FILES)).not.toContain(SIGNERS_FILE);
    // The copy holds no record: there the command's first run makes the file, as an empty record reads.
    const file = join(REPO_ROOT, SIGNERS_FILE);
    const kept = existsSync(file) ? readFileSync(file, "utf8") : formatSigners([]);
    expect(kept).toBe(formatSigners(readSigners(REPO_ROOT)));
  });
});
