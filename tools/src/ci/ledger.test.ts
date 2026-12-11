import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Git } from "../deploy/changes.ts";
import { CAPS_PATH, capsRewrites, checkLedger, LEDGER_PATH, ledgerRewrites } from "./ledger.ts";

const MAIN = readFileSync(new URL(`../../../${LEDGER_PATH}`, import.meta.url), "utf8");
const MAIN_CAPS = readFileSync(new URL(`../../../${CAPS_PATH}`, import.meta.url), "utf8");

interface Line {
  readonly minor: number;
  readonly after: number;
  readonly wire: boolean;
}
interface Ledger {
  readonly frozen: { readonly upTo: number; readonly neverLanded: readonly number[] };
  readonly landed: readonly Line[];
}

/** Main's ledger as changed by `edit`, as text. */
function edited(edit: (ledger: Ledger) => Ledger): string {
  return JSON.stringify(edit(JSON.parse(MAIN) as Ledger));
}

const lastOf = (ledger: Ledger): Line => ledger.landed.at(-1) as Line;
const appended = (ledger: Ledger, minor: number): Ledger => ({
  ...ledger,
  landed: [...ledger.landed, { minor, after: lastOf(ledger).minor, wire: true }],
});

describe("the ledger of landed client-protocol minors only grows", () => {
  it("lets a pull request append its line after main's", () => {
    expect(ledgerRewrites(MAIN, MAIN)).toEqual([]);
    expect(
      ledgerRewrites(
        MAIN,
        edited((ledger) => appended(ledger, lastOf(ledger).minor + 1)),
      ),
    ).toEqual([]);
  });

  it("stops a lower minor slipped in before a landed line, with that line's `after` rewritten", () => {
    const head = edited((ledger) => {
      const [first, ...rest] = ledger.landed as [Line, ...Line[]];
      return { ...ledger, landed: [{ minor: 207, after: first.after, wire: true }, { ...first, after: 207 }, ...rest] };
    });
    expect(ledgerRewrites(MAIN, head)).toHaveLength((JSON.parse(MAIN) as Ledger).landed.length);
  });

  it("stops a conflict resolved by renumbering the line that landed and taking its number", () => {
    const top = lastOf(JSON.parse(MAIN) as Ledger).minor;
    const main = edited((ledger) => ({ ...ledger, landed: [...ledger.landed, { minor: top + 1, after: top, wire: true }] }));
    const head = edited((ledger) => ({
      ...ledger,
      landed: [...ledger.landed, { minor: top + 1, after: top, wire: false }, { minor: top + 2, after: top + 1, wire: true }],
    }));
    expect(ledgerRewrites(main, head)).toEqual([expect.stringContaining(`landed line ${(JSON.parse(MAIN) as Ledger).landed.length + 1} was`)]);
  });

  it("stops an edit of the frozen part", () => {
    const head = edited((ledger) => ({ ...ledger, frozen: { ...ledger.frozen, neverLanded: ledger.frozen.neverLanded.filter((minor) => minor !== 202) } }));
    expect(ledgerRewrites(MAIN, head)).toEqual(["its `frozen` part changed; it never does"]);
  });

  it("compares the two commits' ledgers, keeps nothing before the ledger existed, and fails when the base is missing", () => {
    // A git that holds `files`' commits, each with its ledger, or none where the text is empty.
    const at =
      (files: Record<string, string>): Git =>
      (args) => {
        const [commit = "", path] = (args.at(-1) ?? "").replace("^{commit}", "").split(":");
        const text = files[commit];
        if (text === undefined || (path !== undefined && (path !== LEDGER_PATH || text === ""))) {
          throw new Error("no such object");
        }
        return path === undefined ? "" : text;
      };
    expect(checkLedger(at({ base: MAIN, head: MAIN }), "base", "head")).toContain("landed lines kept");
    expect(checkLedger(at({ base: "", head: MAIN }), "base", "head")).toContain("nothing landed to keep");
    const rewritten = edited((ledger) => ({ ...ledger, landed: ledger.landed.slice(1) }));
    expect(() => checkLedger(at({ base: MAIN, head: rewritten }), "base", "head")).toThrow("rewrites what landed on main");
    expect(() => checkLedger(at({ head: MAIN }), "base", "head")).toThrow("is not in this checkout");
  });
});

describe("the registry of capabilities only grows", () => {
  const Tapped = "  tapped: { minor: 254 },";
  const named = (source: string, line: string): string => source.replace("export const CAPS = {\n", `export const CAPS = {\n${line}\n`);

  it("holds the entry lines it is checked by", () => {
    expect(MAIN_CAPS).toContain(Tapped);
    expect(MAIN_CAPS).toContain("export const CAPS = {\n");
  });

  it("lets a pull request add a capability in its sorted place", () => {
    expect(capsRewrites(MAIN_CAPS, MAIN_CAPS)).toEqual([]);
    expect(capsRewrites(MAIN_CAPS, named(MAIN_CAPS, '  a_new_one: { what: "a change (#1)" },'))).toEqual([]);
  });

  it("stops a head that drops an entry main holds", () => {
    expect(capsRewrites(MAIN_CAPS, MAIN_CAPS.replace(`${Tapped}\n`, ""))).toEqual([expect.stringContaining("capability `tapped` is gone")]);
  });

  it("stops a head that edits an entry main holds, its minor or its meaning", () => {
    expect(capsRewrites(MAIN_CAPS, MAIN_CAPS.replace(Tapped, "  tapped: { minor: 255 },"))).toEqual([expect.stringContaining("capability `tapped` was")]);
    expect(capsRewrites(MAIN_CAPS, MAIN_CAPS.replace(Tapped, '  tapped: { what: "something else (#1)" },'))).toEqual([
      expect.stringContaining("capability `tapped` was"),
    ]);
  });

  it("stops a renamed entry as a gone one", () => {
    expect(capsRewrites(MAIN_CAPS, MAIN_CAPS.replace(Tapped, "  tapped_on: { minor: 254 },"))).toEqual([
      expect.stringContaining("capability `tapped` is gone"),
    ]);
  });

  it("fails the changes job on a head whose registry drops or edits a main entry, and passes one that adds", () => {
    const at =
      (files: Record<string, Record<string, string>>): Git =>
      (args) => {
        const [commit = "", path] = (args.at(-1) ?? "").replace("^{commit}", "").split(":");
        const text = path === undefined ? "" : files[commit]?.[path];
        if (files[commit] === undefined || text === undefined) {
          throw new Error("no such object");
        }
        return text;
      };
    const base = { [LEDGER_PATH]: MAIN, [CAPS_PATH]: MAIN_CAPS };
    const dropped = { [LEDGER_PATH]: MAIN, [CAPS_PATH]: MAIN_CAPS.replace(`${Tapped}\n`, "") };
    const added = { [LEDGER_PATH]: MAIN, [CAPS_PATH]: named(MAIN_CAPS, '  a_new_one: { what: "a change (#1)" },') };
    expect(() => checkLedger(at({ base, head: dropped }), "base", "head")).toThrow(`${CAPS_PATH} rewrites what landed on main`);
    expect(() => checkLedger(at({ base, head: { [LEDGER_PATH]: MAIN } }), "base", "head")).toThrow("the registry is gone");
    expect(checkLedger(at({ base, head: added }), "base", "head")).toContain("capabilities kept");
    // Main before the registry existed holds nothing to keep.
    expect(checkLedger(at({ base: { [LEDGER_PATH]: MAIN }, head: base }), "base", "head")).toContain("landed lines kept");
  });
});
