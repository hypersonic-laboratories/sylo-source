import { describe, expect, test } from "vitest";
import { htmlPreview, htmlWords } from "./html";
import { documentFromRef } from "./wire";

describe("htmlWords", () => {
  test("a page's title and visible text, without tags, scripts or styles", () => {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Trip planner</title><style>body{color:red}</style></head>
<body><h1>Lisbon</h1><p>Four <b>nights</b>,
one bag.</p><script>document.write("not a word")</script></body></html>`;
    expect(htmlWords(html)).toEqual({ title: "Trip planner", text: "Lisbon Four nights , one bag." });
  });
  test("entities become characters after the tags are gone, so escaped tags stay words", () => {
    expect(htmlWords("<p>Tom &amp; Jerry &#8212; &lt;b&gt;bold&lt;/b&gt; &#x41;</p>").text).toBe("Tom & Jerry — <b>bold</b> A");
    expect(htmlWords("<p>&#99999999999; &bogus;</p>").text).toBe("&#99999999999; &bogus;");
  });
  test("an excerpt cut inside a tag, a script or a style shows none of it", () => {
    expect(htmlWords('<h1>Hello</h1><p>World <a href="https://exa').text).toBe("Hello World");
    expect(htmlWords("<h1>Hello</h1><script>var secret = 1;").text).toBe("Hello");
    expect(htmlWords("<p>Hi</p><style>p{color:").text).toBe("Hi");
    expect(htmlWords("<p>Hi</p><!-- a note").text).toBe("Hi");
  });
  test("a cut inside the head leaves no words", () => {
    expect(htmlWords('<!doctype html><html><head><title>Only a title</title><meta name="x" content="y">')).toEqual({ title: "Only a title", text: "" });
  });
  test("scripts and styles in any case, and svg, are never words", () => {
    expect(htmlWords("<SCRIPT>x()</SCRIPT><p>One</p><svg><text>icon</text></svg><STYLE>a{}</STYLE>").text).toBe("One");
  });
  test("nothing but markup is nothing", () => {
    expect(htmlWords("<div><br><img src=x></div>")).toEqual({ title: "", text: "" });
  });
});

describe("htmlPreview", () => {
  test("the page's title is the heading, and the text does not repeat it", () => {
    expect(htmlPreview("<title>Trip planner</title><h1>Trip planner</h1><p>Four nights.</p>", "Doc title")).toEqual({
      heading: "Trip planner",
      text: "Four nights.",
    });
  });
  test("a page with no title uses the document's title", () => {
    expect(htmlPreview("<h1>Hello</h1><p>World</p>", "Hello")).toEqual({ heading: "Hello", text: "World" });
    expect(htmlPreview("<p>World</p>", "Greeting")).toEqual({ heading: "Greeting", text: "World" });
  });
  test("an excerpt that is all head shows just the heading", () => {
    expect(htmlPreview("<!doctype html><head><style>a{", "Greeting")).toEqual({ heading: "Greeting", text: "" });
  });
});

describe("documentFromRef", () => {
  const ref = {
    id: "k3J9x0Qm1uV2aB7cD4eF5g",
    kind: "document" as const,
    title: "Trip planner",
    version: 2,
    state: "ready" as const,
    excerpt: "<h1>Hi</h1>",
    bytes: 90_000,
    at: "2026-10-30T09:00:00.000Z",
    changedAt: "2026-10-30T09:00:30.000Z",
    kept: false,
  };
  test("a web page is the HTML format and one page, however long its source", () => {
    const doc = documentFromRef({ ...ref, format: "html" });
    expect(doc.format).toBe("HTML");
    expect(doc.pages).toBe(1);
  });
  test("a Markdown document is as before", () => {
    const doc = documentFromRef({ ...ref, format: "md", excerpt: "# Hi\n\nA short note." });
    expect(doc.format).toBe("Markdown");
    expect(doc.pages).toBe(30);
  });
  test("a note kept as Markdown whose words are an HTML fragment is drawn as a page, as the file it is", () => {
    const doc = documentFromRef({ ...ref, format: "md", excerpt: "<h1>Hi</h1><p>Hello there.</p>" });
    expect(doc.format).toBe("HTML");
    expect(doc.pages).toBe(1);
  });
});
