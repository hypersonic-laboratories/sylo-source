// Reading all of a page (rule 199): one part of it whole, a cut page continued, its outline, and its links' addresses. Every word written is masked as an observation's is.
import { readObservation } from "@sylo/protocol/box/observation";
import { MAX_LINK_ADDRESS, MAX_RESULT_TEXT, type RoleWord } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { cutWhole, inPieces, MAX_WHOLE_TEXT, type Page, type PageNode, RefBook, writeObservation, writtenLink, writtenNode } from "./observation.ts";

let keys = 0;

function node(role: RoleWord | undefined, name = "", more: Partial<Omit<PageNode, "role" | "name">> = {}): PageNode {
  keys += 1;
  return { key: `w${keys}`, role, name, states: [], ignored: false, children: [], ...more };
}

function page(children: readonly PageNode[], url = "https://www.example.com/"): Page {
  return { title: "Example", url, tabs: [{ tab: "t1", current: true, title: "Example", url }], root: node(undefined, "Example", { children }) };
}

const body = (text: string): string[] => text.split("\n").slice(5);
const words = (count: number, word = "word"): string => Array.from({ length: count }, (_, at) => `${word}${at}`).join(" ");

describe("one part of a page, whole", () => {
  it("writes a long text in lines of at most 200 code points, none cut short with an ellipsis, and every word once", () => {
    const long = words(400);
    const article = node("dialog", "Terms", { children: [node("text", long), node("button", "Agree")] });
    const tree = page([node("heading", "Top", { level: 1 }), article]);
    const refs = new RefBook();
    const plain = body(writeObservation(tree, refs));
    expect(plain[2]).toMatch(/…"$/u);
    const whole = body(writeObservation(tree, refs, { part: article.key }));
    expect(whole[0]).toBe('  dialog "Terms"');
    const texts = whole.filter((line) => line.startsWith("    text "));
    expect(texts.length).toBeGreaterThan(10);
    const said = texts.map((line) => JSON.parse(line.slice("    text ".length)) as string);
    expect(said.every((each) => [...each].length <= 200 && !each.endsWith("…"))).toBe(true);
    expect(said.join(" ")).toBe(long);
    expect(whole.at(-1)).toMatch(/^ {4}e\d+ button "Agree"$/u);
    expect(readObservation(writeObservation(tree, refs, { part: article.key })).ok).toBe(true);
  });

  it("writes only that part: nothing of the page outside its subtree", () => {
    const part = node("form", "Sign up", { children: [node("textbox", "Email")] });
    const tree = page([node("text", "Outside"), part, node("button", "Elsewhere")]);
    const lines = body(writeObservation(tree, new RefBook(), { part: part.key }));
    expect(lines).toEqual(['  form "Sign up"', '    e1 textbox "Email"']);
  });

  it("reads a heading's part as the lines under it, up to the next heading of its level", () => {
    const heading = node("heading", "Pricing", { level: 2 });
    const tree = page([
      node("heading", "Intro", { level: 2 }),
      node("text", "Hello"),
      heading,
      node("text", words(120, "price")),
      node("heading", "Monthly", { level: 3 }),
      node("text", "Ten"),
      node("heading", "Contact", { level: 2 }),
      node("text", "Later"),
    ]);
    const lines = body(writeObservation(tree, new RefBook(), { part: heading.key }));
    expect(lines[0]).toBe('  heading 2 "Pricing"');
    expect(lines.join("\n")).toContain('heading 3 "Monthly"');
    expect(lines.join("\n")).toContain('text "Ten"');
    expect(lines.join("\n")).not.toContain("Contact");
    expect(lines.join("\n")).not.toContain("Hello");
  });

  it("keeps an actionable node's name as every call compares it, and writes what the cut left as text under it", () => {
    const long = words(80, "card");
    const link = node("link", long, { children: [node("text", long)] });
    const section = node("region", "", { landmark: "main", children: [link] });
    const refs = new RefBook();
    const lines = body(writeObservation(page([section]), refs, { part: section.key }));
    expect(lines[0]).toBe('  region "main"');
    expect(lines[1]).toBe(`    e1 link ${JSON.stringify(writtenNode(link).name)}`);
    const under = lines.slice(2).map((line) => JSON.parse(line.trim().slice("text ".length)) as string);
    expect(under.join(" ")).toBe(long);
  });

  it("writes a field's whole value under it when its line cut it", () => {
    const value = words(90, "draft");
    const field = node("textbox", "Message", { value });
    const lines = body(writeObservation(page([field]), new RefBook(), { part: field.key }));
    expect(lines[0]).toMatch(/^ {2}e1 textbox "Message" = ".*…"$/u);
    expect(
      lines
        .slice(1)
        .map((line) => JSON.parse(line.trim().slice("text ".length)) as string)
        .join(" "),
    ).toBe(value);
  });

  it("masks every line as an observation does: a card number and a password field's text never show, split or not", () => {
    const secret = node("password", "Password", { value: "hunter2hunter2", states: ["filled"] });
    const text = node("text", `${words(60)} card 4242 4242 4242 4242 ${words(60)}`);
    const part = node("form", "Pay", { children: [text, secret] });
    const written = writeObservation(page([part]), new RefBook(), { part: part.key });
    expect(written).not.toContain("4242 4242 4242 4242");
    expect(written).not.toContain("hunter2");
    expect(written).toContain("[card number]");
  });

  it("splits a text with no spaces at 200 code points, never inside a character", () => {
    const long = "界".repeat(450);
    const part = node("dialog", "Note", { children: [node("text", long)] });
    const lines = body(writeObservation(page([part]), new RefBook(), { part: part.key })).slice(1);
    expect(lines.map((line) => [...(JSON.parse(line.trim().slice("text ".length)) as string)].length)).toEqual([200, 200, 50]);
  });

  it("says nothing on the page holds a part that is gone", () => {
    expect(body(writeObservation(page([node("text", "x")]), new RefBook(), { part: "gone" }))).toEqual(["  (nothing on the page holds that)"]);
  });
});

describe("a very long text", () => {
  it("is cut into pieces in time that grows with its length, not with its square", () => {
    const piecesOf = (count: number): number => {
      const started = performance.now();
      inPieces(words(count));
      return performance.now() - started;
    };
    piecesOf(2000);
    const small = Math.max(1, piecesOf(20_000));
    const large = piecesOf(200_000);
    // Ten times the text in well under a hundred times the time; the old cut took about a hundred.
    expect(large).toBeLessThan(small * 40 + 200);
    expect(inPieces(words(300_000)).join(" ")).toBe(words(300_000));
  });

  it("is read up to a bound and no further, and its last piece ends as a cut text does", () => {
    expect(MAX_WHOLE_TEXT).toBe(100_000);
    const long = "word ".repeat(60_000).trim();
    const part = node("dialog", "Log", { children: [node("text", long)] });
    const started = performance.now();
    const end = body(writeObservation(page([part]), new RefBook(), { part: part.key, from: 480 }));
    expect(performance.now() - started).toBeLessThan(3000);
    // 100,000 characters of five-letter words are about 500 lines of 200: the look from line 480 holds the last of them, and no more follow.
    expect(end.length).toBeGreaterThan(5);
    expect(end.length).toBeLessThan(60);
    expect(end.at(-1)?.endsWith('…"')).toBe(true);
    expect(end.every((line) => /^ +text "/u.test(line))).toBe(true);
    // A text of the bound or less ends with its own last word, and no mark.
    const short = "word ".repeat(1000).trim();
    const whole = node("dialog", "Log", { children: [node("text", short)] });
    expect(
      body(writeObservation(page([whole]), new RefBook(), { part: whole.key }))
        .at(-1)
        ?.endsWith('word"'),
    ).toBe(true);
  });
});

describe("a text cut at the bound", () => {
  const Cap = 2000;
  // Each is something the mask knows only whole: a part of it left before the cut would show.
  const card = ["4242", "4242", "4242", "4242"].join(" ");
  const code = ["48", "29", "13"].join("");
  const token = Array.from({ length: 60 }, (_, at) => ((at * 7 + 3) % 16).toString(16)).join("");
  const secrets: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ["a card number", `card ${card}`, ["4242"]],
    ["a one-time code", `your sign-in code is ${code}`, [code.slice(0, 3), code.slice(3)]],
    ["a token", `token ${token}`, [token.slice(0, 10), token.slice(25, 35), token.slice(50)]],
  ];
  const filler = (length: number): string => "lorem ipsum dolor sit amet ".repeat(Math.ceil(length / 27)).slice(0, length);

  for (const [what, secret, parts] of secrets) {
    it(`shows no part of ${what} wherever it lies across the bound`, () => {
      for (let start = Cap - secret.length - 40; start <= Cap + 40; start++) {
        const text = `${filler(start)} ${secret} ${filler(1500)}`;
        const written = cutWhole(text, { signIn: true }, Cap);
        for (const part of parts) {
          expect(written.includes(part), `${what} at ${start}: ${written.slice(-90)}`).toBe(false);
        }
        expect(written.endsWith("…")).toBe(true);
        expect(written).not.toMatch(/\[(?:secret|card(?: number)?|code)?…$/u);
        expect(written.length).toBeLessThanOrEqual(Cap + 1);
      }
    });
  }

  it("shows no part of a run with no space in it that is longer than the margin read past the bound: the run the cut falls in is dropped whole", () => {
    const long = Array.from({ length: 3000 }, (_, at) => ((at * 11 + 5) % 36).toString(36)).join("");
    for (const start of [Cap - 2500, Cap - 700, Cap - 100, Cap - 1]) {
      const text = `${filler(Math.max(0, start))} ${long} ${filler(500)}`;
      const written = cutWhole(text, {}, Cap);
      expect(written.includes(long.slice(0, 12)), String(start)).toBe(false);
    }
  });

  it("keeps a text that ends at a space whole up to the bound, and a text within the bound as it is", () => {
    const plain = filler(5000);
    const written = cutWhole(plain, {}, Cap);
    expect(written.length).toBeGreaterThan(Cap - 40);
    expect(plain.startsWith(written.slice(0, -1).trimEnd())).toBe(true);
    expect(cutWhole("short text", {}, Cap)).toBe("short text");
  });

  it("holds at the real bound too", () => {
    const text = `${filler(MAX_WHOLE_TEXT - 9)} card ${card} ${filler(3000)}`;
    const written = cutWhole(text, { signIn: true });
    expect(written.includes("4242")).toBe(false);
    expect(written.endsWith("…")).toBe(true);
  });
});

describe("a cut page, continued", () => {
  const filler = "the quick brown fox jumps over the lazy dog again and again";
  const rows = Array.from({ length: 900 }, (_, at) => node("text", `Row ${at + 1} ${filler}`));

  it("from passes the first lines, and the pages together hold every line once", () => {
    const tree = page(rows);
    const first = readObservation(writeObservation(tree, new RefBook()));
    expect(first.ok && first.observation.more).toBeGreaterThan(0);
    const shown = first.ok ? first.observation.nodes.length : 0;
    const second = readObservation(writeObservation(tree, new RefBook(), { from: shown }));
    expect(second.ok && second.observation.nodes[0]?.name).toBe(`Row ${shown + 1} ${filler}`);
    const all = shown + (second.ok ? second.observation.nodes.length + second.observation.more : 0);
    expect(all).toBe(900);
  });

  it("starts a page at depth 0 whatever depth its first line had, and stays an observation within the cap", () => {
    const deep = node("dialog", "A", { children: [node("dialog", "B", { children: [node("text", "one"), node("text", "two")] })] });
    const written = writeObservation(page([deep]), new RefBook(), { from: 2 });
    expect(body(written)).toEqual(['  text "one"', '  text "two"']);
    expect(readObservation(written).ok).toBe(true);
    expect([...writeObservation(page(rows), new RefBook(), { from: 10 })].length).toBeLessThanOrEqual(MAX_RESULT_TEXT);
  });

  it("past the page's last line there is nothing", () => {
    expect(body(writeObservation(page([node("text", "x")]), new RefBook(), { from: 5 }))).toEqual(["  (nothing on the page holds that)"]);
  });
});

describe("a page's outline", () => {
  const tree = (): Page =>
    page([
      node("region", "", {
        landmark: "navigation",
        children: [node("link", "Home"), node("link", "Docs")],
      }),
      node("region", "", {
        landmark: "main",
        children: [
          node("heading", "Pricing", { level: 1 }),
          node("text", "Plans"),
          node("form", "Sign up", { children: [node("textbox", "Email"), node("button", "Join")] }),
          node("heading", "FAQ", { level: 2 }),
        ],
      }),
      node("dialog", "Cookies", { children: [node("button", "Accept")] }),
    ]);

  it("lists headings, landmarks, dialogs and forms alone, each with a ref", () => {
    expect(body(writeObservation(tree(), new RefBook(), { outline: true }))).toEqual([
      '  e1 region "navigation"',
      '  e2 region "main"',
      '    e3 heading 1 "Pricing"',
      '    e4 form "Sign up"',
      '    e5 heading 2 "FAQ"',
      '  e6 dialog "Cookies"',
    ]);
  });

  it("is an observation a reader takes, and its refs are the nodes' own in later looks", () => {
    const refs = new RefBook();
    const whole = tree();
    const outline = readObservation(writeObservation(whole, refs, { outline: true }));
    expect(outline.ok && outline.observation.nodes.map((each) => each.ref)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6"]);
    const main = whole.root?.children[1];
    expect(refs.keyOf("e2")).toBe(main?.key);
  });

  it("no other observation lists a landmark or a form, or gives a heading a ref", () => {
    const lines = body(writeObservation(tree(), new RefBook()));
    expect(lines.some((line) => /\b(?:region|form)\b/u.test(line.split('"')[0] ?? ""))).toBe(false);
    expect(lines).toContain('  heading 1 "Pricing"');
  });

  it("names a landmark with words of its own by them", () => {
    const named = page([node("region", "Primary", { landmark: "navigation" })]);
    expect(body(writeObservation(named, new RefBook(), { outline: true }))).toEqual(['  e1 region "Primary"']);
  });
});

describe("links' addresses", () => {
  const link = (href: string): PageNode => node("link", "Docs", { href });
  const written = (href: string, url?: string): string => body(writeObservation(page([link(href)], url), new RefBook(), { links: true }))[0] ?? "";

  it("are written only when asked for", () => {
    expect(body(writeObservation(page([link("https://www.example.com/docs")]), new RefBook()))).toEqual(['  e1 link "Docs"']);
    expect(written("https://www.example.com/docs")).toBe('  e1 link "Docs" -> https://www.example.com/docs');
  });

  it("are masked as any address is: a query's secret value is hidden", () => {
    // Made here, not written out: a run of 32 hexadecimal digits that reads as a token.
    const token = Array.from({ length: 32 }, (_, at) => ((at * 7 + 3) % 16).toString(16)).join("");
    const line = written(`https://www.example.com/reset?token=${token}`);
    expect(line).not.toContain(token);
    expect(line.startsWith('  e1 link "Docs" -> https://www.example.com/reset')).toBe(true);
  });

  it("are http and https alone, with no name and password in them", () => {
    for (const href of [
      "javascript:alert(1)",
      "mailto:ana@example.com",
      "data:text/html,x",
      "file:///etc/passwd",
      "https://ana:pw@www.example.com/",
      "nonsense",
    ]) {
      expect(written(href), href).toBe('  e1 link "Docs"');
    }
    expect(written("http://www.example.com/a")).toBe('  e1 link "Docs" -> http://www.example.com/a');
  });

  it("are left out when longer than the cap, never cut", () => {
    expect(written(`https://www.example.com/${"a".repeat(MAX_LINK_ADDRESS)}`)).toBe('  e1 link "Docs"');
    expect(written(`https://www.example.com/${"docs/page/".repeat(MAX_LINK_ADDRESS / 10)}`)).toBe('  e1 link "Docs"');
  });

  it("are left out for a page only the person acts on", () => {
    expect(written("https://accounts.google.com/o/oauth2/v2/auth?client_id=abc")).toBe('  e1 link "Docs"');
  });

  it("never shows a card number or a code that the address holds encoded, and never writes the decoded form", () => {
    const card = ["4242", "4242", "4242", "4242"];
    for (const query of [`card=${card.join("%20")}`, `card=${card.join("+")}`, `card=${card.join("%2520")}`, `n=${card.join("%2D")}`]) {
      const line = written(`https://www.example.com/pay?${query}&step=2`);
      expect(line, query).toBe('  e1 link "Docs" -> https://www.example.com/pay');
    }
    // What a mask reads as it stands is masked in place, as before, and a plain address is whole.
    expect(written(`https://www.example.com/pay?card=${card.join("")}`)).toContain("[card");
    const plain = `https://www.example.com/${["a", "b?q=two+words"].join("%20")}`;
    expect(written(plain)).toBe(`  e1 link "Docs" -> ${plain}`);
    // A path that holds one encoded leaves no address at all.
    expect(writtenLink(`https://www.example.com/pay/${card.join("%20")}/done`)).toBeUndefined();
    // An encoding that is not one is read as it stands, and the address is whole.
    const broken = `https://www.example.com/pay?x=${["%E0", "%A4", "%A"].join("")}`;
    expect(writtenLink(broken)).toBe(broken);
  });

  // A booking's uuid, put together so the secret scan doesn't take the line for a key.
  const uuid = [8, 4, 4, 4, 12].map((length) => "0f3a9c7e".repeat(2).slice(0, length)).join("-");
  const booking = `https://www.filmstaden.se/bokning/kop/${uuid}/`;

  const own = (href: string, url: string, more: readonly PageNode[] = []): string =>
    body(writeObservation(page([link(href), ...more], url), new RefBook(), { links: true, linksOnOwnSite: true }))[0] ?? "";
  const masked = '  e1 link "Docs" -> https://www.filmstaden.se/bokning/kop/[secret]/';

  it("show a uuid in an address of the page's own site, when the box says the tab holds no secret field and the page shows no sign-in step", () => {
    expect(own(booking, "https://www.filmstaden.se/stockholm/sergel")).toBe(`  e1 link "Docs" -> ${booking}`);
    expect(writtenLink(booking, "filmstaden.se")).toBe(booking);
  });

  it("mask a uuid in another site's address, on any step of a sign-in, on an identity page, unasked by the box, and where the page isn't known", () => {
    expect(own(booking, "https://www.example.com/")).toBe(masked);
    expect(own(booking, "http://www.filmstaden.se/")).toBe(masked);
    expect(own(booking, "https://www.filmstaden.se/login", [node("password", "Password")])).toBe(masked);
    expect(own(booking, "https://www.filmstaden.se/login", [node("textbox", "Email", { states: ["fills-username"] })])).toBe(masked);
    expect(own(booking, "https://www.filmstaden.se/verify", [node("textbox", "Code", { states: ["fills-code"] })])).toBe(masked);
    expect(own(booking, "https://accounts.google.com/signin/v2/identifier")).toBe(masked);
    expect(written(booking, "https://www.filmstaden.se/stockholm/sergel")).toBe(masked);
    expect(writtenLink(booking)).toBe("https://www.filmstaden.se/bokning/kop/[secret]/");
  });

  it("let no other text of the page show a uuid of its site: names, values and the page's own address stay masked", () => {
    const url = `https://www.filmstaden.se/bokning/kop/${uuid}/`;
    const lines = writeObservation(page([node("textbox", "Feed", { value: booking }), link(booking)], url), new RefBook(), {
      links: true,
      linksOnOwnSite: true,
    });
    expect(lines).toContain(`-> ${booking}`);
    expect(lines.split(`${uuid}`).length - 1).toBe(1);
  });

  it("holds no space, and a reader takes the line", () => {
    const text = writeObservation(page([link("https://www.example.com/a b?q=x y")]), new RefBook(), { links: true });
    const read = readObservation(text);
    expect(read.ok && read.observation.nodes[0]?.href).toBe(`https://www.example.com/${["a", "b?q=x", "y"].join("%20")}`);
  });
});
