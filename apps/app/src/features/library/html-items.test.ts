// A web page in the Library is a web page: one a document written before pages had a format of their own (Markdown whose words are HTML, named
// `hello.html.md`) and one a person added, each shown as the page, never as its source.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { documentFromRef } from "../chat/cards/artifacts/wire";
import { itemFromDocument, itemFromFile } from "./stored";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const SOURCE =
  "<!doctype html><html lang=en><head><meta charset=utf-8><title>Hello from Sylo</title><style>:root{color-scheme:dark}body{margin:0}</style></head><body><h1>Hello</h1>";
const ref = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id: "BBBBBBBBBBBBBBBBBBBBBB",
  kind: "document",
  format: "md",
  title: "hello.html",
  version: 1,
  state: "ready",
  excerpt: SOURCE,
  bytes: 1200,
  at: "2026-10-30T17:17:00.000Z",
  changedAt: "2026-10-30T17:17:00.000Z",
  kept: false,
  ...over,
});

describe("a document stored as Markdown whose words are a web page", () => {
  it("is an HTML item named for what it is, not hello.html.md", () => {
    const item = itemFromDocument(ref());
    expect(item.file).toMatchObject({ name: "hello.html", mime: "text/html" });
    expect(item.document.format).toBe("HTML");
    expect(item.document.body).not.toContain("<");
    expect(item.document.body).toContain("Hello");
  });

  it("is a page by its first markup even when its title says nothing", () => {
    const item = itemFromDocument(ref({ title: "Greeting" }));
    expect(item.document.format).toBe("HTML");
    expect(item.file.name).toBe("Greeting.html");
  });

  it("is the chat card's web page too", () => {
    expect(documentFromRef(ref()).format).toBe("HTML");
    expect(documentFromRef(ref()).pages).toBe(1);
  });

  it("leaves a Markdown document alone", () => {
    const item = itemFromDocument(ref({ title: "Lisbon trip", excerpt: "# Lisbon\n\nFour nights" }));
    expect(item.document.format).toBe("Markdown");
    expect(item.file).toMatchObject({ name: "Lisbon trip.md", mime: "text/markdown" });
    expect(documentFromRef(ref({ title: "Lisbon trip", excerpt: "# Lisbon" })).format).toBe("Markdown");
  });

  it("is not a page by its title alone", () => {
    const item = itemFromDocument(ref({ title: "index.html", excerpt: "# A tutorial\n\n```html\n<script>alert(1)</script>\n```" }));
    expect(item.document.format).toBe("Markdown");
    expect(item.file.name).toBe("index.html.md");
    expect(documentFromRef(ref({ title: "index.html", excerpt: "# A tutorial" })).format).toBe("Markdown");
  });

  it("keeps a page's own format and name", () => {
    const item = itemFromDocument(ref({ format: "html", title: "Tip calculator" }));
    expect(item.document.format).toBe("HTML");
    expect(item.file).toMatchObject({ name: "Tip calculator.html", mime: "text/html" });
  });

  it("keeps the real name and type of a title that is a data file", () => {
    expect(itemFromDocument(ref({ title: "data.csv", excerpt: "a,b\n1,2" })).file).toMatchObject({ name: "data.csv", mime: "text/csv" });
    expect(itemFromDocument(ref({ title: "logo.svg", excerpt: "<svg/>" })).file).toMatchObject({ name: "logo.svg", mime: "image/svg+xml" });
    expect(itemFromDocument(ref({ title: "data.json", excerpt: '{"a":1}' })).file).toMatchObject({ name: "data.json", mime: "application/json" });
  });
});

const file = (over: Partial<FileRef> = {}): FileRef =>
  ({
    id: "FFFFFFFFFFFFFFFFFFFFFF",
    name: "hello.html",
    media: "text/plain",
    size: 900,
    path: undefined,
    sha256: "x",
    at: "2026-11-02T10:00:00.000Z",
    source: { kind: "device" },
    ...over,
  }) as unknown as FileRef;

describe("a web page stored as a file", () => {
  it("says HTML on its tab, and keeps the media type it was filed under (a guess is never upgraded to one a browser runs)", () => {
    const item = itemFromFile(file());
    expect(item.file.mime).toBe("text/plain");
    expect(item.document.label).toBe("HTML");
  });

  it("is made a specific inert type by a name that says CSV", () => {
    expect(itemFromFile(file({ name: "data.csv", media: "application/octet-stream" })).file.mime).toBe("text/csv");
  });

  it("keeps a picture's and a PDF's own", () => {
    expect(itemFromFile(file({ name: "a.png", media: "image/png" })).file.mime).toBe("image/png");
    expect(itemFromFile(file({ name: "a.pdf", media: "application/pdf" })).document.format).toBe("PDF");
  });
});

describe("a note that is only an HTML fragment", () => {
  it("is drawn as a page, named .html, and its tags are never stripped into Markdown", () => {
    const item = itemFromDocument(ref({ title: "legacy-hello.html", excerpt: "<h1>Hello legacy</h1><p>written as a note</p>", bytes: 44 }));
    expect(item.document.format).toBe("HTML");
    expect(item.file).toMatchObject({ name: "legacy-hello.html", mime: "text/html" });
  });

  it("stays Markdown when it only opens with a tag over Markdown's own marks", () => {
    const item = itemFromDocument(ref({ title: "Readme", excerpt: '<h1 align="center">Sylo</h1>\n\n## Install\n\n- one', bytes: 40 }));
    expect(item.document.format).toBe("Markdown");
  });
});

describe("data filed as a note", () => {
  const json = '{"theme":"dark","size":3}';
  it("shows by its real kind on read, as the JSON file it is, with nothing rewritten", () => {
    const item = itemFromDocument(ref({ title: "settings", excerpt: json, bytes: json.length }));
    expect(item.document).toMatchObject({ format: "Code", language: "json" });
    expect(item.file).toMatchObject({ name: "settings.json", mime: "application/json" });
  });

  it("is left as a note when its words are cut (only the start is known)", () => {
    const item = itemFromDocument(ref({ title: "settings", excerpt: json, bytes: 9000 }));
    expect(item.document.format).toBe("Markdown");
  });
});

describe("which stored pages may run their scripts", () => {
  const file = (kind: "output" | "download" | "attachment" | "device"): FileRef => ({
    id: "fAAAAAAAAAAAAAAAAAAAAA",
    name: "page.html",
    media: "text/html",
    size: 90,
    sha256: "x",
    at: "2026-11-02T10:00:00.000Z",
    waiting: false,
    words: false,
    source: kind === "download" ? { kind, origin: "https://example.com/a" } : { kind },
  });
  it("knows where a stored file came from, so only what a task made can run a script", () => {
    expect(itemFromFile(file("output")).file.origin).toBe("output");
    expect(itemFromFile(file("download")).file.origin).toBe("download");
    expect(itemFromFile(file("attachment")).file.origin).toBe("attachment");
    expect(itemFromFile(file("device")).file.origin).toBe("device");
  });
});

describe("a document saved as a drawing, as data or as words", () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></svg>';

  it("named logo.svg is a drawing: an SVG file, never Markdown, in the list and in the chat's card", () => {
    const item = itemFromDocument(ref({ title: "logo.svg", excerpt: SVG, bytes: SVG.length }));
    expect(item.file).toMatchObject({ name: "logo.svg", mime: "image/svg+xml" });
    expect(item.document).toMatchObject({ format: "File", label: "SVG" });
    expect(item.remote).toEqual({ kind: "document", id: "BBBBBBBBBBBBBBBBBBBBBB", version: 1 });
    expect(documentFromRef(ref({ title: "logo.svg", excerpt: SVG })).format).toBe("SVG");
  });

  it("is a drawing by its words when its title says nothing, and with a declaration and comments first", () => {
    const item = itemFromDocument(ref({ title: "Logo", excerpt: `<?xml version="1.0"?>\n<!-- made -->\n${SVG}` }));
    expect(item.file).toMatchObject({ name: "Logo.svg", mime: "image/svg+xml" });
    expect(documentFromRef(ref({ title: "Logo", excerpt: SVG })).format).toBe("SVG");
  });

  it("with a script in it is still only a drawing, never a page", () => {
    const item = itemFromDocument(
      ref({ title: "probe.html", format: "html", excerpt: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' }),
    );
    expect(item.document.format).toBe("File");
    expect(item.file.mime).toBe("image/svg+xml");
  });

  it("is not a drawing by its name alone", () => {
    const item = itemFromDocument(ref({ title: "logo.svg", excerpt: "# A logo\n\nA leaf, drawn" }));
    expect(item.document.format).toBe("Markdown");
    expect(documentFromRef(ref({ title: "logo.svg", excerpt: "# A logo" })).format).toBe("Markdown");
  });

  it("data filed as a note is read as the file it is", () => {
    const csv = itemFromDocument(ref({ title: "fruit.csv", excerpt: "name,qty\napple,3\npear,4", bytes: 24 }));
    expect(csv.file).toMatchObject({ name: "fruit.csv", mime: "text/csv" });
    expect(csv.document).toMatchObject({ format: "Code", language: "csv" });
    const json = itemFromDocument(ref({ title: "settings", excerpt: '{"a":1}', bytes: 7 }));
    expect(json.file).toMatchObject({ name: "settings.json", mime: "application/json" });
    expect(json.document).toMatchObject({ format: "Code", language: "json" });
    // a longer one named .json: its excerpt is not all of it, but it is JSON by name and shape
    const big = itemFromDocument(ref({ title: "big.json", excerpt: '{"a":[1,2,3,', bytes: 9000 }));
    expect(big.document).toMatchObject({ format: "Code", language: "json" });
  });
});
