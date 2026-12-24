// Keys kept in the box (the browser-box spec, rules 191 and 192): the folder's files and what hiding a value does to a run's text.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_KEPT_CHARACTERS } from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  HIDDEN_KEY,
  hideKept,
  KEPT_FORM_BYTES,
  KEPT_REFUSAL,
  Kept,
  KeptOverflow,
  KeptStore,
  forms as keptForms,
  MAX_KEPT_NAMES,
  MAX_KEPT_PLACES,
  MAX_KEPT_WORK,
} from "./kept.ts";

/** `text` with the kept values hidden, as text (`hideKept` takes and gives bytes). */
function hide(text: string, values: readonly string[], options: { readonly open?: boolean } = {}): string {
  return Buffer.from(hideKept(Buffer.from(text), values, options)).toString("utf8");
}

/** The mark as a UTF-16 file in `order` holds it. */
function wideMark(order: "le" | "be"): Buffer {
  const mark = Buffer.from(HIDDEN_KEY, "utf16le");
  return order === "le" ? mark : mark.swap16();
}

/** `text` as UTF-16 in `order`, after the byte order mark a file begins with, and `before` odd bytes ahead of it. */
function wideFile(text: string, order: "le" | "be", bom = true, before = 0): Buffer {
  const wide = Buffer.from(text, "utf16le");
  const head = bom ? Buffer.from(order === "le" ? [0xff, 0xfe] : [0xfe, 0xff]) : Buffer.alloc(0);
  return Buffer.concat([Buffer.alloc(before, 0x58), head, order === "le" ? wide : wide.swap16()]);
}

/** A seeded random integer below `most` at each call, so a failing case comes again. */
function seeded(start: number): (most: number) => number {
  let seed = start;
  return (most) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % most;
  };
}

/** Where each of `all` is found by a plain search of `data`, a UTF-16 match beside its twin at an odd byte left out, with the mark it is shown as. */
function placesByPlainSearch(
  data: Buffer,
  all: readonly { readonly bytes: Buffer; readonly charset: string }[],
): { start: number; end: number; mark: Buffer }[] {
  const marks: Record<string, Buffer> = { utf8: Buffer.from(HIDDEN_KEY), utf16le: wideMark("le"), utf16be: wideMark("be") };
  const places: { start: number; end: number; mark: Buffer }[] = [];
  for (const form of all) {
    const twin = form.charset === "utf8" ? undefined : Buffer.from(form.bytes).swap16();
    for (let at = data.indexOf(form.bytes); at >= 0; at = data.indexOf(form.bytes, at + 1)) {
      const beside =
        twin !== undefined && at % 2 === 1 && [at - 1, at + 1].some((other) => other >= 0 && data.subarray(other, other + twin.length).equals(twin));
      if (!beside) {
        places.push({ start: at, end: at + form.bytes.length, mark: marks[form.charset] ?? Buffer.alloc(0) });
      }
    }
  }
  return places;
}

/** What `data` is with each of `all` found by a plain search of it, those that overlap merged in order and shown as the mark of the first. */
function hiddenByPlainSearch(data: Buffer, all: readonly { readonly bytes: Buffer; readonly charset: string }[]): Buffer {
  const places = placesByPlainSearch(data, all).sort((x, y) => x.start - y.start || y.end - x.end);
  const merged: { start: number; end: number; mark: Buffer }[] = [];
  for (const place of places) {
    const last = merged.at(-1);
    if (last !== undefined && place.start < last.end) {
      last.end = Math.max(last.end, place.end);
    } else {
      merged.push({ ...place });
    }
  }
  const parts: Buffer[] = [];
  let done = 0;
  for (const place of merged) {
    parts.push(data.subarray(done, place.start), place.mark);
    done = place.end;
  }
  parts.push(data.subarray(done));
  return Buffer.concat(parts);
}

const POSIX = process.platform !== "win32";
const KEPT_VALUE = "kept-key-0123456789abcdef-test";

let root: string;
let folder: string;
let store: KeptStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sylo-kept-test-"));
  folder = join(root, "home", ".config", "sylo", "secrets");
  store = new KeptStore(folder, () => 1700000000000);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Kept) {
      return error.why;
    }
    throw error;
  }
  throw new Error("kept");
}

/** How many times `run` searches a buffer for a form (`Buffer#indexOf`): the work a scan does, which a loaded runner cannot change. */
function searchesOf(run: () => void): number {
  const search = Buffer.prototype.indexOf;
  let searches = 0;
  Buffer.prototype.indexOf = function (this: Buffer, ...args: Parameters<Buffer["indexOf"]>): number {
    searches += 1;
    return search.apply(this, args);
  };
  try {
    run();
  } finally {
    Buffer.prototype.indexOf = search;
  }
  return searches;
}

describe("the folder of kept keys (rule 192)", () => {
  it("writes a file of the name, lists it without its value, and says when a name is replaced", async () => {
    expect(await store.keep("stripe", KEPT_VALUE, "https://dashboard.stripe.com")).toEqual({ replaced: false });
    expect(await store.keep("stripe", `${KEPT_VALUE}x`, "https://dashboard.stripe.com")).toEqual({ replaced: true });
    expect(JSON.parse(readFileSync(join(folder, "stripe"), "utf8"))).toEqual({
      v: 1,
      origin: "https://dashboard.stripe.com",
      at: 1700000000000,
      value: `${KEPT_VALUE}x`,
    });
    expect(await store.list()).toEqual([{ name: "stripe", origin: "https://dashboard.stripe.com", length: KEPT_VALUE.length + 1, at: 1700000000000 }]);
    expect(await store.values()).toEqual([`${KEPT_VALUE}x`]);
  });

  it.skipIf(!POSIX)("keeps the folder to the user alone (0700) and each file private (0600)", async () => {
    await store.keep("quoll", KEPT_VALUE, "https://quoll.example");
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "quoll")).mode & 0o777).toBe(0o600);
  });

  it("refuses a bad name, a value too short or too long, and a name past the 32nd", async () => {
    expect(await refusal(store.keep("Bad Name", KEPT_VALUE, "https://a.example"))).toBe("bad_name");
    expect(await refusal(store.keep("../x", KEPT_VALUE, "https://a.example"))).toBe("bad_name");
    expect(await refusal(store.keep("short", "1234567", "https://a.example"))).toBe("too_short");
    expect(await refusal(store.keep("long", "x".repeat(MAX_KEPT_CHARACTERS + 1), "https://a.example"))).toBe("too_long");
    await store.keep("exact", "x".repeat(MAX_KEPT_CHARACTERS), "https://a.example");
    for (let n = 1; n < MAX_KEPT_NAMES; n++) {
      await store.keep(`k${n}`, `${KEPT_VALUE}${n}`, "https://a.example");
    }
    expect(await refusal(store.keep("one-more", KEPT_VALUE, "https://a.example"))).toBe("full");
    // a name that is already kept is replaced even when the folder is full
    expect(await store.keep("k1", `${KEPT_VALUE}z`, "https://a.example")).toEqual({ replaced: true });
  });

  it("replaces a key from its own site and refuses a replace from another, so a page cannot take the name of another site's key", async () => {
    await store.keep("github", KEPT_VALUE, "https://github.com");
    expect(await refusal(store.keep("github", `${KEPT_VALUE}-other`, "https://evil.example"))).toBe("other_site");
    expect(await store.values()).toEqual([KEPT_VALUE]);
    expect(await store.keep("github", `${KEPT_VALUE}-rotated`, "https://github.com")).toEqual({ replaced: true });
    expect(KEPT_REFUSAL.other_site).toBe("exists");
  });

  it("keeps two keeps of one name at the same moment whole", async () => {
    const values = ["a", "b", "c", "d"].map((letter) => `${letter.repeat(12)}-${KEPT_VALUE}`);
    await Promise.all(values.map((value) => store.keep("shared", value, "https://a.example")));
    const kept = await store.values();
    expect(kept).toHaveLength(1);
    expect(values).toContain(kept[0]);
  });

  it("forgets a key by name, and lists none for a missing folder or a file that is not a key", async () => {
    expect(await store.list()).toEqual([]);
    expect(await store.values()).toEqual([]);
    await store.keep("gone", KEPT_VALUE, "https://a.example");
    writeFileSync(join(folder, "broken"), "not json");
    expect((await store.list()).map((each) => each.name)).toEqual(["gone"]);
    expect(await store.forget("gone")).toBe(true);
    expect(await store.forget("gone")).toBe(false);
    expect(await store.forget("../etc")).toBe(false);
  });
});

describe("hiding kept values in a run's text (rule 192)", () => {
  it("hides the value and each form a program writes it down in", () => {
    const bytes = Buffer.from(KEPT_VALUE);
    const forms = [
      KEPT_VALUE,
      bytes.toString("base64"),
      bytes.toString("base64").replace(/=+$/u, ""),
      bytes.toString("base64url"),
      bytes.toString("hex"),
      bytes.toString("hex").toUpperCase(),
      encodeURIComponent(`${KEPT_VALUE}/+ =`),
      JSON.stringify(`${KEPT_VALUE}"\n`).slice(1, -1),
    ];
    for (const form of forms) {
      const hidden = hide(`before ${form} after`, [KEPT_VALUE, `${KEPT_VALUE}/+ =`, `${KEPT_VALUE}"\n`]);
      expect(hidden).not.toContain(form);
      expect(hidden).toContain(HIDDEN_KEY);
    }
  });

  it("hides a key inside a Basic header, after any bytes before it", () => {
    for (const before of ["", "u:", "us:", "user:", "account-1234:"]) {
      for (const encoding of ["base64", "base64url"] as const) {
        const text = `Authorization: Basic ${Buffer.from(before + KEPT_VALUE).toString(encoding)} end`;
        const hidden = hide(text, [KEPT_VALUE]);
        expect(hidden, `${before} ${encoding}`).toContain(HIDDEN_KEY);
        expect(hidden.length).toBeLessThan(text.length);
      }
    }
  });

  it("hides a key inside a longer kept key as one, and the longer one's open end whole", () => {
    const inner = "innerkey-0123456789-abcdefghij-0123456789";
    const outer = `host=db;password=${inner};options=zyxwvutsrqponmlkjihgfedcba0123456789`;
    expect(hide(`a ${outer} b`, [inner, outer])).toBe(`a ${HIDDEN_KEY} b`);
    expect(hide(`a ${outer.slice(0, -6)}`, [inner, outer], { open: true })).toBe(`a ${HIDDEN_KEY}`);
    expect(hide(`a ${outer.slice(0, -6)}`, [outer, inner], { open: true })).toBe(`a ${HIDDEN_KEY}`);
  });

  it("hides two keys that overlap where printed as one, with none of either left", () => {
    const first = "aaaa1111-bbbb2222-cccc3333";
    const second = "cccc3333-dddd4444-eeee5555";
    expect(hide(`x ${first}${second.slice(8)} y`, [first, second])).toBe(`x ${HIDDEN_KEY} y`);
    const both = `${first.slice(0, 18)}${second}`;
    expect(hide(`x ${both} y`, [first, second])).toBe(`x ${HIDDEN_KEY} y`);
  });

  it("hides a value wherever it is, more than once, and leaves other text as it was", () => {
    expect(hide(`a ${KEPT_VALUE} b ${KEPT_VALUE} c`, [KEPT_VALUE])).toBe(`a ${HIDDEN_KEY} b ${HIDDEN_KEY} c`);
    expect(hide("nothing to hide", [KEPT_VALUE])).toBe("nothing to hide");
    expect(hide(KEPT_VALUE, [])).toBe(KEPT_VALUE);
  });

  it("hides the longer value first, so one that holds another is hidden whole", () => {
    expect(hide(`token ${KEPT_VALUE}tail`, [KEPT_VALUE, `${KEPT_VALUE}tail`])).toBe(`token ${HIDDEN_KEY}`);
  });

  it("keeps room for every form of the longest key allowed, in the characters that cost the most to write down", () => {
    // Cost per character: an emoji is 12 percent-encoded, a control character 6 in JSON, a Latin letter 6 in percent or hex, ASCII 1 to 3; one that
    // changes in upper case or in the other normal form grows into several.
    for (const character of ["\u{1F511}", "\u0000", "\u00e9", "\u20ac", "%", "a", "\u0390", "\u01f0", "\uac01", "\n"]) {
      const value = character.repeat(MAX_KEPT_CHARACTERS);
      expect([...value]).toHaveLength(MAX_KEPT_CHARACTERS);
      for (const form of keptForms(value)) {
        expect(form.bytes.length).toBeLessThanOrEqual(KEPT_FORM_BYTES);
      }
    }
    // The costliest character reaches the room, so a smaller room is caught here and not only on paper.
    expect(Math.max(...keptForms("\u{1F511}".repeat(MAX_KEPT_CHARACTERS)).map((form) => form.bytes.length))).toBe(KEPT_FORM_BYTES);
  });

  it("hides a key written as Latin-1, in the other normal form, in upper and in lower case and with CRLF", () => {
    const wide = "pässwörd-Ünïcode-1234";
    const lines = "line-one-AAAA\nline-two-BBBB";
    const mixed = "Mixed-Case-Key-0123";
    const cases: [string, Buffer, string][] = [
      ["latin-1", Buffer.from(`x ${wide} y`, "latin1"), wide],
      ["nfd", Buffer.from(`x ${wide.normalize("NFD")} y`), wide],
      ["nfc", Buffer.from(`x ${wide.normalize("NFC")} y`), wide.normalize("NFD")],
      ["upper case", Buffer.from(`x ${mixed.toUpperCase()} y`), mixed],
      ["lower case", Buffer.from(`x ${mixed.toLowerCase()} y`), mixed],
      ["crlf", Buffer.from("x line-one-AAAA\r\nline-two-BBBB y"), lines],
    ];
    for (const [name, written, value] of cases) {
      const hidden = Buffer.from(hideKept(written, [value]));
      expect(hidden.toString("latin1"), name).toContain(HIDDEN_KEY);
      expect(hidden.length, name).toBeLessThan(written.length + HIDDEN_KEY.length);
      for (const form of keptForms(value)) {
        expect(hidden.includes(form.bytes), `${name}: ${form.bytes.toString("hex").slice(0, 16)}`).toBe(false);
      }
    }
  });

  // A key of one high byte matches the other order's text one byte off, so these cover both: a character above U+00FF in each order (the
  // other order does not find it), and the cases where the two orders match side by side.
  const WideKeys: [string, string][] = [
    ["ASCII", KEPT_VALUE],
    ["mixed, a character above U+00FF", "ключ-0123456789"],
    ["every character of one high byte", "ключевой-ключ"],
    ["Latin-1", "pässwörd-Ünïcode-1234"],
    ["one in upper case", "MixedCase-Key-0123"],
  ];

  for (const order of ["le", "be"] as const) {
    for (const [what, key] of WideKeys) {
      for (const bom of [true, false]) {
        it(`takes a UTF-16${order.toUpperCase()} file with its key (${what}${bom ? "" : ", no byte order mark"}) hidden and every other byte as it was`, () => {
          const before = "alpha ";
          const after = " omega and the rest of the file, ключ and all";
          const written = wideFile(`${before}${key}${after}`, order, bom);
          const hidden = Buffer.from(hideKept(written, [key]));
          const expected = Buffer.concat([wideFile(before, order, bom), wideMark(order), wideFile(after, order, false)]);
          expect(hidden.equals(expected)).toBe(true);
          expect(hidden.length % 2).toBe(0);
          // Cleaned a second time, nothing changes; the mark is no key.
          expect(Buffer.from(hideKept(hidden, [key])).equals(hidden)).toBe(true);
          // The key as the other order, and in lower case: also found, each with its own mark.
          const other = order === "le" ? "be" : "le";
          expect(
            Buffer.from(hideKept(wideFile(`${before}${key}${after}`, other, bom), [key])).equals(
              Buffer.concat([wideFile(before, other, bom), wideMark(other), wideFile(after, other, false)]),
            ),
          ).toBe(true);
        });
      }
    }
  }

  it("hides every form of a key in every charset a program writes it in, base64, hex, percent and JSON as UTF-16 too", () => {
    const key = 'ключ-0123456789+/="é';
    const bytes = Buffer.from(key);
    const texts = [
      bytes.toString("base64"),
      bytes.toString("base64").replace(/=+$/u, ""),
      bytes.toString("base64url"),
      bytes.toString("hex"),
      bytes.toString("hex").toUpperCase(),
      encodeURIComponent(key),
      JSON.stringify(key).slice(1, -1),
    ];
    const marks = { utf8: Buffer.from(HIDDEN_KEY), le: wideMark("le"), be: wideMark("be") };
    const as = (text: string, charset: keyof typeof marks): Buffer => {
      if (charset === "utf8") {
        return Buffer.from(text);
      }
      return charset === "le" ? Buffer.from(text, "utf16le") : Buffer.from(text, "utf16le").swap16();
    };
    for (const text of texts) {
      for (const charset of ["utf8", "le", "be"] as const) {
        const hidden = Buffer.from(hideKept(as(`x ${text} y`, charset), [key]));
        expect(hidden.equals(Buffer.concat([as("x ", charset), marks[charset], as(" y", charset)])), `${charset} ${text}`).toBe(true);
      }
    }
    // Each is a form, with the charset it is written in, and an open end is set against no less of it than writes the key's first eight characters.
    const made = keptForms(key);
    for (const charset of ["utf8", "utf16le", "utf16be"] as const) {
      expect(made.some((form) => form.charset === charset)).toBe(true);
    }
    for (const form of made) {
      expect(form.stops[0]).toBeGreaterThanOrEqual(form.charset === "utf8" ? 8 : 16);
      expect(form.stops.at(-1)).toBeLessThanOrEqual(form.bytes.length);
    }
  });

  it("hides a UTF-16 key that a window cut at an odd byte holds, and one beside another key", () => {
    for (const order of ["le", "be"] as const) {
      for (const [, key] of WideKeys) {
        const window = wideFile(`alpha ${key} omega`, order, false, 1);
        const hidden = Buffer.from(hideKept(window, [key]));
        // Off by one it is the odd place or the even: the key's letters are not left in either order.
        expect(hidden.includes(Buffer.from(key.slice(0, 8), "utf16le")), `${order} ${key}`).toBe(false);
        expect(hidden.includes(Buffer.from(key.slice(0, 8), "utf16le").swap16()), `${order} ${key}`).toBe(false);
        expect(hidden.includes(wideMark(order)) || hidden.includes(wideMark(order === "le" ? "be" : "le"))).toBe(true);
      }
    }
    // A character of another high byte before an ASCII key keeps its byte: the key's text in the other order is found only where a zero byte stands before it.
    const ascii = "kept-key-abcdefgh";
    const shifted = wideFile(`ж${ascii} end`, "le", false, 1);
    expect(Buffer.from(hideKept(shifted, [ascii])).equals(Buffer.concat([wideFile("ж", "le", false, 1), wideMark("le"), wideFile(" end", "le", false)]))).toBe(
      true,
    );
    // Two keys in a row, in the same file: each is one mark, the bytes between them as they were.
    const first = "ключ-0123456789";
    const second = "second-key-abcdefgh";
    const both = wideFile(`${first}-${second}!`, "le", false);
    expect(
      Buffer.from(hideKept(both, [first, second])).equals(
        Buffer.concat([wideMark("le"), wideFile("-", "le", false), wideMark("le"), wideFile("!", "le", false)]),
      ),
    ).toBe(true);
  });

  it("hides a key written in either byte order in one file, each place with a mark in the order it is written in", () => {
    const key = "ключ-0123456789";
    const written = Buffer.concat([wideFile(`a ${key} b`, "le", false), Buffer.from("|"), wideFile(`c ${key} d`, "be", false)]);
    const hidden = Buffer.from(hideKept(written, [key]));
    expect(hidden.includes(wideMark("le"))).toBe(true);
    expect(hidden.includes(wideMark("be"))).toBe(true);
  });

  it("merges the places of a key that overlaps itself into one, none of its beginning left over", () => {
    const key = "abcabcabc";
    expect(hide("abcabcabcabcabc", [key])).toBe(HIDDEN_KEY);
    expect(hide("x abcabcabcabcabcabc y", [key])).toBe(`x ${HIDDEN_KEY} y`);
    // Not a repeat of the key but two of it touching are two places.
    expect(hide("abcabcabcabcabcabcabcabcabc", [key])).toBe(HIDDEN_KEY);
    expect(hide(`${key} ${key}`, [key])).toBe(`${HIDDEN_KEY} ${HIDDEN_KEY}`);
  });

  it("fails closed past the most places it works through, whatever the keys, without holding them all", () => {
    const eight = "a".repeat(8);
    // At the most it is one mark; one place more throws.
    expect(Buffer.from(hideKept(Buffer.alloc(MAX_KEPT_PLACES + 7, 0x61), [eight])).toString()).toBe(HIDDEN_KEY);
    expect(() => hideKept(Buffer.alloc(MAX_KEPT_PLACES + 8, 0x61), [eight])).toThrow(KeptOverflow);
    // The degenerate keys over a file of the most it may be: refused as soon as the places are past the most, where holding every place took
    // gigabytes. How long a run takes is the runner's load as much as the work, so the work is counted instead: each place found is one more
    // search of the file, and a refusal that stops at the most makes about that many, where one that read on makes one for every place of the file.
    const keys = Array.from({ length: 16 }, (_, index) => "a".repeat(8 + index));
    const file = Buffer.alloc(10 * 1048576, 0x61);
    expect(searchesOf(() => expect(() => hideKept(file, keys, { open: true })).toThrow(KeptOverflow))).toBeLessThan(2 * MAX_KEPT_PLACES);
    // Few places of a long form cost as much: a key of 4096 characters over a few hundred KiB of itself repeating.
    const long = "a".repeat(4096);
    const near = Buffer.alloc(Math.ceil(MAX_KEPT_WORK / 4096) + 4096, 0x61);
    expect(near.length - 4095).toBeLessThan(MAX_KEPT_PLACES);
    expect(searchesOf(() => expect(() => hideKept(near, [long])).toThrow(KeptOverflow))).toBeLessThan(MAX_KEPT_WORK / 4096 + 100);
    // The work is what stops it, however long the file goes on: ten times the file costs no more searches than the most the work allows.
    const nearTen = Buffer.alloc(near.length * 10, 0x61);
    expect(searchesOf(() => expect(() => hideKept(nearTen, [long])).toThrow(KeptOverflow))).toBeLessThan(MAX_KEPT_WORK / 4096 + 100);
    expect(Buffer.from(hideKept(Buffer.alloc(Math.floor(MAX_KEPT_WORK / 4096) - 100 + 4095, 0x61), [long])).toString()).toBe(HIDDEN_KEY);
    // Places of every form and charset count, and places that are not found do not.
    expect(() => hideKept(Buffer.alloc(MAX_KEPT_PLACES + 8, 0x61), ["b".repeat(8)])).not.toThrow();
    const wide = Buffer.alloc(2 * (MAX_KEPT_PLACES + 8), 0x61);
    expect(() => hideKept(wide, ["\u6161".repeat(8)])).toThrow(KeptOverflow);
  });

  it("shows a stretch of the bytes after the places are found in all of them, a place across either cut whole, as its mark", () => {
    const data = Buffer.from(`ab ${KEPT_VALUE} cd ${KEPT_VALUE} ef`);
    const cut = (from: number, to: number): string => Buffer.from(hideKept(data, [KEPT_VALUE], { from, to })).toString();
    const first = data.indexOf(KEPT_VALUE);
    const second = data.lastIndexOf(KEPT_VALUE);
    expect(cut(first + 9, second + 9)).toBe(`${HIDDEN_KEY} cd ${HIDDEN_KEY}`);
    expect(cut(1, first)).toBe("b ");
    expect(cut(first + KEPT_VALUE.length, second)).toBe(" cd ");
    expect(cut(first + 1, first + 2)).toBe(HIDDEN_KEY);
    expect(cut(second + KEPT_VALUE.length, data.length)).toBe(" ef");
    // A cut in what only begins as the key does is no end of anything.
    const begun = Buffer.from(`ab ${KEPT_VALUE.slice(0, 12)} and more`);
    expect(Buffer.from(hideKept(begun, [KEPT_VALUE], { open: true, to: 15 })).toString()).toBe(`ab ${KEPT_VALUE.slice(0, 12)}`);
  });

  it("sets an end against a key eight characters at a time, whatever form it is written in, and hides what follows them right or wrong", () => {
    // biome-ignore lint/security/noSecrets: a made-up key
    const key = "acme_sk_/Q7m+Wz4/TnB8xLr2V9pKc3e";
    const isHidden = (text: string): boolean => hide(`x ${text}`, [key], { open: true }).endsWith(HIDDEN_KEY);
    const base64 = (text: string): string => Buffer.from(text).toString("base64").replace(/=+$/u, "");
    const hex = (text: string): string => Buffer.from(text).toString("hex");
    for (const form of [(text: string) => text, encodeURIComponent, hex, base64]) {
      for (let length = 9; length < key.length; length++) {
        const right = key.slice(0, length);
        expect(isHidden(form(right)), right).toBe(true);
        // Wrong from the first letter after a whole eight: hidden all the same, until as much is there as any form writes the second eight in, wrong as a whole.
        const wrong = isHidden(form(`${key.slice(0, 8)}${"~".repeat(length - 8)}`));
        expect(length < 16 ? wrong : length < 24 || !wrong, `${length}`).toBe(true);
      }
      // Seven characters show in every form, and no form tells of fewer than eight.
      expect(isHidden(form(key.slice(0, 7)))).toBe(false);
    }
    // The last stop leaves eight or more, so the whole key is never told by its last letters.
    const long = "a word and a word and more";
    const plain = keptForms(long).find((form) => form.bytes.toString() === long);
    expect(plain?.stops).toEqual([8, 16]);
  });

  it("answers an end the same whatever a letter of a key past the last whole eight there is, with any other values kept beside it", () => {
    // Two or three values, those besides the key cut out of guesses at it, as someone who has a page's text kept would choose them.
    const random = seeded(23);
    const letters = "abc_";
    const word = (length: number): string => Array.from({ length }, () => letters[random(letters.length)]).join("");
    const wide = (text: string): string => Buffer.from(text, "utf16le").toString("latin1");
    const hex = (text: string): string => Buffer.from(text).toString("hex");
    const plain = (text: string): string => text;
    let near = 0;
    for (let round = 0; round < 6000; round++) {
      const key = word(12 + random(16));
      const at = 8 + random(key.length - 8);
      const other = `${key.slice(0, at)}${letters[(letters.indexOf(key.charAt(at)) + 1 + random(3)) % 4]}${key.slice(at + 1)}`;
      const guess = (): string => [key, other][random(2)]?.slice(0, at + 1 + random(3)) ?? "";
      const chosen = Array.from({ length: 1 + random(2) }, () => {
        const from = random(3);
        return `${random(4) === 0 ? word(1) : ""}${`${guess()}${word(8)}`.slice(from, from + 8 + random(at))}`;
      });
      const form = [plain, plain, hex, wide][random(4)] ?? plain;
      const end = [word(random(3)), guess(), ["", word(1), chosen[0]?.slice(random(9)), ` ${word(random(6))}`][random(4)]].join("");
      // What an end may tell: the eight that hold the letter, all of them there, or the whole key.
      const stop = 8 * Math.ceil((at + 1) / 8);
      const told = key.length - stop >= 8 || stop === key.length ? stop : key.length;
      if ([key, other].some((each) => end.includes(each.slice(0, told)))) {
        continue;
      }
      near += 1;
      const data = Buffer.from(form(end), form === wide ? "latin1" : "utf8");
      const shown = [key, other].map((each) => Buffer.from(hideKept(data, [each, ...chosen], { open: true })).toString("latin1"));
      expect(shown[0], JSON.stringify({ key, other, chosen, end, form: form.name })).toBe(shown[1]);
    }
    expect(near).toBeGreaterThan(2000);
  });

  it("sets a whole match against all of a key but the bits its last base64 character shares with what follows", () => {
    const key = "acme_sk_quick";
    for (const [before, isWhole] of [
      ["", false],
      ["a", false],
      ["ab", true],
    ] as const) {
      const written = (value: string): string => Buffer.from(`${before}${value} and more`).toString("base64");
      expect(hide(written(key), [key]), before).toContain(HIDDEN_KEY);
      // The last letter wrong in its highest bits, and in its lowest.
      expect(hide(written(`${key.slice(0, -1)}+`), [key]), before).not.toContain(HIDDEN_KEY);
      expect(hide(written(`${key.slice(0, -1)}j`), [key]).includes(HIDDEN_KEY), before).toBe(!isWhole);
    }
  });

  it("shows what follows a whole key at the end, though another form of the key begins as it does and is longer", () => {
    const key = "kept-key-0123/+4567 é";
    expect(hide(`x ${key} y`, [key], { open: true })).toBe(`x ${HIDDEN_KEY} y`);
    expect(hide(`${Buffer.from(key).toString("base64").replace(/=+$/u, "")}\n`, [key], { open: true })).toBe(`${HIDDEN_KEY}\n`);
    // A longer key that begins with it has begun there as far as anyone can tell.
    expect(hide(`x ${key}ab`, [key, `${key}abcdefghijkl`], { open: true })).toBe(`x ${HIDDEN_KEY}`);
  });

  it("hides every place and merges them as a plain search for each form would, in bytes of any kind", () => {
    const random = seeded(11);
    const alphabet = ["abAB", "01-_", "\u00e9\u20ac\u043a\u043b\u044e\u0447", "\n"].join("");
    const word = (length: number): string => Array.from({ length }, () => alphabet[random(alphabet.length)]).join("");
    for (let round = 0; round < 400; round++) {
      const base = word(8 + random(6));
      const values = [base, base + word(1 + random(3)), word(random(3)) + base.slice(random(3)), word(8 + random(5))].filter((value) => [...value].length >= 8);
      const all = values.flatMap(keptForms);
      const chunks = Array.from({ length: 6 }, () => {
        const form = all[random(all.length)]?.bytes ?? Buffer.alloc(0);
        const pick = random(3);
        if (pick === 0) {
          return Buffer.from(word(random(5)));
        }
        return pick === 1 ? form : form.subarray(random(form.length));
      });
      const data = Buffer.concat(chunks);
      expect(Buffer.from(hideKept(data, values)).equals(hiddenByPlainSearch(data, all)), `${round}: ${data.toString("hex")}`).toBe(true);
      // And with an open end: no form and no beginning of one at the end is left in what is shown.
      const end = (all[random(all.length)]?.bytes ?? data).subarray(0, 8 + random(8));
      const opened = Buffer.from(hideKept(Buffer.concat([data, end]), values, { open: true }));
      for (const form of all) {
        expect(opened.includes(form.bytes), `${round}: ${form.bytes.toString("hex")}`).toBe(false);
      }
    }
  });

  it("hides no byte string that is no spelling of a key: the Latin-1 form is only for a value that fits in it", () => {
    const russian = "ключ-0123456789";
    const truncated = Buffer.from(russian, "latin1");
    expect(hideKept(truncated, [russian])).toBe(truncated);
    expect(hideKept(truncated, [russian], { open: true })).toBe(truncated);
  });

  it("reads an open end as a key's beginning from the fewest bytes any of the forms that are those bytes allows", () => {
    // The bytes of one value in UTF-8 are those of another in UTF-16LE: eight of them are eight characters of the first, and only four of the second.
    const spaced = "a\u0000b\u0000c\u0000d\u0000e\u0000f\u0000g\u0000h\u0000";
    const text = "abcdefgh";
    const cut = Buffer.from(spaced).subarray(0, 8);
    expect(Buffer.from(hideKept(Buffer.concat([Buffer.from("x"), cut]), [text, spaced], { open: true })).toString()).toBe(`x${HIDDEN_KEY}`);
    expect(Buffer.from(hideKept(Buffer.concat([Buffer.from("x"), cut]), [spaced, text], { open: true })).toString()).toBe(`x${HIDDEN_KEY}`);
  });

  it("changes nothing but the places it finds: any other byte stays where it is, and no key leaves the bytes the same", () => {
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0xe9, 0x80, 0xc3, 0x28, 0xf0, 0x90]);
    const none = hideKept(binary, [KEPT_VALUE]);
    expect(none).toBe(binary);
    const holding = Buffer.concat([binary, Buffer.from(KEPT_VALUE), binary]);
    expect(Buffer.from(hideKept(holding, [KEPT_VALUE])).equals(Buffer.concat([binary, Buffer.from(HIDDEN_KEY), binary]))).toBe(true);
  });

  it("hides a key with a tilde in the standard base64 it takes after other bytes, where it differs from base64url", () => {
    // `~` followed by `?` or the end of a group makes the standard alphabet write `+` and `/` where base64url writes `-` and `_`.
    const key = "tilde-key~~value~?>-test";
    for (const before of ["", "a", "ab", "user:"]) {
      const standard = Buffer.from(`${before}${key}`).toString("base64").replace(/=+$/u, "");
      const url = Buffer.from(`${before}${key}`).toString("base64url");
      expect(standard).toMatch(/[+/]/u);
      for (const [name, written] of [
        ["base64", standard],
        ["base64url", url],
      ] as const) {
        const hidden = hide(`Authorization: Basic ${written}\n`, [key]);
        expect(hidden, `${name} after ${JSON.stringify(before)}`).toContain(HIDDEN_KEY);
        // Not the middle of it, and so neither the `+` nor the `/` that only the standard alphabet writes inside the key.
        expect(hidden, `${name} after ${JSON.stringify(before)}`).not.toMatch(/[+/]/u);
        expect(hidden, `${name} after ${JSON.stringify(before)}`).not.toContain(written.slice(4, 14));
      }
    }
    // Every shifted form is one of the forms, beside the ones that agree with base64url.
    const made = keptForms(key).map((form) => form.bytes.toString("latin1"));
    for (const before of ["", "a", "ab"]) {
      const standard = Buffer.from(`${before}${key}`).toString("base64").replace(/=+$/u, "");
      expect(made.some((form) => /[+/]/u.test(form) && standard.includes(form))).toBe(true);
    }
  });

  it("builds the forms of a value with a lone surrogate, as a program writing it as UTF-8 writes it, and does not throw", () => {
    const value = "kept-lone-\ud800-key";
    expect(() => keptForms(value)).not.toThrow();
    const written = value.toWellFormed();
    expect(written).toBe("kept-lone-\ufffd-key");
    expect(hide(`before ${written} after`, [value])).toBe(`before ${HIDDEN_KEY} after`);
    expect(hide(`before ${encodeURIComponent(written)} after`, [value])).toBe(`before ${HIDDEN_KEY} after`);
    expect(hide(`before ${Buffer.from(written).toString("hex")} after`, [value])).toBe(`before ${HIDDEN_KEY} after`);
    // Nothing else is touched, and a value with only a lone surrogate beside a plain one hides both.
    expect(hide("plain text", [value])).toBe("plain text");
    expect(hide(`${written} and ${KEPT_VALUE}`, [value, KEPT_VALUE])).toBe(`${HIDDEN_KEY} and ${HIDDEN_KEY}`);
  });

  it("hides the beginning of a key at the end of the bytes, cut in the middle of a character too", () => {
    const wide = "kept-ключ-0123456789-test";
    const whole = Buffer.from(wide);
    for (const cut of [11, 12, 13, whole.length - 1]) {
      expect(Buffer.from(hideKept(whole.subarray(0, cut), [wide], { open: true })).toString(), `${cut}`).toBe(HIDDEN_KEY);
    }
    // Seven characters and half of the eighth are not a key's beginning, in UTF-8 or in UTF-16.
    expect(Buffer.from(hideKept(whole.subarray(0, 10), [wide], { open: true })).equals(whole.subarray(0, 10))).toBe(true);
    const key = KEPT_VALUE;
    expect(hideKept(Buffer.from("x kept-ke"), [key], { open: true })).toEqual(Buffer.from("x kept-ke"));
    expect(Buffer.from(hideKept(Buffer.from("x kept-key"), [key], { open: true })).toString()).toBe(`x ${HIDDEN_KEY}`);
    const short = Buffer.from("x kept-ke", "utf16le");
    expect(hideKept(short, [key], { open: true })).toBe(short);
    const long = Buffer.from("x kept-key", "utf16le");
    // Found in either byte order at once (the other order's text starts a byte before it), only the one at the even byte is a place.
    const hidden = Buffer.from(hideKept(long, [key], { open: true }));
    expect(hidden.equals(Buffer.concat([long.subarray(0, 4), wideMark("le")]))).toBe(true);
    const swapped = Buffer.from(hideKept(Buffer.from(long).swap16(), [key], { open: true }));
    expect(swapped.equals(Buffer.concat([Buffer.from(long).swap16().subarray(0, 4), wideMark("be")]))).toBe(true);
    // The same for a key of other high bytes, where the orders do not meet.
    const russian = "ключ-0123456789";
    for (const order of ["le", "be"] as const) {
      const cut = wideFile(`x ${russian.slice(0, 9)}`, order, false);
      expect(Buffer.from(hideKept(cut, [russian], { open: true })).equals(Buffer.concat([wideFile("x ", order, false), wideMark(order)])), order).toBe(true);
    }
  });
});
