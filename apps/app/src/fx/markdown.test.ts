import { describe, expect, test } from "vitest";

import {
  forgetWholeParses,
  hostOf,
  linkAt,
  linkHosts,
  linkSpans,
  linksIn,
  mayHoldTable,
  type ParsedBlocks,
  parseBlocks,
  parseBlocksFrom,
  parseInline,
  shortLink,
  spokenText,
  TABLE_LINK_MAX,
  wholeWords,
} from "./markdown";

const plain = (t: string) =>
  parseInline(t)
    .map((s) => s.text)
    .join("");

describe("parseInline", () => {
  test("bold, italic with * and _, and both", () => {
    expect(parseInline("a **b** *c* _d_ e")).toEqual([
      { text: "a ", bold: false, italic: false },
      { text: "b", bold: true, italic: false },
      { text: " ", bold: false, italic: false },
      { text: "c", bold: false, italic: true },
      { text: " ", bold: false, italic: false },
      { text: "d", bold: false, italic: true },
      { text: " e", bold: false, italic: false },
    ]);
    expect(parseInline("***both***").map((s) => [s.text, s.bold, s.italic])).toEqual([["both", true, true]]);
  });
  test("snake_case and spaced asterisks stay literal", () => {
    expect(plain("use snake_case_name and 2 * 3 * 4")).toBe("use snake_case_name and 2 * 3 * 4");
    expect(parseInline("snake_case_name").every((s) => !s.italic)).toBe(true);
  });
  test("an unclosed marker styles the rest while words arrive, as it will read once closed", () => {
    expect(parseInline("so *far", { partial: true }).map((s) => [s.text, !!s.italic])).toEqual([
      ["so ", false],
      ["far", true],
    ]);
    expect(parseInline("x **bo", { partial: true }).map((s) => [s.text, s.bold])).toEqual([
      ["x ", false],
      ["bo", true],
    ]);
    expect(parseInline("see `co").map((s) => [s.text, !!s.code])).toEqual([
      ["see ", false],
      ["co", true],
    ]);
  });
  test("code keeps its markers literal", () => {
    expect(parseInline("`a*b*c`")).toEqual([{ text: "a*b*c", bold: false, italic: false, code: true }]);
  });
  test("links: whole, still arriving, bare, with trailing punctuation", () => {
    expect(parseInline("[BBC](https://bbc.com/x)")[0]).toMatchObject({ text: "BBC", href: "https://bbc.com/x" });
    expect(parseInline("[BBC](https://bb")).toEqual([{ text: "BBC", bold: false, italic: false }]);
    expect(parseInline("go to https://sylo.im/a.")[1]).toMatchObject({ text: "https://sylo.im/a", href: "https://sylo.im/a" });
    expect(plain("a [not a link] b")).toBe("a [not a link] b");
  });
  test("bare phone numbers and sites a reply names are tappable", () => {
    const call = parseInline("You can call or text 988 any time.");
    expect(call.map((s) => [s.text, s.href])).toEqual([
      ["You can call or text ", undefined],
      ["988", "tel:988"],
      [" any time.", undefined],
    ]);
    expect(parseInline("Call (800) 273-8255 now").find((s) => s.href)).toMatchObject({ text: "(800) 273-8255", href: "tel:8002738255" });
    expect(parseInline("or +1 650-555-0102.").find((s) => s.href)).toMatchObject({ href: "tel:+16505550102" });
    expect(parseInline("see findahelpline.com.").find((s) => s.href)).toMatchObject({ text: "findahelpline.com", href: "https://findahelpline.com" });
    expect(parseInline("call or text **988** (Suicide").find((s) => s.href)).toMatchObject({ text: "988", bold: true, href: "tel:988" });
    // plain text stays plain
    expect(parseInline("text HOME to 741741").some((s) => s.href)).toBe(false);
    expect(parseInline("in 988 BC the year 1999").some((s) => s.href)).toBe(false);
    expect(parseInline("mail me@example.com").some((s) => s.href)).toBe(false);
  });
  test("escapes", () => {
    expect(plain("\\*not italic\\*")).toBe("*not italic*");
  });
});

describe("parseBlocks", () => {
  test("headings, rules, lists", () => {
    const b = parseBlocks("# One\n\n## Two\n### Three\n\n---\n\n1. a\n2. b\n\n- x\n* y\n  - z");
    expect(b.map((x) => x.kind)).toEqual(["h", "h", "h", "hr", "li", "li", "li", "li", "li"]);
    expect(b.filter((x) => x.kind === "h").map((x) => (x as { level: number }).level)).toEqual([1, 2, 3]);
    const nested = b[8];
    expect(nested.kind === "li" && nested.depth).toBe(1);
    expect(b[4].kind === "li" && b[4].marker).toBe("1.");
  });
  test("a number of three digits before a full stop is a sentence, not a list's marker", () => {
    for (const text of ["144. anything else you want me to take off your plate?", "144.", "2026) was a good year"]) {
      expect(parseBlocks(text).map((x) => x.kind)).toEqual(["p"]);
    }
    expect(parseBlocks("12. twelve")[0]).toMatchObject({ kind: "li", marker: "12." });
    expect(parseBlocks("1.")[0]).toMatchObject({ kind: "li", marker: "1." });
  });
  test("a lone hash is not a heading, a bare marker mid-stream is", () => {
    expect(parseBlocks("#hashtag")[0].kind).toBe("p");
    expect(parseBlocks("##")[0].kind).toBe("h");
  });
  test("fenced code, open while streaming", () => {
    const open = parseBlocks("before\n\n```ts\nconst a = 1;");
    expect(open[1]).toEqual({ kind: "code", lang: "ts", code: "const a = 1;", open: true });
    const closed = parseBlocks("```\nx\ny\n```\nafter");
    expect(closed[0]).toEqual({ kind: "code", lang: "", code: "x\ny", open: false });
    expect(closed[1].kind).toBe("p");
  });
  test("tables with alignment, ragged rows, and while the separator is still arriving", () => {
    const t = parseBlocks("| Name | Qty |\n|:--|--:|\n| a | 1 |\n| b |\n\nafter");
    expect(t[0].kind).toBe("table");
    if (t[0].kind !== "table") throw new Error();
    expect(t[0].align).toEqual(["left", "right"]);
    expect(t[0].rows.length).toBe(2);
    expect(t[0].rows[1][1]).toEqual([]);
    expect(t[1].kind).toBe("p");
    expect(parseBlocks("| Name | Qty |")[0].kind).toBe("table");
    expect(parseBlocks("| Name | Qty |\n|--")[0].kind).toBe("table");
    expect(parseBlocks("Name | Qty\n--- | ---\na | 1")[0].kind).toBe("table");
  });
  test("quotes", () => {
    const b = parseBlocks("> quoted\n> more\n\nplain");
    expect(b[0]).toMatchObject({ kind: "p", quote: true });
    expect(b[1]).toMatchObject({ kind: "p", quote: false });
  });
  test("prefix-stable: appending only changes the last block", () => {
    const src = "# T\n\nPara one\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x\n```\n\n- one\n- two *it";
    for (let i = 1; i < src.length; i++) {
      const a = parseBlocks(src.slice(0, i));
      const b = parseBlocks(src.slice(0, i + 1));
      for (let k = 0; k < a.length - 1; k++) expect(b[k]).toEqual(a[k]);
    }
  });
});

describe("wholeWords", () => {
  test("a word still arriving waits; a whole one, a lone first word and a long run show as they are", () => {
    expect(wholeWords("Hello wor")).toBe("Hello ");
    expect(wholeWords("Hello world.")).toBe("Hello world.");
    expect(wholeWords("Hello world ")).toBe("Hello world ");
    expect(wholeWords("Hello")).toBe("Hello");
    expect(wholeWords("See https://example.com/a/very/long/path")).toBe("See https://example.com/a/very/long/path");
    expect(wholeWords("Milk\n- Egg")).toBe("Milk\n- ");
    expect(parseBlocks(wholeWords("Milk\n- Egg")).map((b) => b.kind)).toEqual(["p", "li"]);
  });
});

describe("linksIn", () => {
  test("each link once, in order, with all of its words, from paragraphs, lists and tables", () => {
    const src =
      "Try [the **big** one](https://example.com/a) or call 988.\n\n- https://example.com/b\n\n| Where | Site |\n|---|---|\n| Here | [again](https://example.com/a) |\n| There | example.org |";
    expect(linksIn(src)).toEqual([
      { text: "the big one", href: "https://example.com/a" },
      { text: "988", href: "tel:988" },
      { text: "https://example.com/b", href: "https://example.com/b" },
      { text: "example.org", href: "https://example.org" },
    ]);
    expect(linksIn("No links here.")).toEqual([]);
  });
});

describe("a sender's address in a heads-up", () => {
  const links = (src: string) => linksIn(src).map((l) => l.href);

  test("is no link, and no part of it is: a hyphenated, multi-label or non-Latin domain, or a local part that reads as a site", () => {
    for (const address of [
      "service@paypal-secure.example.net",
      "alerts@a.b-c.d-e.example.com",
      "billing@xn--bcher-kva-shop.example.org",
      "info@bücher-shop.example.com",
      "hi@почта.example.com",
      "x@mail_secure.example.net",
      "alerts.com@mail.example.net",
      "chase.net@evil.example.org",
      "paypal.com.secure@evil.example.org",
      "paypal.com+x@evil.example.org",
      "paypal.com_x@evil.example.org",
      "paypal.com&x@evil.example.org",
      "paypal.com'x@evil.example.org",
      "paypal.com!x@evil.example.org",
      "paypal.com=x@evil.example.org",
      "paypal.com#x@evil.example.org",
      "paypal.com~x@evil.example.org",
      "paypal.com.@evil.example.org",
      "www.paypal.com.x@evil.example.org",
    ]) {
      expect(links(`**PayPal** (${address}) · security\nSecurity alert: sign in`)).toEqual([]);
      expect(links(`${address} wrote`)).toEqual([]);
    }
  });

  test("a site named beside it is still a link, whole", () => {
    expect(links("**Bank** (a@paypal-secure.example.net) see example.com and www.my-bank.example.net/login.")).toEqual([
      "https://example.com",
      "https://www.my-bank.example.net/login",
    ]);
  });
});

describe("a site that is not part of an address", () => {
  const links = (src: string) => linksIn(src).map((l) => l.href);

  test("an @ inside the path, or after a space, leaves the site a link", () => {
    expect(links("read medium.com/@jack today")).toEqual(["https://medium.com/@jack"]);
    expect(links("see example.com/a?b=c@d now")).toEqual(["https://example.com/a?b=c@d"]);
    expect(links("see weather.gov, then mail me@x.example.org")).toEqual(["https://weather.gov"]);
    expect(links("call 988 or see [the site](https://example.org/x), my-garden-supply.example.com and www.example.org/a/b")).toEqual([
      "tel:988",
      "https://example.org/x",
      "https://my-garden-supply.example.com",
      "https://www.example.org/a/b",
    ]);
  });

  test("a site in italic or bold underscores still links, and one inside a longer name still does not", () => {
    for (const src of ["_example.com_", "see __example.com__ now", "*_example.com_*", "_www.example.com/x_"]) expect(links(src)).toHaveLength(1);
    expect(links("x_example.com and foo_bar.example.com")).toEqual([]);
  });
});

describe("words from a mail, which the edge marks with a zero width space so nothing in them is a link (packages/loop `unlinked`)", () => {
  const links = (src: string) => linksIn(src).map((l) => l.href);
  const ZW = "\u200B";

  test("the same words unmarked are links, marked are none, and read the same", () => {
    const raw =
      "Security alert: call 800-555-0199 or visit paypal-secure.example.net now, www.evil-site.example.net/login, https://evil.example.com/pay, or call 988";
    const marked = `Security alert: call 800-555${ZW}-0199 or visit paypal-secure${ZW}.example${ZW}.net now, www${ZW}.evil-site${ZW}.example${ZW}.net/login, https:${ZW}//evil${ZW}.example${ZW}.com/pay, or call 9${ZW}88`;
    expect(links(raw)).toEqual([
      "tel:8005550199",
      "https://paypal-secure.example.net",
      "https://www.evil-site.example.net/login",
      "https://evil.example.com/pay",
      "tel:988",
    ]);
    expect(links(marked)).toEqual([]);
    expect(plain(marked).replaceAll(ZW, "")).toBe(raw);
  });
});

describe("a reminder made from a mail, said as Sylo's own line (apps/edge `reminderText`)", () => {
  const ZW = "\u200B";
  test("marked words give no link, with a site, a number or an address in them", () => {
    for (const text of [
      `Reply to PayPal about Your receipt: verify at paypal-verify${ZW}.com or call 800-555${ZW}-0199`,
      `Reply to alerts@secure-paypal${ZW}.com about Your receipt from paypal${ZW}.com`,
    ]) {
      expect(linksIn(`Reminder: ${text}`).map((l) => l.href)).toEqual([]);
    }
  });
});

describe("a document (parseBlocks with `document`)", () => {
  const doc = (src: string) => parseBlocks(src, { document: true });

  test("a heading has four sizes, and h5 and h6 read as the fourth; a reply keeps three", () => {
    expect(doc("# a\n\n#### b\n\n###### c").map((b) => (b.kind === "h" ? b.level : 0))).toEqual([1, 4, 4]);
    expect(parseBlocks("#### b").map((b) => (b.kind === "h" ? b.level : 0))).toEqual([3]);
  });

  test("a list nests by how far in an item sits, whatever the indent unit, and a reply's stays two deep", () => {
    const src = "- a\n    - b\n        - c\n            - d\n- e";
    expect(doc(src).map((b) => (b.kind === "li" ? b.depth : -1))).toEqual([0, 1, 2, 3, 0]);
    expect(parseBlocks(src).map((b) => (b.kind === "li" ? b.depth : -1))).toEqual([0, 2, 2, 2, 0]);
    const two = "1. one\n  - nested\n  - nested too\n2. two";
    expect(doc(two).map((b) => (b.kind === "li" ? [b.marker, b.depth] : null))).toEqual([
      ["1.", 0],
      ["•", 1],
      ["•", 1],
      ["2.", 0],
    ]);
  });

  test("a list that ends starts the next at depth 0", () => {
    expect(doc("- a\n  - b\n\ntext\n\n- c").map((b) => (b.kind === "li" ? b.depth : -1))).toEqual([0, 1, -1, 0]);
  });

  test("task boxes", () => {
    const [todo, done] = doc("- [ ] write it\n- [x] read it");
    expect(todo).toMatchObject({ kind: "li", marker: "☐", task: true });
    expect(done).toMatchObject({ kind: "li", marker: "☑", task: true });
    expect(parseBlocks("- [ ] write it")[0]).toMatchObject({ marker: "•" });
  });

  test("raw HTML never reaches the page as markup, and its words stay", () => {
    const [p] = doc("a <b>bold</b> word<br>and <script>alert(1)</script> more <!-- hidden -->");
    expect(p.kind === "p" && p.spans.map((s) => s.text).join("")).toBe("a bold word\nand alert(1) more ");
  });

  test("code keeps its angle brackets, fenced or inline", () => {
    expect(doc("```html\n<div>hi</div>\n```")[0]).toMatchObject({ kind: "code", code: "<div>hi</div>" });
    const [p] = doc("use `<div>` here");
    expect(p.kind === "p" && p.spans.map((s) => s.text).join("")).toBe("use <div> here");
  });

  test("an image is its words and is never a link, so nothing is fetched", () => {
    const [p] = doc("see ![a chart](https://example.com/chart.png) and ![](https://example.com/x.png)");
    expect(p.kind === "p" && p.spans.map((s) => s.text).join("")).toBe("see Image: a chart and Image");
    expect(p.kind === "p" && p.spans.some((s) => s.href)).toBe(false);
  });

  test("tables, quotes, rules and code are the same blocks as in a reply", () => {
    const kinds = doc("| a | b |\n| - | - |\n| 1 | 2 |\n\n> quoted\n\n---\n\n```\ncode\n```").map((b) => b.kind);
    expect(kinds).toEqual(["table", "p", "hr", "code"]);
  });
});

describe("a document's directive fences", () => {
  const doc = (src: string) => parseBlocks(src, { document: true });
  const words = (src: string) => doc(src).flatMap((b) => ("spans" in b ? [b.spans.map((s) => s.text).join("")] : []));

  test("never shows a line of colons as words: a stray closing fence, and a named one with its title, mark where a block starts or ends", () => {
    expect(words("The last section.\n\n:::")).toEqual(["The last section."]);
    expect(words('Before\n:::note{title="Heads up"}\nInside\n:::\nAfter')).toEqual(["Before", "Inside", "After"]);
    expect(words("::::tip\nKept\n::::")).toEqual(["Kept"]);
  });

  test("keeps colons that are words, and a fence inside code", () => {
    expect(words("Ratio 3:1 and a::b and ::: then words")).toEqual(["Ratio 3:1 and a::b and ::: then words"]);
    expect(doc("```\n:::\n```")).toEqual([{ kind: "code", lang: "", code: ":::", open: false }]);
  });

  test("is a document's alone: a reply that has the same line keeps it", () => {
    expect(parseBlocks("a\n:::").length).toBeGreaterThan(0);
    expect(parseBlocks(":::")).toEqual([{ kind: "p", spans: [{ text: ":::", bold: false, italic: false }], length: 3, leadIn: false, quote: false }]);
  });
});

describe("a document's links", () => {
  const spans = (src: string) => {
    const [p] = parseBlocks(src, { document: true });
    return p.kind === "p" ? p.spans : [];
  };

  test("a web address, a phone number and a mail address are links", () => {
    expect(
      spans("[a](https://example.com) [b](tel:+15551234567) [c](mailto:x@example.com)")
        .filter((s) => s.href)
        .map((s) => s.href),
    ).toEqual(["https://example.com", "tel:+15551234567", "mailto:x@example.com"]);
  });

  test("anything else is its words, not a link", () => {
    for (const href of ["javascript:alert", "data:text/html,hi", "file:///etc/passwd", "//example.com/x", "intent://x#Intent;end"]) {
      const out = spans(`[go](${href})`);
      expect(out.map((s) => s.text).join("")).toBe("go");
      expect(out.some((s) => s.href)).toBe(false);
    }
  });
});

describe("parseBlocksFrom", () => {
  const CORPUS = [
    "Here is the plan.\n\n## Steps\n\n1. First **bold** step with a [link](https://example.com/a)\n2. Second step\n   - nested item\n   - another\n\nSee https://sylo.im/docs and call 988 or 555-123-4567.\n\n> a quoted line\n> and more\n\nDone.",
    "Before\n\n```ts\nconst a = 1;\n\nfunction f() {\n  return `x`;\n}\n```\n\nAfter the fence, a *partial italic and `code",
    "| Name | Qty | Note |\n|------|:---:|-----:|\n| a | 1 | first |\n| b | 2 | second `x|y` |\n\nTrailing paragraph.\n\n---\n\n# Title\nbody right under it",
    "# a | b\n-|-\nrow | row\n\nx\n\n- one\n- two\n\n> q\ntext after quote\n> q again\n\n~~~\nopen fence with no close",
    "Line one\nline two of the same paragraph\n\n\n\nA paragraph after blanks\r\nwith CRLF\r\n\r\n- [ ] not a task here\n* star bullet\n• dot bullet\n1) paren number",
  ];
  const strip = (b: ReturnType<typeof parseBlocks>) => JSON.parse(JSON.stringify(b));

  test("equals parseBlocks at every prefix of the corpus", () => {
    for (const text of CORPUS) {
      let p: ParsedBlocks | null = null;
      for (let n = 1; n <= text.length; n++) {
        p = parseBlocksFrom(p, text.slice(0, n));
        expect(strip(p.blocks), `${n} chars of ${JSON.stringify(text.slice(0, 30))}`).toEqual(strip(parseBlocks(text.slice(0, n))));
      }
    }
  });
  test("equals parseBlocks for random chunking, and for text that is replaced rather than appended", () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (const text of CORPUS) {
      for (let round = 0; round < 20; round++) {
        let p: ParsedBlocks | null = null;
        for (let at = 0; at < text.length; ) {
          at = Math.min(text.length, at + 1 + Math.floor(rnd() * 40));
          const upto = rnd() < 0.05 ? Math.max(0, at - 30) : at; // now and then the text shrinks: a fresh parse
          p = parseBlocksFrom(p, text.slice(0, upto));
          expect(strip(p.blocks)).toEqual(strip(parseBlocks(text.slice(0, upto))));
        }
      }
    }
  });
  test("the second-to-last block can change when the last gains a line, and does", () => {
    const a = parseBlocksFrom(null, "# a | b\n-");
    const b = parseBlocksFrom(a, "# a | b\n-|");
    expect(a.blocks.map((x) => x.kind)).toEqual(["h", "li"]);
    expect(b.blocks.map((x) => x.kind)).toEqual(["table"]);
  });
  test("a delta keeps the objects of every block before the last two, and reads only the tail", () => {
    const text = CORPUS[0];
    const a = parseBlocksFrom(null, text);
    const b = parseBlocksFrom(a, `${text} And one more word`);
    expect(b.scanned).toBeLessThan(text.length / 2);
    const keep = a.blocks.length - 2;
    for (let i = 0; i < keep; i++) expect(b.blocks[i]).toBe(a.blocks[i]);
    expect(parseBlocksFrom(b, b.src).blocks).toEqual(b.blocks);
  });

  test("a 200-delta reply: characters read, and blocks whose view must render, before and after", () => {
    const para = (i: number) => `Paragraph ${i} explains one part of the change with **bold** words, a \`code\` span and a [link](https://example.com/${i}).`;
    const reply = Array.from({ length: 24 }, (_, i) => (i % 6 === 5 ? `- bullet ${i} one\n- bullet ${i} two\n- bullet ${i} three` : para(i))).join("\n\n");
    const deltas = 200;
    const step = Math.ceil(reply.length / deltas);
    let before = { read: 0, views: 0 };
    let after = { read: 0, views: 0 };
    let p: ParsedBlocks | null = null;
    let prevBlocks: unknown[] = [];
    let tBefore = 0;
    let tAfter = 0;
    for (let at = step; ; at += step) {
      const text = reply.slice(0, Math.min(at, reply.length));
      let t = performance.now();
      const full = parseBlocks(text);
      tBefore += performance.now() - t;
      before = { read: before.read + text.length, views: before.views + full.length }; // every block's view renders again
      t = performance.now();
      p = parseBlocksFrom(p, text);
      tAfter += performance.now() - t;
      after = { read: after.read + p.scanned, views: after.views + p.blocks.filter((b, i) => b !== prevBlocks[i]).length };
      prevBlocks = p.blocks;
      expect(JSON.parse(JSON.stringify(p.blocks))).toEqual(JSON.parse(JSON.stringify(full)));
      if (at >= reply.length) break;
    }
    console.log(
      `bench ${deltas} deltas, ${reply.length} chars: before ${JSON.stringify(before)} ${tBefore.toFixed(1)}ms; after ${JSON.stringify(after)} ${tAfter.toFixed(1)}ms`,
    );
    expect(after.read).toBeLessThan(before.read / 5);
    expect(after.views).toBeLessThan(before.views / 5);
  });
});

test("a text that ends in a bare https:// does not throw", () => {
  expect(
    parseInline("see https://")
      .map((s) => s.text)
      .join(""),
  ).toBe("see https://");
  expect(parseInline("see http://")[0].href).toBeUndefined();
});

describe("mayHoldTable", () => {
  test("is true for a pipe table, with or without its edge pipes, and while its header row streams alone", () => {
    expect(mayHoldTable("Here are owls:\n\n| Owl | Size |\n|---|---|\n| Barn | 35 cm |")).toBe(true);
    expect(mayHoldTable("Owl | Size\n---|---\nBarn | 35 cm")).toBe(true);
    expect(mayHoldTable("Here are owls:\n\n| Owl | Size")).toBe(true);
  });
  test("is false for words, lists, rules and code without a table", () => {
    expect(mayHoldTable("Owls fly almost silently.")).toBe(false);
    expect(mayHoldTable("- one\n- two\n\n---\n\nmore")).toBe(false);
    expect(mayHoldTable("a || b, and x | y in a sentence")).toBe(false);
  });
});

describe("a message read whole, again", () => {
  const whole = `${"A paragraph that is long enough to be worth keeping, with **bold** words and a [link](https://example.com/a). ".repeat(3)}\n\n- one\n- two`;

  test("is not parsed again: the blocks are the ones kept, and equal a fresh parse", () => {
    forgetWholeParses();
    const first = parseBlocksFrom(null, whole);
    const again = parseBlocksFrom(null, whole);
    expect(first.scanned).toBe(whole.length);
    expect(again.scanned).toBe(0);
    expect(again.blocks).toBe(first.blocks);
    expect(JSON.parse(JSON.stringify(again.blocks))).toEqual(JSON.parse(JSON.stringify(parseBlocks(whole))));
  });

  test("never answers for other words, and a short text is not kept", () => {
    forgetWholeParses();
    parseBlocksFrom(null, whole);
    const other = parseBlocksFrom(null, `${whole} And more.`);
    expect(other.scanned).toBe(`${whole} And more.`.length);
    parseBlocksFrom(null, "short words");
    expect(parseBlocksFrom(null, "short words").scanned).toBe("short words".length);
  });

  test("lets a reply that grows carry on from what was kept", () => {
    forgetWholeParses();
    const a = parseBlocksFrom(null, whole);
    const b = parseBlocksFrom(a, `${whole}\n\nAnd one more paragraph after it.`);
    expect(b.scanned).toBeLessThan(whole.length);
  });
});

describe("one link detection for every surface that shows words", () => {
  const URL_A = "https://vinassessment.com/vehicle/2024-Tesla-Model-Y-Long-Range-AWD/5YJYGDEEXRA239340";

  test("linkAt finds what parseInline makes a link, and only at the start of one", () => {
    expect(linkAt(`see ${URL_A}.`, 4)).toEqual({ len: URL_A.length, href: URL_A });
    expect(linkAt(`see ${URL_A}.`, 5)).toBeNull();
    expect(linkAt("call 555-123-4567 now", 5)).toEqual({ len: 12, href: "tel:5551234567" });
    expect(linkAt("visit example.com/a today", 6)).toEqual({ len: 13, href: "https://example.com/a" });
    expect(linkAt("a bare https:// has nothing after it", 7)).toBeNull();
  });

  test("linkSpans reads plain words: every address a link, no Markdown made of the rest", () => {
    expect(linkSpans(`a *b* ${URL_A} c`)).toEqual([
      { text: "a *b* ", bold: false },
      { text: URL_A, bold: false, href: URL_A },
      { text: " c", bold: false },
    ]);
    expect(linkSpans("snake_case and 2 * 3 * 4")).toEqual([{ text: "snake_case and 2 * 3 * 4", bold: false }]);
    expect(linkSpans("no links here")).toEqual([{ text: "no links here", bold: false }]);
    expect(linkSpans("")).toEqual([]);
  });

  test("a written link keeps its label, and a bare site its https address", () => {
    expect(linkSpans("[the listing](https://example.com/l?id=1) and example.org")).toEqual([
      { text: "the listing", bold: false, href: "https://example.com/l?id=1" },
      { text: " and ", bold: false },
      { text: "example.org", bold: false, href: "https://example.org" },
    ]);
  });

  test("an address that is its own words can be shortened, the address it opens never is", () => {
    const [link] = linkSpans(URL_A, TABLE_LINK_MAX);
    expect(link.href).toBe(URL_A);
    expect([...link.text].length).toBeLessThanOrEqual(TABLE_LINK_MAX);
    expect(link.text.startsWith("vinassessment.com/vehicle/")).toBe(true);
    expect(link.text.endsWith("…")).toBe(true);
    expect(linkSpans("[the listing](https://example.com/l)", TABLE_LINK_MAX)[0].text).toBe("the listing");
  });

  test("shortLink drops the scheme, www and a closing slash, and keeps a short address whole", () => {
    expect(shortLink("https://www.example.com/")).toBe("example.com");
    expect(shortLink("https://example.com/a/b")).toBe("example.com/a/b");
    expect(shortLink("https://example.com/a-very-long-path-that-goes-on-and-on", 20)).toBe("example.com/a-very-…");
  });

  test("a table's cell shows a long address short and opens it whole", () => {
    const [table] = parseBlocks(`| Trim | Listing |\n| --- | --- |\n| 2024 Long Range AWD | ${URL_A} |`);
    if (table.kind !== "table") throw new Error("not a table");
    const cell = table.rows[0][1];
    expect(cell).toHaveLength(1);
    expect(cell[0].href).toBe(URL_A);
    expect([...cell[0].text].length).toBeLessThanOrEqual(TABLE_LINK_MAX);
    expect(linksIn(`| a | b |\n| - | - |\n| x | ${URL_A} |`)[0].href).toBe(URL_A);
  });

  test("a table's label for a link is kept when it is not the address", () => {
    const [table] = parseBlocks("| a | b |\n| - | - |\n| x | [the listing](https://example.com/l) |");
    if (table.kind !== "table") throw new Error("not a table");
    expect(table.rows[0][1].map((s) => [s.text, s.href])).toEqual([["the listing", "https://example.com/l"]]);
  });
});

describe("the site shown after a link", () => {
  const hosts = (text: string) => [...linkHosts(parseInline(text))];

  test("a label that hides its site is followed by it, without a leading www.", () => {
    expect(hosts("see [the fares](https://www.JapanRailPass.net/en/purchase.html) now")).toEqual([[1, "japanrailpass.net"]]);
  });

  test("a label that already says the site, and an address shown as itself, add nothing", () => {
    expect(hosts("[Booking.com](https://www.booking.com/hotel/x)")).toEqual([]);
    expect(hosts("see https://example.org/a/b")).toEqual([]);
  });

  test("a label that holds the site inside another name, or beside a different one, still shows it", () => {
    expect(hosts("[paypal.com](https://al.com/login)")).toEqual([[0, "al.com"]]);
    expect(hosts("[https://paypal.com/?evil.com](https://evil.com/)")).toEqual([[0, "evil.com"]]);
    expect(hosts("[www.paypal.com.evil.com](https://evil.com/)")).toEqual([]);
    expect(hosts("[notpaypal.com](https://paypal.com/x)")).toEqual([[0, "paypal.com"]]);
    expect(hosts("[paypal.com and amazon.com](https://paypal.com/x)").map(([, host]) => host)).toEqual(["paypal.com"]);
    expect(hosts("[report.pdf](https://example.org/report.pdf)")).toEqual([[0, "example.org"]]);
  });

  test("a name cut by a mark that draws nothing is read as it looks, so the site is still shown", () => {
    for (const mark of ["\u200b", "\u00ad", "\u2060", "\u200d", "\ufeff", "\u202e", "\ufe0f"]) {
      expect(hosts(`[pa${mark}ypal.com](https://ypal.com/login)`).map(([, host]) => host)).toEqual(["ypal.com"]);
    }
  });

  test("a look-alike letter inside a name does not say the site, so the real address is shown", () => {
    expect(hosts("[p\u0430ypal.com](https://ypal.com/login)").map(([, host]) => host)).toEqual(["ypal.com"]);
    expect(hosts("[go\u03bfgle.com](https://gle.com/)").map(([, host]) => host)).toEqual(["gle.com"]);
    expect(hosts("[pa\u0301ypal.com](https://ypal.com/)").map(([, host]) => host)).toEqual(["ypal.com"]);
    expect(hosts("[l\u0131nkedin.com](https://nkedin.com/)").map(([, host]) => host)).toEqual(["nkedin.com"]);
    expect(hosts("[m\u00fcnchen.de](https://xn--mnchen-3ya.de/)").map(([, host]) => host)).toEqual(["xn--mnchen-3ya.de"]);
  });

  test("a label that says the site with invisible marks or fullwidth forms still adds nothing", () => {
    expect(hosts("[pay\u200bpal.com](https://paypal.com/x)")).toEqual([]);
    expect(hosts("[\uff50\uff41\uff59\uff50\uff41\uff4c\uff0ecom](https://paypal.com/x)")).toEqual([]);
  });

  test("a label that names the site or one of its subdomains adds nothing", () => {
    expect(hosts("[pay.paypal.com](https://www.paypal.com/x)")).toEqual([]);
    expect(hosts("[PayPal.com help](https://paypal.com/help)")).toEqual([]);
  });

  test("a screen reader says the site after the link and never the arrow", () => {
    expect(spokenText(parseInline("see [the fares](https://www.japanrailpass.net/en) now"))).toBe("see the fares, japanrailpass.net, now");
    expect(spokenText(parseInline("[Booking.com](https://booking.com/x) is fine"))).toBe("Booking.com is fine");
  });

  test("a link made of several styled spans shows its site once, after the last", () => {
    expect(hosts("[the **big** fares](https://example.org/f) and [two](https://example.com/t)")).toEqual([
      [2, "example.org"],
      [4, "example.com"],
    ]);
  });

  test("a phone number or mail address has no site to show", () => {
    expect(hostOf("tel:+14155550123")).toBeUndefined();
    expect(hostOf("mailto:a@b.co")).toBeUndefined();
    expect(hosts("[call us](tel:+14155550123)")).toEqual([]);
  });
});

describe("a document card's excerpt", () => {
  const doc = (src: string) => parseBlocks(src, { document: true });

  test("a checklist written with real line breaks draws its headings and its items, as the card's preview does", () => {
    const blocks = doc("# Week plan\n\n## 1. Monday\n\n- [ ] Gym\n- [ ] Groceries");
    expect(blocks.map((b) => (b.kind === "h" ? `h${b.level}` : b.kind))).toEqual(["h1", "h2", "li", "li"]);
  });

  test("the same text with its lines written as escapes is one heading that shows \\n and ## as written: why doc write makes them line breaks", () => {
    const blocks = doc("# Week plan\\n\\n## 1. Monday\\n\\n- [ ] Gym");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("h");
    expect(JSON.stringify(blocks[0])).toContain("\\\\n\\\\n## 1. Monday");
  });
});
