/**
 * An asterisk that marks nothing is the asterisk. A reply's `find src -name '*.ts' | xargs wc -l`, sent without a code fence, lost its `*` and drew the rest
 * of the line in italics, so the command a person copied found nothing: a mark with no partner opened a style to the end of its block.
 */
import { describe, expect, test } from "vitest";

import { parseBlocks, parseBlocksFrom, parseInline, plainLine, plainWords, type Span } from "./markdown";

const plain = (text: string) =>
  parseInline(text)
    .map((s) => s.text)
    .join("");
/** The words of each style, in order: `i` italic, `b` bold, `bi` both. */
const styled = (spans: Span[]) => spans.flatMap((s) => (s.bold || s.italic ? [[`${s.bold ? "b" : ""}${s.italic ? "i" : ""}`, s.text]] : []));
const words = (text: string) => parseBlocks(text).flatMap((b) => ("spans" in b ? [b.spans.map((s) => s.text).join("")] : []));

const COMMAND = "find src -name '*.ts' | xargs wc -l";
const REPLY = `${COMMAND}\n\nThat's it, one line: it walks every .ts file under src and wc totals the lines. If you'd rather see per-file counts without the total, swap wc -l for wc -l | sort -n and it sorts them smallest first.`;

describe("the reply that lost its asterisk", () => {
  test("is drawn as written, with nothing in italics", () => {
    expect(words(REPLY)[0]).toBe("find src -name '*.ts' | xargs wc -l");
    expect(parseBlocks(REPLY).flatMap((b) => ("spans" in b ? styled(b.spans) : []))).toEqual([]);
  });
  test("is copied as written", () => {
    expect(plainWords(REPLY).startsWith("find src -name '*.ts' | xargs wc -l\n\nThat's it")).toBe(true);
  });
  test("keeps its asterisk at every step while it streams, and never flashes italic", () => {
    let parsed = null;
    for (let n = 1; n <= REPLY.length; n++) {
      parsed = parseBlocksFrom(parsed, REPLY.slice(0, n), { partial: true });
      const first = parsed.blocks[0];
      if (!("spans" in first)) throw new Error("not words");
      expect(first.spans.map((s) => s.text).join("")).toBe(COMMAND.slice(0, n));
      expect(styled(first.spans)).toEqual([]);
    }
  });
});

describe("an asterisk that marks nothing stays", () => {
  test.each([
    ["find . -name '*.ts' -o -name '*.tsx'"],
    ['find . -name "*.ts" -o -name "*.tsx"'],
    ["find . -not -path '*/node_modules/*' -not -path '*/.git/*'"],
    ["rm '*.tmp' *.log"],
    ["Ignore *.log and dist/* for now"],
    ["SELECT COUNT(*) FROM orders WHERE total > 10"],
    ["SELECT *, COUNT(*) FROM orders"],
    ["tr '*' '_' and then '*' again"],
    ["*/5 9-17 * * 1-5 runs every five minutes"],
    ["2*3*4 = 24 and a*b*c"],
    ["int *p, *q; and (*p).x = (*q).y"],
    ["f(*args, **kwargs) passes both on"],
    ["src/**/*.ts and '**/*.js' and lib/**"],
    ['glob("**/*.ts", "**/*.tsx") and then "**/dist/**"'],
    ["src/**/a.ts and then lib**"],
    ["(**) and then foo**"],
    ["(**/*.ts, '**')"],
    ["(**/x/ and '**')"],
    ["*.log and '*.ts'"],
    ["*.log and '*/x'"],
    ["*.log and '*.{ts,tsx}'"],
    ["tr '*' and then '*' and \"*\""],
    ["(*.env*) matches both"],
    ["*excludes '*.ts' files"],
    ["*excludes '*.{ts,js}' files"],
    ["*excludes '*/x' and '*'"],
    ["*.log and '*.' both"],
    ['*Required fields. Run ls "$dir"*.{a,b}'],
    ["the operators '**' and then foo**"],
    ["*\"Required\" fields. Run tr '*' '_' to strip them"],
    ["*'tis the season; tr '*' x"],
    ["*\"quoted\" then '*'"],
    ["a footnote *'s and '*' glob"],
    ["*\"a\" and '*.' and '*/x'"],
    ["*\"a\" and --include='*' or f('*')"],
    ['*"Required" fields. Run rm "$dir"*\'.tmp\''],
    ['*"Required" fields. Run ls "$dir"*/x'],
    ['*Required fields. Run ls "$dir"*/x "$dir"*\'.tmp\' "$dir"*.log'],
    ['*.log "$dir"*. too'],
    ['(*"a" and "b"*\'s'],
    // A star between a quote and a stop, a slash or a quote reads as a glob's, never as the end of italics: a command keeps its star, at the cost of a quotation's.
    ["rg -g '**/node_modules**' x"],
    ["'**/test**', '**/*spec**'"],
    ['"**/foo**/bar" and "**/foo**.ts"'],
    ["ls {**/a**,**/b**}"],
    ["'**.log**' and \"**.env**\""],
    ['ls *"$dir"*/'],
    ['ls *"$dir"*.'],
    ['ls -d *"$name"*/ | wc -l'],
    ['cp *"$a"*"$b" dest'],
    ["rm *'old'*'.tmp'"],
    ['They call it *"the best"*.'],
    ["It is *'the best'*. Or *“I’ll be there”*."],
    ['*He said "no"*. Then *she said "yes"*.'],
    ['(*"Dune"*\'s plot)'],
    ["2 ** 3 is 8, and 2**3 is 8"],
    ["**/*.ts and lib/** are globs"],
    ["The card ends ****1234, the other ****5678"],
    ["j***@gmail.com has it"],
    ["Price: $5*"],
    ["*excludes tax"],
    ["so *far and no further"],
    ["so **far and no further"],
    ["an _opening underscore, alone"],
  ])("%s", (text) => {
    expect(plain(text)).toBe(text);
    expect(styled(parseInline(text))).toEqual([]);
  });
  test("a lone one before real italics takes nothing from them", () => {
    expect(styled(parseInline("a *footnote and *real* italics"))).toEqual([["i", "real"]]);
    expect(plain("a *footnote and *real* italics")).toBe("a *footnote and real italics");
  });
  test("two of them on two lines do not pair", () => {
    expect(words("find . -name '*.ts'\nfind . -name '*.js'")).toEqual(["find . -name '*.ts'\nfind . -name '*.js'"]);
  });
  test("one that could open or close does not pair across lines", () => {
    expect(words("a'*b and more\nc'*d")).toEqual(["a'*b and more\nc'*d"]);
    expect(words("a *b and more\n(c '*)")).toEqual(["a *b and more\n(c '*)"]);
    expect(parseBlocks("단어*강조\n단어*는").flatMap((b) => ("spans" in b ? styled(b.spans) : []))).toEqual([]);
    expect(words("단어*강조\n단어*는")).toEqual(["단어*강조\n단어*는"]);
  });
  test("inside bold, the bold holds and the asterisk stays", () => {
    expect(styled(parseInline("**all the '*.ts' files** here"))).toEqual([["b", "all the '*.ts' files"]]);
  });
});

describe("italic and bold still work", () => {
  test.each([
    ["*Dune*", [["i", "Dune"]]],
    [
      "I read '*Dune*' and \"*Emma*\".",
      [
        ["i", "Dune"],
        ["i", "Emma"],
      ],
    ],
    [
      "(*see below*) and *he*/*she*",
      [
        ["i", "see below"],
        ["i", "he"],
        ["i", "she"],
      ],
    ],
    [
      '(*"Dune"*) and *really?*',
      [
        ["i", '"Dune"'],
        ["i", "really?"],
      ],
    ],
    [
      "*Sylo*s and 🎬*Dune*🎬",
      [
        ["i", "Sylo"],
        ["i", "Dune"],
      ],
    ],
    ["*one line\nand the next*", [["i", "one line\nand the next"]]],
    ["the *.env* file", [["i", ".env"]]],
    [
      "**bold** and ***both***",
      [
        ["b", "bold"],
        ["bi", "both"],
      ],
    ],
    [
      "**very *soon* now**",
      [
        ["b", "very "],
        ["bi", "soon"],
        ["b", " now"],
      ],
    ],
    ["**Note:**read this", [["b", "Note:"]]],
    [
      "Price:**$5** and **.NET 8** and **/compact**",
      [
        ["b", "$5"],
        ["b", ".NET 8"],
        ["b", "/compact"],
      ],
    ],
    [
      '이것은 **"강조"**는 아니고 *"강조"*라고',
      [
        ["b", '"강조"'],
        ["i", '"강조"'],
      ],
    ],
    ["단어*강조*는 그대로", [["i", "강조"]]],
    ['*"Yes!"* and then', [["i", '"Yes!"']]],
    ['They call it *"the best"* here', [["i", '"the best"']]],
    ["Add it to your env file (**.env**).", [["b", ".env"]]],
    [
      "(**.env** file) and [**.gitignore**]",
      [
        ["b", ".env"],
        ["b", ".gitignore"],
      ],
    ],
    ["run it again (**/compact** now)", [["b", "/compact"]]],
    [
      "_so_ it _is_",
      [
        ["i", "so"],
        ["i", "is"],
      ],
    ],
  ])("%s", (text, marks) => {
    expect(styled(parseInline(text))).toEqual(marks);
  });
});

describe("words still arriving", () => {
  const live = (text: string) => styled(parseInline(text, { partial: true }));
  test("a mark that opens on a word styles the rest until it closes, so nothing re-flows", () => {
    expect(live("so *far")).toEqual([["i", "far"]]);
    expect(live("so **far")).toEqual([["b", "far"]]);
    expect(live("so ***far")).toEqual([["bi", "far"]]);
  });
  test("a mark that opens on no word waits for its partner", () => {
    for (const text of ["use *.ts", "SELECT *, COUNT(*)", "*/5 * * *", "src/**/*.ts", "card ****1234"]) expect(live(text)).toEqual([]);
  });
  test("in a heading, a list, a table cell and a link's words as in a paragraph, and in none once whole", () => {
    const kinds = ["## so *far", "- so *far", "1. so *far", "| a *b |\n| - |\n| so *far", "| so *far", "[so *far](https://exa"];
    const italics = (text: string, partial: boolean) =>
      parseBlocks(text, { partial }).flatMap((b) =>
        (b.kind === "table" ? [...b.head, ...b.rows.flat()] : "spans" in b ? [b.spans] : []).flatMap((spans) => styled(spans)),
      );
    for (const text of kinds) {
      expect(italics(text, true), text).toEqual([["i", "far"]]);
      expect(italics(text, false), text).toEqual([]);
    }
  });
  test("a bold in brackets that opens on a stop waits for its partner, so a glob never flashes", () => {
    expect(live("look in (**/api")).toEqual([]);
    expect(live("look in (**/*.ts")).toEqual([]);
    expect(live("look in (**/api**")).toEqual([["b", "/api"]]);
  });
  test("only the last block is still arriving: a lone mark in one before it is itself", () => {
    const [first, second] = parseBlocksFrom(null, "so *far\n\nand *then", { partial: true }).blocks;
    if (!("spans" in first) || !("spans" in second)) throw new Error("not words");
    expect(styled(first.spans)).toEqual([]);
    expect(styled(second.spans)).toEqual([["i", "then"]]);
  });
  test("the same words, whole, are read again", () => {
    const long = `${"A paragraph long enough to be worth keeping, with **bold** words in it. ".repeat(3)}and *then`;
    const arriving = parseBlocksFrom(null, long, { partial: true });
    const whole = parseBlocksFrom(arriving, long);
    expect(whole.blocks).toEqual(parseBlocks(long));
    expect(parseBlocksFrom(null, long).blocks).toEqual(parseBlocks(long));
    expect(whole.blocks).not.toEqual(arriving.blocks);
  });
  test("a label cut short shows no mark", () => {
    expect(plainLine("Checking **the flight pri")).toBe("Checking the flight pri");
    expect(plainLine("Running find src -name '*.ts' now")).toBe("Running find src -name '*.ts' now");
  });
});

test("a document's pictures keep their italics side by side, and beside a word", () => {
  const doc = parseBlocks("![build](https://example.com/a.svg)![cover](https://example.com/b.svg) and see![map](https://example.com/c.png)", {
    document: true,
  });
  expect(doc.flatMap((b) => ("spans" in b ? styled(b.spans) : []))).toEqual([
    ["i", "Image: build"],
    ["i", "Image: cover"],
    ["i", "Image: map"],
  ]);
});
