// What a file or a document is, from its name, its media type and its first markup: one path for every place that names, labels or draws one.

import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import {
  documentKind,
  documentName,
  downloadType,
  drawableSvg,
  endsAsSvg,
  fileMedia,
  fileType,
  isJsonDocument,
  readsAsPage,
  SVG_MAX_BYTES,
  startsAsFragment,
  startsAsPage,
} from "./kind.ts";

/** The test timeout is only for a hang: a loaded runner must not be what trips it. */
const HANG_MS = 60_000;

describe("what a file is", () => {
  it("is its name's extension first, whatever media type it was given", () => {
    expect(fileType({ name: "hello.html", media: "text/plain" })).toBe("html");
    expect(fileType({ name: "hello.HTM", media: "application/octet-stream" })).toBe("html");
    expect(fileType({ name: "logo.svg", media: "text/plain" })).toBe("svg");
    expect(fileType({ name: "data.json", media: "text/plain" })).toBe("json");
    expect(fileType({ name: "sheet.csv", media: "application/octet-stream" })).toBe("csv");
    expect(fileType({ name: "notes.txt", media: "application/octet-stream" })).toBe("text");
    expect(fileType({ name: "notes.md", media: "text/plain" })).toBe("markdown");
    expect(fileType({ name: "photo.png", media: "text/plain" })).toBe("image");
  });

  it("is its media type when the name says nothing", () => {
    expect(fileType({ name: "download", media: "text/html" })).toBe("html");
    expect(fileType({ name: "download", media: "text/html; charset=utf-8" })).toBe("html");
    expect(fileType({ name: "download", media: "image/svg+xml" })).toBe("svg");
    expect(fileType({ name: "download", media: "application/json" })).toBe("json");
    expect(fileType({ name: "download", media: "text/csv" })).toBe("csv");
    expect(fileType({ name: "download", media: "application/pdf" })).toBe("pdf");
    expect(fileType({ name: "download", media: "application/octet-stream" })).toBe("other");
  });

  it("is a page by its first markup when neither says so", () => {
    expect(fileType({ name: "download", media: "text/plain", head: "<!DOCTYPE html><title>Hi</title>" })).toBe("html");
    expect(fileType({ name: "download", media: "application/octet-stream", head: "\uFEFF  <!-- made by me -->\n<html lang=en>" })).toBe("html");
    expect(fileType({ name: "download", media: "text/plain", head: "plain words about <html> tags" })).toBe("text");
  });

  it("keeps the real type of a name that carries two extensions", () => {
    expect(fileType({ name: "hello.html.md", media: "text/markdown", head: "<!doctype html><html>" })).toBe("html");
    expect(fileType({ name: "hello.html.md", media: "text/markdown", head: "# Hello" })).toBe("markdown");
  });
});

describe("a web page", () => {
  it("is text whose first markup is a page's, and never a title alone", () => {
    expect(startsAsPage("<!doctype html><html><head><style>:root{}</style>")).toBe(true);
    expect(startsAsPage("\uFEFF <!-- note -->\n<HTML lang=en>")).toBe(true);
    expect(startsAsPage("<html><body>")).toBe(true);
    expect(startsAsPage("# Lisbon\n\nFour nights")).toBe(false);
    expect(startsAsPage("Use the <html> tag for a page")).toBe(false);
    expect(startsAsPage("<div>a fragment</div>")).toBe(false);
  });
});

describe("a document's file name", () => {
  it("keeps the extension a title already has, and adds .md only to a bare title", () => {
    expect(documentName("hello.html", "html")).toBe("hello.html");
    expect(documentName("Tip calculator", "html")).toBe("Tip calculator.html");
    expect(documentName("Lisbon trip", "markdown")).toBe("Lisbon trip.md");
    expect(documentName("notes.md", "markdown")).toBe("notes.md");
    expect(documentName("data.csv", "markdown")).toBe("data.csv");
    expect(documentName("data.json", "markdown")).toBe("data.json");
    expect(documentName("logo.svg", "markdown")).toBe("logo.svg");
    expect(documentName("notes.txt", "markdown")).toBe("notes.txt");
  });
});

describe("a file's media type", () => {
  it("is a vague one made specific by a name that says, and never an active type", () => {
    expect(fileMedia({ name: "data.csv", media: "application/octet-stream" })).toBe("text/csv");
    expect(fileMedia({ name: "data.json", media: "text/plain" })).toBe("application/json");
    expect(fileMedia({ name: "notes.md", media: "text/plain" })).toBe("text/markdown");
    // a guess is never upgraded to what a browser runs in the app's own origin
    expect(fileMedia({ name: "hello.html", media: "text/plain" })).toBe("text/plain");
    expect(fileMedia({ name: "logo.svg", media: "application/octet-stream" })).toBe("application/octet-stream");
    expect(fileMedia({ name: "x.bin", media: "application/octet-stream" })).toBe("application/octet-stream");
    expect(fileMedia({ name: "photo.png", media: "image/png" })).toBe("image/png");
  });
});

describe("an SVG a decoder may be given", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  it("is plain UTF-8 that begins as an SVG does", () => {
    expect(drawableSvg(bytes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>'))).toBe(true);
    expect(drawableSvg(bytes('\uFEFF<?xml version="1.0"?>\n<!-- made by hand -->\n<SVG width="2">'))).toBe(true);
  });
  it("is not one with a DOCTYPE or an entity, whatever else is true of it", () => {
    expect(drawableSvg(bytes('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>'))).toBe(false);
    expect(drawableSvg(bytes('<?xml version="1.0"?><!doctype svg><svg/>'))).toBe(false);
    expect(drawableSvg(bytes('<svg><!ENTITY x "y"></svg>'))).toBe(false);
  });
  it("is not gzipped, UTF-16, binary, too big, or something other than an SVG", () => {
    expect(drawableSvg(Uint8Array.from([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0]))).toBe(false);
    expect(drawableSvg(Uint8Array.from([0xff, 0xfe, 0x3c, 0, 0x73, 0, 0x76, 0, 0x67, 0, 0x3e, 0]))).toBe(false);
    expect(drawableSvg(Uint8Array.from([0xff, 0xff, 0xfe]))).toBe(false);
    expect(drawableSvg(bytes(`<svg>${"a".repeat(SVG_MAX_BYTES)}</svg>`))).toBe(false);
    expect(drawableSvg(bytes("<html><svg></svg></html>"))).toBe(false);
    expect(drawableSvg(bytes("<script></script><svg/>"))).toBe(false);
    expect(drawableSvg(bytes(""))).toBe(false);
  });
  it("is not one whose XML declaration names an encoding other than UTF-8 or ASCII", () => {
    expect(drawableSvg(bytes('<?xml version="1.0" encoding="UTF-7"?><svg/>'))).toBe(false);
    expect(drawableSvg(bytes("<?xml version='1.0' encoding='utf-8'?><svg/>"))).toBe(true);
    expect(drawableSvg(bytes('<?xml version="1.0" encoding="US-ASCII"?><svg/>'))).toBe(true);
  });
  // One wall-clock bound on a call measures the runner's load, not the reading; a reading that is not one pass takes a hundred times as long on
  // ten times the comments, so each shape is run at a size and at ten times it, doing the same total work, and the ratio is what is bounded.
  it.each([
    ["many comments", (count: number) => bytes(`${"<!---->".repeat(count)}x`), false],
    ["an unclosed comment repeated", (count: number) => bytes("<!--".repeat(count)), false],
    ["many comments before the svg", (count: number) => bytes(`${"<!-- a -->\n".repeat(count)}<svg/>`), true],
  ])(
    "reads %s in one pass",
    (_name, make, drawn) => {
      const { small, large, ratio } = growth((count) => {
        const svg = make(count);
        return () => {
          expect(drawableSvg(svg)).toBe(drawn);
        };
      }, 4000);
      expect(ratio, `4,000 ten times over took ${small} ms, 40,000 took ${large} ms`).toBeLessThan(4);
    },
    HANG_MS,
  );
});

describe("a fragment of a page", () => {
  it("is a note that is only block markup, drawn as a page and never as Markdown with its tags stripped", () => {
    expect(startsAsFragment("<h1>Hello legacy</h1><p>written as a note</p>")).toBe(true);
    expect(startsAsFragment("\n  <div class=card>a fragment</div>")).toBe(true);
    expect(readsAsPage("<h1>Hello</h1>")).toBe(true);
    expect(readsAsPage("<!doctype html><html>")).toBe(true);
    expect(fileType({ name: "hello.html.md", media: "text/markdown", head: "<h1>Hi</h1><p>x</p>" })).toBe("html");
  });

  it("is not a Markdown note that merely opens with a tag, or words about one", () => {
    // biome-ignore lint/security/noSecrets: a Markdown sample, not a secret
    expect(startsAsFragment('<h1 align="center">Sylo</h1>\n\n## Install\n\n- one\n- two')).toBe(false);
    expect(startsAsFragment("# Notes\n<div>x</div>")).toBe(false);
    expect(startsAsFragment("Use the <div> tag for a block")).toBe(false);
    expect(startsAsFragment("<b>bold</b> start")).toBe(false);
  });
});

describe("data filed as a note", () => {
  it("is JSON when all of it is one object or array", () => {
    expect(isJsonDocument('{"theme":"dark","size":3}')).toBe(true);
    expect(isJsonDocument(" [1, 2, 3]\n")).toBe(true);
    expect(isJsonDocument('{"cut": ')).toBe(false);
    expect(isJsonDocument("# {not json}")).toBe(false);
    expect(isJsonDocument("42")).toBe(false);
  });
});

describe("downloadType", () => {
  it("saves an active type as opaque bytes, so a blob of it that is ever opened is not a document of the app's origin", () => {
    for (const media of [
      "text/html",
      "text/html; charset=utf-8",
      "text/xml",
      "application/xml",
      "application/xhtml+xml",
      "image/svg+xml",
      "application/atom+xml",
    ]) {
      expect(downloadType(media), media).toBe("application/octet-stream");
    }
  });
  it("leaves every other type as it is", () => {
    for (const media of ["application/pdf", "text/csv", "image/png", "text/plain", "application/json", "text/markdown"]) {
      expect(downloadType(media), media).toBe(media);
    }
  });
});

describe("what a saved document is", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></svg>';
  const kind = (title: string, head: string, over: { format?: "md" | "html"; whole?: boolean } = {}) =>
    documentKind({ title, format: over.format ?? "md", head, whole: over.whole ?? true });

  it("is an SVG by its root, whatever it is named, and by its name together with its root", () => {
    expect(kind("logo.svg", svg)).toBe("svg");
    expect(kind("Logo", svg)).toBe("svg");
    expect(kind("notes.md", `<?xml version="1.0"?>\n<!-- made -->\n${svg}`)).toBe("svg");
    // a cut-off excerpt that still begins as an SVG is one
    expect(kind("logo.svg", svg.slice(0, 40), { whole: false })).toBe("svg");
  });

  it("is not an SVG when all of it is a note that opens with an inline drawing and goes on in words", () => {
    expect(kind("Banner", `${svg}\n\n# Title\n\nSome words`)).toBe("markdown");
    expect(kind("Banner", `${svg}\n`)).toBe("svg");
    expect(kind("Dot", '<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe("svg");
  });

  it("is not an SVG because its name says so: its words must begin as one", () => {
    expect(kind("logo.svg", "# A logo\n\nA drawing of a leaf")).toBe("markdown");
    expect(kind("logo.svg", "<svgfoo>")).toBe("markdown");
  });

  it("never becomes a page or a running kind by a name or by an SVG's words", () => {
    // an SVG with a script is still an SVG (drawn as an image only), never a page
    const scripted = ["<svg>", "<script>", "alert(1)", "</script>", "</svg>"].join("");
    expect(kind("x.html", scripted)).toBe("svg");
    // a name that says page over Markdown stays Markdown
    const tutorial = ["# A tutorial", "", "```html", "<script>1</script>", "```"].join("\n");
    expect(kind("index.html", tutorial)).toBe("markdown");
  });

  it("is a page by its format or by its first markup (a document or a fragment)", () => {
    expect(kind("hello", "# anything", { format: "html" })).toBe("html");
    expect(kind("hello", "<!doctype html><html><body>hi")).toBe("html");
    expect(kind("hello", "<h1>Hello</h1><p>a note</p>")).toBe("html");
    expect(kind("README", "<h1 align=center>Name</h1>\n\n## Install\n\n- one")).toBe("markdown");
  });

  it("is JSON when all of it parses, or when its name says so and it begins as JSON", () => {
    expect(kind("settings", '{"a":1}')).toBe("json");
    expect(kind("settings.json", '{"a":1,"b":[', { whole: false })).toBe("json");
    expect(kind("notes", '{"a":1,"b":[', { whole: false })).toBe("markdown");
    expect(kind("settings.json", "Some words about settings")).toBe("markdown");
    expect(kind("list", "[ ] buy milk\n[x] call")).toBe("markdown");
  });

  it("is CSV by its name and its rows, or by rows alone when they are plainly a table", () => {
    expect(kind("data.csv", "name,qty\napple,3\npear,4")).toBe("csv");
    expect(kind("data.tsv", "name\tqty\napple\t3")).toBe("csv");
    expect(kind("data.csv", "# Report\n\nWords, with commas, here")).toBe("markdown");
    expect(kind("Fruit", "name,qty,price\napple,3,1\npear,4,2\nfig,5,3")).toBe("csv");
    expect(kind("notes.csv", "Hello there\nSecond line")).toBe("markdown");
    expect(kind("Short", "name,qty,price\napple,3,1")).toBe("markdown");
    expect(kind("Milk", "Milk, eggs, bread\nSoap, rice, tea\nTea, jam, ham")).toBe("markdown");
    expect(kind("Rows", "a,b,\n1,2,\n3,4,\n5,6,")).toBe("csv");
    expect(kind("Poem", "Roses are red, violets are blue,\nsugar is sweet, and so are you,\nand so on, and so forth")).toBe("markdown");
    expect(kind("Table", "| a | b |\n|---|---|\n| 1 | 2 |")).toBe("markdown");
  });

  it("is Markdown otherwise", () => {
    expect(kind("Lisbon trip", "# Lisbon\n\nFour nights")).toBe("markdown");
    expect(kind("empty", "")).toBe("markdown");
  });
});

describe("where a drawing ends, and data with a byte order mark", () => {
  it("is a drawing that ends with its root, or is one root that closes itself", () => {
    expect(endsAsSvg('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>\n')).toBe(true);
    expect(endsAsSvg('<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe(true);
    expect(endsAsSvg('<svg xmlns="http://www.w3.org/2000/svg"></svg>\n\n# Title\n\nwords')).toBe(false);
    expect(endsAsSvg("")).toBe(false);
    // white space and comments after the root are not the drawing's
    expect(endsAsSvg('<svg xmlns="http://www.w3.org/2000/svg"></svg>\n<!-- made by hand -->\n' + " ".repeat(200))).toBe(true);
    // a note that opens with a drawing and ends in a self-closing tag is not a drawing
    expect(endsAsSvg('<svg xmlns="http://www.w3.org/2000/svg"></svg>\n\nwords<br/>')).toBe(false);
    expect(endsAsSvg('<?xml version="1.0"?><!-- c --><svg xmlns="http://www.w3.org/2000/svg" width="4"/>')).toBe(true);
  });
  it("is JSON with a byte order mark in front", () => {
    expect(isJsonDocument('\uFEFF{"a":1}')).toBe(true);
  });
});
