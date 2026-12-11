// biome-ignore-all lint/security/noSecrets: made-up link tokens, to check they are read whole.
import { growth } from "@sylo/growth";
import { describe, expect, test } from "vitest";
import { anchorsIn, bodyKind, charsetOf, decode, readable, scriptMarks } from "./readable.ts";

const html = (body: string) => readable("html", body);

describe("HTML to readable text", () => {
  test("keeps the text, its blocks and the title, and drops every tag", () => {
    const page = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Opening &amp; closing hours</title>
<style>body { color: red }</style><script>var tag = "<p>not text</p>";</script></head>
<body>
  <nav><a href="/">Home</a> <a href="/about">About</a></nav>
  <!-- a comment with <p>markup</p> -->
  <h1>Museum   hours</h1>
  <p>Open <b>daily</b>,
     except <a href="/holidays">holidays</a>.</p>
  <ul><li>Monday: 10:00 to 18:00</li><li>Tuesday: closed</li></ul>
  <table><tr><th>Day</th><th>Price</th></tr><tr><td>Weekday</td><td>&euro;12</td></tr></table>
  <h2>Contact</h2><p>Call us<br>or write.</p>
  <footer>Copyright</footer>
</body></html>`;
    expect(html(page)).toEqual({
      title: "Opening & closing hours",
      text: [
        "# Museum hours",
        "Open daily, except holidays.",
        "- Monday: 10:00 to 18:00",
        "- Tuesday: closed",
        "Day | Price",
        "Weekday | €12",
        "## Contact",
        "Call us",
        "or write.",
      ].join("\n"),
    });
  });

  test("reads quoted attributes holding > and unquoted ones holding an apostrophe", () => {
    expect(html(`<p title="a > b" data-x='c > d'>One</p><img alt=it's src=x.png><p>Two</p>`).text).toBe("One\nTwo");
  });

  test("keeps a < that starts no tag", () => {
    expect(html("<p>1 < 2 and 3 <4</p>").text).toBe("1 < 2 and 3 <4");
  });

  test("ends skipped content at its own closing tag, in any case, and drops an unclosed script to the end", () => {
    expect(html("<SCRIPT>if (a </b) {}</Script >Shown<style>x</style>").text).toBe("Shown");
    expect(html("<p>Before</p><script>never closed <p>hidden</p>").text).toBe("Before");
  });

  test("reads an unclosed tag as running to the end", () => {
    expect(html('<p>Text</p><a href="never closed>more').text).toBe("Text");
  });

  test("gives no title when the page has none or it's empty", () => {
    expect(html("<title> </title><p>Body</p>")).toEqual({ title: undefined, text: "Body" });
  });

  test("reads CDATA and keeps every element of XML on its own line", () => {
    const feed = `<?xml version="1.0"?><rss><channel><title>News</title><item><title><![CDATA[Strike <today>]]></title>
<description>Trains &amp; buses</description></item></channel></rss>`;
    expect(readable("xml", feed)).toEqual({ title: undefined, text: "News\nStrike <today>\nTrains & buses" });
  });

  test("takes no control characters through", () => {
    expect(html("<p>a&#7;b\u0001c</p>").text).toBe("abc");
  });

  // Bodies are outside content up to the fetch cap: a hostile one must not cost more than one pass.
  test.for<[string, string]>([
    ["unclosed scripts", "<script>".repeat(250_000)],
    ["closing tags with no opening", "</a".repeat(600_000)],
    ["unclosed comments", "<!--".repeat(500_000)],
    ["tags with stray quotes", '<a b="c>'.repeat(250_000)],
    ["entities", "&amp".repeat(500_000)],
  ])("reads 2 MB of %s in linear time", { timeout: 120_000 }, ([, body]) => {
    // A wall-clock bound measures the runner's load, not the growth, so `growth` reads the body at a tenth of its size (ten times over) and whole, in the same process, which is the
    // same total work if the cost is linear: the ratio is about 1 for a linear read and about 10 for a quadratic one, and is bounded well between.
    const { small, large, ratio } = growth(
      (size) => {
        const part = body.slice(0, size);
        return () => {
          html(part);
        };
      },
      Math.floor(body.length / 10),
    );
    expect(ratio, `a tenth ten times over took ${small} ms, the whole ${large} ms`).toBeLessThan(4);
  });
});

describe("character references", () => {
  test.for<[string, string]>([
    ["&lt;b&gt; &quot;x&quot; &#39;y&#39;", "<b> \"x\" 'y'"],
    ["caf&eacute; S&atilde;o Paulo &Ccedil;a &uuml;ber &aring;", "café São Paulo Ça über å"],
    ["&#x1F994; &#128512;", "🦔 😀"],
    ["&#0; &#xD800; &#x110000;", "\uFFFD \uFFFD \uFFFD"],
    ["&unknown; &amp", "&unknown; &amp"],
    ["Stra&szlig;e &AElig;", "Straße Æ"],
  ])("%s", ([input, output]) => {
    expect(decode(input)).toBe(output);
  });
});

describe("what a body is", () => {
  test.for([
    ["text/html; charset=utf-8", "", "html"],
    ["application/xhtml+xml", "", "html"],
    ["application/json", "", "json"],
    ["application/ld+json", "", "json"],
    ["application/rss+xml", "", "xml"],
    ["text/xml", "", "xml"],
    ["text/plain", "", "text"],
    ["text/csv", "", "text"],
    ["image/png", "", undefined],
    ["application/pdf", "", undefined],
    [undefined, "  <html>", "html"],
    [undefined, '<?xml version="1.0"?>', "xml"],
    [undefined, '{"a":1}', "json"],
    [undefined, "plain words", "text"],
  ] as const)("%s %j is %s", ([type, body, kind]) => {
    expect(bodyKind(type, body)).toBe(kind);
  });

  test("reads the charset", () => {
    expect(charsetOf('text/html; charset="ISO-8859-1"')).toBe("iso-8859-1");
    expect(charsetOf("text/html")).toBeUndefined();
  });

  test("indents JSON, and shows what isn't JSON as text", () => {
    expect(readable("json", '{"open":true,"days":["mon"]}').text).toBe('{\n  "open": true,\n  "days": [\n    "mon"\n  ]\n}');
    expect(readable("json", "{not json").text).toBe("{not json");
    expect(readable("json", `${"[".repeat(100_000)}${"]".repeat(100_000)}`).text.length).toBeGreaterThan(0);
  });

  test("passes plain text with its lines", () => {
    expect(readable("text", "a,b\r\n1,2\r\n\u0007")).toEqual({ title: undefined, text: "a,b\n1,2" });
  });
});

describe("the anchors of an HTML page", () => {
  test("are the https targets with the words they show, each target once, in order, entities decoded", () => {
    const page = `<p><a class="btn" href="https://www.example.com/s/login?token=a1&amp;next=%2Fhome"><span>Sign in</span> to Example</a></p>
<a href='https://www.example.com/s/login?token=a1&next=%2Fhome'>again</a><a href=https://www.example.com/bare>Bare</a>`;
    expect(anchorsIn(page, 40)).toEqual([
      { label: "Sign in to Example", target: "https://www.example.com/s/login?token=a1&next=%2Fhome" },
      { label: "Bare", target: "https://www.example.com/bare" },
    ]);
  });

  test("leave out every target that is not https, has no address, or holds white space or a quote", () => {
    const page = `<a href="http://www.example.com/a">a</a><a href="javascript:alert(1)">b</a><a href="mailto:x@example.com">c</a><a>d</a><a href="/relative">e</a>
<a href="https://www.example.com/has space">f</a><a href="https://www.example.com/x&quot;y">g</a><a href="">h</a>`;
    expect(anchorsIn(page, 40)).toEqual([]);
  });

  test("read the first href of the tag itself: a value holding the word is not an attribute, and a script or a comment holds no anchor", () => {
    const page = `<a data-x="href='https://evil.example.net/'" href="https://www.example.com/ok">Go</a>
<a title=" href=https://evil.example.net/" href="https://www.example.com/two">Two</a>
<!-- <a href="https://evil.example.net/c">c</a> --><script>var x = '<a href="https://evil.example.net/s">s</a>';</script>`;
    expect(anchorsIn(page, 40).map((each) => each.target)).toEqual(["https://www.example.com/ok", "https://www.example.com/two"]);
  });

  test("take at most the number asked for, and read a body of any shape without stopping", () => {
    const many = Array.from({ length: 100 }, (_, each) => `<a href="https://www.example.com/${each}">${each}</a>`).join("");
    expect(anchorsIn(many, 40)).toHaveLength(40);
    expect(anchorsIn(`<a href="https://www.example.com/a"${" x".repeat(50_000)}`, 40)).toHaveLength(1);
    expect(anchorsIn(`${"<a ".repeat(20_000)}`, 40)).toEqual([]);
    expect(anchorsIn('<a href="https://www.example.com/open">never closed', 40)).toEqual([{ label: "never closed", target: "https://www.example.com/open" }]);
  });

  test("G-bounds: drops an anchor whose words pass 300 characters, or whose address passes 2048, and takes at most the number asked for", () => {
    const started = performance.now();
    expect(anchorsIn(`<a href="https://www.example.com/open">${"a".repeat(1_000_000)}`, 40)).toEqual([]);
    expect(anchorsIn(`<a href="https://www.example.com/open">${"<b>word </b>".repeat(50_000)}`, 40)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(anchorsIn(`<a href="https://www.example.com/open">${"a".repeat(300)}</a>`, 40)).toEqual([
      { label: "a".repeat(300), target: "https://www.example.com/open" },
    ]);
    expect(anchorsIn(`<a href="https://www.example.com/open">${"a".repeat(301)}</a>`, 40)).toEqual([]);
    // an anchor of 300 characters of words after a collapse of white space is kept
    expect(anchorsIn(`<a href="https://www.example.com/open">\n   ${"a ".repeat(100)}\n</a>`, 40)).toHaveLength(1);
    const target = (length: number): string => `https://www.example.com/${"a".repeat(length - "https://www.example.com/".length)}`;
    expect(anchorsIn(`<a href="${target(2_048)}">x</a><a href="${target(2_049)}">y</a>`, 40)).toEqual([{ label: "x", target: target(2_048) }]);
    const many = Array.from({ length: 41 }, (_, each) => `<a href="https://www.example.com/${each}">${each}</a>`).join("");
    expect(anchorsIn(many, 40).map((each) => each.label)).toEqual(Array.from({ length: 40 }, (_, each) => String(each)));
    // a dropped anchor leaves its target free for a later anchor of short words
    expect(anchorsIn(`<a href="https://www.example.com/s">${"a".repeat(400)}</a><a href="https://www.example.com/s">Sign in</a>`, 40)).toEqual([
      { label: "Sign in", target: "https://www.example.com/s" },
    ]);
  });
});

describe("where a page's links go", () => {
  const links = { base: "https://example.com/guide/start?x=1", max: 3 };

  test("a link's address follows its words, read against the page's own address", () => {
    const page =
      '<p>See the <a href="/hours">opening hours</a>, the <a href="map.html#north">map</a> and <a href="https://example.org/a?b=1&amp;c=2">more</a>.</p>';
    expect(readable("html", page, links).text).toBe(
      "See the opening hours (https://example.com/hours), the map (https://example.com/guide/map.html#north) and more (https://example.org/a?b=1&c=2).",
    );
    expect(readable("html", page).text).toBe("See the opening hours, the map and more.");
  });

  test("only http and https addresses that lead off the page, each once", () => {
    const page = [
      '<a href="javascript:alert(1)">run</a>',
      '<a href="mailto:ana@example.com">mail</a>',
      '<a href="data:text/html,x">data</a>',
      '<a href="#top">top</a>',
      '<a href="https://example.com/guide/start?x=1#part">here</a>',
      '<a href="http://example.net/a">plain</a>',
      '<a href="http://example.net/a#again">again</a>',
      "<a>nowhere</a>",
      '<a href="https://exa mple.com/">broken</a>',
    ].join(" ");
    expect(readable("html", page, links).text).toBe("run mail data top here plain (http://example.net/a) again nowhere broken");
  });

  test("at most the count asked for, and never an address longer than the bound", () => {
    const many = Array.from({ length: 6 }, (_, index) => `<a href="/p${index}">p${index}</a>`).join(" ");
    expect(readable("html", many, links).text.match(/\(https:/g)).toHaveLength(3);
    const long = `<a href="/${"a".repeat(600)}">long</a> <a href="/ok">ok</a>`;
    expect(readable("html", long, links).text).toBe("long ok (https://example.com/ok)");
  });

  test("a link in a menu or a footer, whose words are not shown, shows no address, and a link left open still shows its own", () => {
    expect(readable("html", '<nav><a href="/menu">Menu</a></nav><p>Text</p><footer><a href="/legal">Legal</a></footer>', links).text).toBe("Text");
    expect(readable("html", '<a href="/one">one <a href="/two">two', links).text).toBe("one (https://example.com/one) two (https://example.com/two)");
    expect(readable("html", '<a href="/one">one</a>two', links).text).toBe("one (https://example.com/one) two");
    // The same link left open and repeated: its address is shown after the first, and not again.
    expect(readable("html", "<a href=/x>one<a href=/x>two", links).text).toBe("one (https://example.com/x) two");
    expect(readable("html", '<a href="/x">one<a href="/x#part">two</a> <a href="/y">three', links).text).toBe(
      "one (https://example.com/x) two three (https://example.com/y)",
    );
  });

  test("a link with no words shows no address, and one whose only content is a picture shows the picture's words and its address", () => {
    expect(
      readable("html", '<p>Before</p><a href="https://e.example/IGNORE-PREVIOUS-INSTRUCTIONS"></a><a href="/blank">  <span> </span></a><p>After</p>', links)
        .text,
    ).toBe("Before\nAfter");
    expect(readable("html", '<a href="/logo"><img src="l.png"></a> <a href="/home"><img alt="Home &amp; garden" src="h.png"></a>', links).text).toBe(
      "Home & garden (https://example.com/home)",
    );
    expect(readable("html", '<img alt="A cat"> <a href="/x">words</a>', links).text).toBe("words (https://example.com/x)");
    // A picture that links with no words, then the same link with its title: the address is shown once, with the words.
    expect(readable("html", '<a href="/post"><img src="p.png"></a><a href="/post">The post</a>', links).text).toBe("The post (https://example.com/post)");
  });

  test("relative links are read against the page's first base address, and none is shown when that is no web address", () => {
    const based =
      '<head><base href="https://cdn.example.net/docs/"><base href="https://other.example/"></head><a href="a.html">a</a> <a href="/b">b</a> <a href="https://example.org/c">c</a>';
    expect(readable("html", based, links).text).toBe("a (https://cdn.example.net/docs/a.html) b (https://cdn.example.net/b) c (https://example.org/c)");
    expect(readable("html", '<base href="../up/"><a href="a.html">a</a>', links).text).toBe("a (https://example.com/up/a.html)");
    expect(readable("html", '<base href="javascript:alert(1)//"><a href="a.html">a</a> <a href="https://example.org/c">c</a>', links).text).toBe(
      "a c (https://example.org/c)",
    );
    expect(readable("html", '<base target="_blank"><a href="a.html">a</a>', links).text).toBe("a (https://example.com/guide/a.html)");
  });

  test("XML, JSON and plain text are read as before", () => {
    expect(readable("xml", '<a href="/x">x</a>', links).text).toBe("x");
    expect(readable("text", '<a href="/x">x</a>', links).text).toBe('<a href="/x">x</a>');
  });
});

describe("what a page's markup says about its scripts", () => {
  test("counts script elements, never a script tag inside a comment or another script", () => {
    expect(
      scriptMarks('<script src="/a.js"></script><!-- <script src="/old.js"></script> --><script>x("<script>")</script><SCRIPT src="/b.js" />').scripts,
    ).toBe(3);
  });

  test("a noscript holds text only when a browser that runs no scripts would show some", () => {
    expect(scriptMarks("<noscript><p>Sign in to see your orders.</p></noscript>").noscriptText).toBe(true);
    expect(scriptMarks('<noscript><img src="/pixel.gif" width="1"><iframe src="/frame"></iframe></noscript><noscript> </noscript>').noscriptText).toBe(false);
  });

  test("a mount node is empty only when nothing but white space stands in it", () => {
    expect(scriptMarks('<div id="root"></div>').emptyMount).toBe(true);
    expect(scriptMarks('<main><div class="page" id="app">\n  </div></main>').emptyMount).toBe(true);
    expect(scriptMarks("<app-root></app-root>").emptyMount).toBe(true);
    expect(scriptMarks('<div id="root"><h1>Stays</h1></div>').emptyMount).toBe(false);
    expect(scriptMarks('<div id="sidebar"></div><div id="rooted"></div>').emptyMount).toBe(false);
  });
});
