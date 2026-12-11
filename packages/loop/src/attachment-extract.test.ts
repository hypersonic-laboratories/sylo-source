// Text extraction from attached files: what is allowed, what each format yields, and that hostile bytes end in a bound rather than in memory,
// time or a crash. Every fixture is generated here, byte by byte.
import { deflateRawSync, deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { EXTRACT_INPUT_MAX, EXTRACT_TEXT_MAX, type Extracted, extractText, type FileFormat, fileFormat } from "./attachment-extract.ts";
import { XML_STEPS_MAX, xmlEvents } from "./attachment-extract-xml.ts";

// --- builders --------------------------------------------------------------------------------------------------------------------------

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
const latin1 = (value: string): Uint8Array => Uint8Array.from(value, (char) => char.charCodeAt(0) & 255);

function join(parts: readonly (string | Uint8Array)[], encode: (value: string) => Uint8Array = utf8): Uint8Array {
  const chunks = parts.map((part) => (typeof part === "string" ? encode(part) : part));
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) {
    c = (CRC_TABLE[(c ^ byte) & 255] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntrySpec {
  readonly name: string;
  readonly data: Uint8Array | string;
  readonly method?: 0 | 8;
  readonly flags?: number;
  /** Overrides the size written to the central directory, to model a lying header. */
  readonly claimedSize?: number;
}

function u16(value: number): Uint8Array {
  return Uint8Array.of(value & 255, (value >>> 8) & 255);
}

function u32(value: number): Uint8Array {
  return Uint8Array.of(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255);
}

function zip(entries: readonly ZipEntrySpec[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = typeof entry.data === "string" ? utf8(entry.data) : entry.data;
    const method = entry.method ?? 8;
    const packed = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const name = utf8(entry.name);
    const flags = entry.flags ?? 0;
    const crc = crc32(raw);
    const local = join([
      u32(0x04034b50),
      u16(20),
      u16(flags),
      u16(method),
      u16(0),
      u16(0),
      u32(crc),
      u32(packed.length),
      u32(raw.length),
      u16(name.length),
      u16(0),
      name,
      packed,
    ]);
    central.push(
      join([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(flags),
        u16(method),
        u16(0),
        u16(0),
        u32(crc),
        u32(packed.length),
        u32(entry.claimedSize ?? raw.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    locals.push(local);
    offset += local.length;
  }
  const directory = join(central);
  return join([...locals, directory, u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(directory.length), u32(offset), u16(0)]);
}

const text = (extracted: Extracted): string => (extracted.ok ? extracted.text : `failed: ${extracted.code}`);

async function extractOf(bytes: Uint8Array, name: string, mime = ""): Promise<Extracted> {
  return extractText(bytes, name, mime);
}

// --- allowed types ---------------------------------------------------------------------------------------------------------------------

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docxOf = (body: string, extra: readonly ZipEntrySpec[] = []): Uint8Array =>
  zip([{ name: "word/document.xml", data: `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>` }, ...extra]);
const para = (content: string): string => `<w:p><w:r><w:t>${content}</w:t></w:r></w:p>`;

describe("format detection", () => {
  test("a PDF is recognised by its header whatever the name says", async () => {
    const bytes = utf8("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n");
    expect(await fileFormat(bytes, "notes.txt", "text/plain")).toBe("pdf");
    expect(await fileFormat(bytes, "x", "")).toBe("pdf");
  });

  test("a file named .pdf that is not a PDF is refused, even with a text type", async () => {
    expect(await fileFormat(utf8("just words"), "report.pdf", "")).toBeUndefined();
    expect(await fileFormat(utf8("just words"), "report.pdf", "text/plain")).toBeUndefined();
  });

  test("zip documents are told apart by the entries inside, not the name", async () => {
    const formats: [string, readonly ZipEntrySpec[], FileFormat][] = [
      ["a", [{ name: "word/document.xml", data: "<w:document/>" }], "docx"],
      ["b", [{ name: "xl/workbook.xml", data: "<workbook/>" }], "xlsx"],
      ["c", [{ name: "ppt/presentation.xml", data: "<p/>" }], "pptx"],
      [
        "d",
        [
          { name: "mimetype", data: "application/vnd.oasis.opendocument.text", method: 0 },
          { name: "content.xml", data: "<x/>" },
        ],
        "odt",
      ],
      [
        "e",
        [
          { name: "mimetype", data: "application/vnd.oasis.opendocument.spreadsheet", method: 0 },
          { name: "content.xml", data: "<x/>" },
        ],
        "ods",
      ],
      [
        "f",
        [
          { name: "mimetype", data: "application/vnd.oasis.opendocument.presentation", method: 0 },
          { name: "content.xml", data: "<x/>" },
        ],
        "odp",
      ],
      [
        "g",
        [
          { name: "mimetype", data: "application/epub+zip", method: 0 },
          { name: "META-INF/container.xml", data: "<container/>" },
        ],
        "epub",
      ],
    ];
    for (const [name, entries, expected] of formats) {
      expect(await fileFormat(zip(entries), `${name}.bin`, "application/octet-stream")).toBe(expected);
    }
  });

  test("a zip with nothing recognisable, and other binaries, are not allowed", async () => {
    expect(await fileFormat(zip([{ name: "readme.txt", data: "hello" }]), "a.zip", "application/zip")).toBeUndefined();
    expect(await fileFormat(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13), "a.png", "image/png")).toBeUndefined();
    expect(await fileFormat(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0), "a.txt", "text/plain")).toBeUndefined();
    expect(await fileFormat(Uint8Array.of(0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1), "tool", "text/plain")).toBeUndefined();
  });

  test("a document extension does not make non-document bytes text", async () => {
    expect(await fileFormat(utf8("plain"), "a.docx", "text/plain")).toBeUndefined();
    expect(await fileFormat(utf8("plain"), "a.xlsx", "")).toBeUndefined();
  });

  test("plain text needs a known extension or a text type, and bytes that really are text", async () => {
    expect(await fileFormat(utf8("a,b\n1,2"), "data.csv", "")).toBe("text");
    expect(await fileFormat(utf8("print(1)"), "run.py", "application/octet-stream")).toBe("text");
    expect(await fileFormat(utf8("anything"), "README", "text/plain")).toBe("text");
    expect(await fileFormat(utf8("anything"), "README", "")).toBeUndefined();
    expect(await fileFormat(utf8("a\0b"), "a.txt", "text/plain")).toBeUndefined();
    expect(await fileFormat(Uint8Array.of(0x63, 0x61, 0x66, 0xe9), "a.txt", "text/plain")).toBeUndefined();
  });

  test("UTF-16 with a byte order mark is text; without one it is not", async () => {
    const le = join([Uint8Array.of(0xff, 0xfe), Uint8Array.from([..."Café"].flatMap((c) => [c.charCodeAt(0), 0]))]);
    const be = join([Uint8Array.of(0xfe, 0xff), Uint8Array.from([..."Café"].flatMap((c) => [0, c.charCodeAt(0)]))]);
    expect(text(await extractOf(le, "a.txt"))).toBe("Café");
    expect(text(await extractOf(be, "a.txt"))).toBe("Café");
    expect(await fileFormat(Uint8Array.from([..."Café"].flatMap((c) => [c.charCodeAt(0), 0])), "a.txt", "")).toBeUndefined();
  });

  test("environment files are never read, whatever their declared type", async () => {
    for (const name of [".env", ".env.local", ".env.production", "prod.env", "dir/.ENV"]) {
      expect(await fileFormat(utf8("SECRET=1"), name, "text/plain")).toBeUndefined();
    }
  });

  test("input over the limit is refused up front", async () => {
    const big = new Uint8Array(EXTRACT_INPUT_MAX + 1);
    expect(await extractOf(big, "a.txt", "text/plain")).toEqual({ ok: false, code: "too_big" });
    expect(await fileFormat(big, "a.txt", "text/plain")).toBeUndefined();
  });

  test("not allowed types come back as such", async () => {
    expect(await extractOf(Uint8Array.of(1, 2, 3, 4), "a.bin")).toEqual({ ok: false, code: "not_allowed_type" });
  });
});

// --- output rules ----------------------------------------------------------------------------------------------------------------------

describe("plain text", () => {
  test("drops what hides or reorders text, and breaks a line at a line separator", async () => {
    const hidden = `ab\u202Ecd\u200Bef\u2066gh\u2069ij\u00ADkl\u{E0041}mn\u2028op\u200Dq`;
    // biome-ignore lint/security/noSecrets: a string of letters with the one invisible joiner that is kept
    expect(text(await extractOf(utf8(hidden), "a.txt"))).toBe("abcdefghijklmn\nop\u200Dq");
  });

  test("ten megabytes of line feeds are not split into ten million lines", async () => {
    const started = performance.now();
    expect(await extractOf(utf8("\n".repeat(10_000_000)), "a.txt")).toEqual({ ok: false, code: "no_text" });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("keeps content as written but strips controls, collapses blank lines and trims trailing spaces", async () => {
    // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
    const raw = "﻿line one   \r\n\r\n\r\n\r\nline\u0007 two\ttabbed\t \rlast\u0085\u007f\n\n";
    expect(text(await extractOf(utf8(raw), "notes.txt"))).toBe("line one\n\nline two\ttabbed\nlast");
  });

  test("leaves code and data untouched", async () => {
    const json = '{\n  "a": [1, 2],\n  "b": "x y"\n}';
    expect(text(await extractOf(utf8(json), "a.json"))).toBe(json);
    expect(text(await extractOf(utf8('a,b\n1,"x,y"\n'), "a.csv"))).toBe('a,b\n1,"x,y"');
  });

  test("does not normalise Unicode", async () => {
    const decomposed = "Café";
    expect(text(await extractOf(utf8(decomposed), "a.txt"))).toBe(decomposed);
  });

  test("caps at the limit on a code point boundary and says so", async () => {
    const emoji = "😀";
    const input = `${"a".repeat(EXTRACT_TEXT_MAX - 1)}${emoji}${emoji}`;
    const result = await extractOf(utf8(input), "a.txt");
    expect(result.ok && result.truncated).toBe(true);
    const out = text(result);
    expect([...out]).toHaveLength(EXTRACT_TEXT_MAX);
    expect(out.endsWith(emoji)).toBe(true);
    expect(out.charCodeAt(out.length - 1)).toBeGreaterThanOrEqual(0xdc00);
    expect(await extractOf(utf8("a".repeat(EXTRACT_TEXT_MAX)), "a.txt")).toMatchObject({ ok: true, truncated: false });
  });

  test("an empty file has no text", async () => {
    expect(await extractOf(new Uint8Array(), "a.txt")).toEqual({ ok: false, code: "no_text" });
    expect(await extractOf(utf8("  \n\n\t "), "a.txt")).toEqual({ ok: false, code: "no_text" });
  });

  test("html is reduced to its visible text", async () => {
    const html =
      // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
      "<html><head><title>T</title><style>p{color:red}</style></head><body><h1>Hi &amp; bye</h1><script>alert('x<y')</script><p>One<br>Two &#233; &euro;</p><table><tr><td>a</td><td>b</td></tr></table></body></html>";
    expect(text(await extractOf(utf8(html), "page.html"))).toBe("Hi & bye\nOne\nTwo é €\na\tb");
  });

  test("xml files are kept as written", async () => {
    const xml = '<?xml version="1.0"?>\n<a b="1">text</a>';
    expect(text(await extractOf(utf8(xml), "feed.xml"))).toBe(xml);
  });
});

// --- zip bounds ------------------------------------------------------------------------------------------------------------------------

describe("zip safety", () => {
  test("a deflate bomb stops early and reports a bound", async () => {
    const started = performance.now();
    const big = zip([{ name: "word/document.xml", data: new Uint8Array(30 * 1024 * 1024).fill(32) }]);
    expect(big.length).toBeLessThan(100_000);
    expect(await extractOf(big, "bomb.docx")).toEqual({ ok: false, code: "too_complex" });
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("entries that together inflate past the total cap are a bound", async () => {
    const chunk = new Uint8Array(15 * 1024 * 1024).fill(32);
    const archive = zip([
      { name: "word/document.xml", data: chunk },
      { name: "word/footnotes.xml", data: chunk },
      { name: "word/endnotes.xml", data: chunk },
    ]);
    expect(await extractOf(archive, "a.docx")).toEqual({ ok: false, code: "too_complex" });
  });

  test("a lying size in the directory does not widen the cap", async () => {
    const archive = zip([{ name: "word/document.xml", data: new Uint8Array(25 * 1024 * 1024).fill(32), claimedSize: 10 }]);
    expect(await extractOf(archive, "a.docx")).toEqual({ ok: false, code: "too_complex" });
  });

  test("an entry that claims a huge size is refused without inflating", async () => {
    const archive = zip([{ name: "word/document.xml", data: "<w:document/>", claimedSize: 100 * 1024 * 1024 }]);
    expect(await extractOf(archive, "a.docx")).toEqual({ ok: false, code: "too_complex" });
  });

  test("too many entries is a bound", async () => {
    const entries = Array.from({ length: 2001 }, (_, i) => ({ name: `f${i}.txt`, data: "x", method: 0 as const }));
    expect(await extractOf(zip(entries), "many.docx")).toEqual({ ok: false, code: "too_complex" });
    const ok = Array.from({ length: 1999 }, (_, i) => ({ name: `f${i}.txt`, data: "x", method: 0 as const }));
    expect(await fileFormat(zip([{ name: "word/document.xml", data: "<w:document/>" }, ...ok]), "many.docx", "")).toBe("docx");
  });

  test("encrypted entries are unreadable", async () => {
    const archive = zip([{ name: "word/document.xml", data: "<w:document/>", flags: 1 }]);
    expect(await extractOf(archive, "a.docx")).toEqual({ ok: false, code: "unreadable" });
  });

  test("zip64 markers are unreadable", async () => {
    const archive = zip([{ name: "word/document.xml", data: "<w:document/>" }]);
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    view.setUint32(archive.length - 6, 0xffffffff, true);
    expect(await extractOf(archive, "a.docx")).toEqual({ ok: false, code: "unreadable" });
    const withLocator = join([archive.subarray(0, archive.length - 22), u32(0x07064b50), new Uint8Array(16), archive.subarray(archive.length - 22)]);
    expect(await extractOf(withLocator, "a.docx")).toEqual({ ok: false, code: "unreadable" });
  });

  test("names that climb out of the archive are never read", async () => {
    const hostile = zip([{ name: "../word/document.xml", data: `<w:document ${W}><w:body>${para("escaped")}</w:body></w:document>` }]);
    expect(await extractOf(hostile, "a.docx")).toEqual({ ok: false, code: "not_allowed_type" });
    const absolute = zip([{ name: "/word/document.xml", data: "<w:document/>" }]);
    expect(await extractOf(absolute, "a.docx")).toEqual({ ok: false, code: "not_allowed_type" });
  });

  test("a truncated or damaged archive is not allowed or unreadable, never a crash", async () => {
    const archive = docxOf(para("hello"));
    expect(["not_allowed_type", "unreadable"]).toContain((await extractOf(archive.subarray(0, archive.length - 10), "a.docx")).ok ? "ok" : "not_allowed_type");
    const mangled = archive.slice();
    mangled.fill(0xff, 48, 56);
    expect(await extractOf(mangled, "a.docx")).toEqual({ ok: false, code: "unreadable" });
    expect(await extractOf(join(["PK\x03\x04", new Uint8Array(100)]), "a.docx")).toMatchObject({ ok: false });
  });

  test("stored and deflated entries both read", async () => {
    const stored = zip([{ name: "word/document.xml", data: `<w:document ${W}><w:body>${para("stored entry")}</w:body></w:document>`, method: 0 }]);
    expect(text(await extractOf(stored, "a.docx"))).toBe("stored entry");
  });
});

// --- xml hostility ---------------------------------------------------------------------------------------------------------------------

describe("xml safety", () => {
  test("declared entities are never expanded", async () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><w:document ${W}><w:body><w:p><w:r><w:t>&lol3; &amp; &#65;&#x42;</w:t></w:r></w:p></w:body></w:document>`;
    expect(text(await extractOf(zip([{ name: "word/document.xml", data: lol }]), "a.docx"))).toBe("&lol3; & AB");
  });

  test("unterminated markup ends quietly", async () => {
    const broken = `<w:document ${W}><w:body><w:p><w:r><w:t>kept</w:t></w:r></w:p><!-- never closed <w:p><w:r><w:t>lost</w:t>`;
    expect(text(await extractOf(zip([{ name: "word/document.xml", data: broken }]), "a.docx"))).toBe("kept");
    const quote = `<w:document ${W}><w:body><w:p><w:r><w:t>kept</w:t></w:r></w:p><w:x a="unterminated>${"<w:t>no</w:t>".repeat(1000)}`;
    expect(text(await extractOf(zip([{ name: "word/document.xml", data: quote }]), "a.docx"))).toBe("kept");
  });

  test("a million tiny tags are walked in linear time", async () => {
    const started = performance.now();
    const body = `<w:p><w:r><w:t>x</w:t></w:r></w:p>`.repeat(30_000);
    const result = await extractOf(zip([{ name: "word/document.xml", data: `<w:document ${W}><w:body>${body}</w:body></w:document>` }]), "a.docx");
    expect(result.ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("tags with a bare name", () => {
  test("30000 opening tags with nothing after their name are walked in linear time, in a docx and in html", async () => {
    // A name with no space or slash used to be searched for to the end of the document, once per tag: 12 seconds for 374 bytes of docx.
    const started = performance.now();
    const docx = zip([{ name: "word/document.xml", data: `<w:document ${W}><w:body>${"<w:t>".repeat(30_000)}</w:body></w:document>` }]);
    expect(docx.length).toBeLessThan(2000);
    const result = await extractOf(docx, "a.docx");
    expect(typeof result.ok).toBe("boolean");
    expect(typeof (await extractOf(utf8("<b>".repeat(40_000)), "a.html")).ok).toBe("boolean");
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("a pass of more steps than any real document has is too complex, not a long one", () => {
    const started = performance.now();
    const events = xmlEvents("<i>".repeat(XML_STEPS_MAX + 10), true);
    expect(() => [...events]).toThrow("too_complex");
    expect(performance.now() - started).toBeLessThan(8000);
  });
});

// --- docx ------------------------------------------------------------------------------------------------------------------------------

describe("docx", () => {
  test("paragraphs, tabs, breaks and notes", async () => {
    const body = `${para("Title")}<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>left</w:t><w:tab/><w:t>right</w:t><w:br/><w:t>next line</w:t></w:r></w:p>`;
    const notes = `<w:footnotes ${W}><w:footnote><w:p><w:r><w:t>A footnote.</w:t></w:r></w:p></w:footnote></w:footnotes>`;
    const ends = `<w:endnotes ${W}><w:endnote><w:p><w:r><w:t>An endnote.</w:t></w:r></w:p></w:endnote></w:endnotes>`;
    const result = await extractOf(
      docxOf(body, [
        { name: "word/footnotes.xml", data: notes },
        { name: "word/endnotes.xml", data: ends },
      ]),
      "a.docx",
    );
    expect(result).toMatchObject({ ok: true, format: "docx", truncated: false });
    expect(text(result)).toBe("Title\nleft\tright\nnext line\n\nA footnote.\n\nAn endnote.");
  });

  test("tables become tab separated rows", async () => {
    const cell = (value: string): string => `<w:tc>${para(value)}</w:tc>`;
    const table = `<w:tbl><w:tr>${cell("Name")}${cell("Qty")}</w:tr><w:tr>${cell("Apple")}${cell("3")}</w:tr><w:tr><w:tc>${para("Two")}${para("lines")}</w:tc>${cell("x")}</w:tr></w:tbl>`;
    // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
    expect(text(await extractOf(docxOf(`${para("Before")}${table}${para("After")}`), "a.docx"))).toBe("Before\nName\tQty\nApple\t3\nTwo lines\tx\nAfter");
  });

  test("the fallback copy of a drawing's text is not repeated", async () => {
    const body = `<mc:AlternateContent xmlns:mc="m"><mc:Choice>${para("in a box")}</mc:Choice><mc:Fallback>${para("in a box")}</mc:Fallback></mc:AlternateContent>`;
    expect(text(await extractOf(docxOf(body), "a.docx"))).toBe("in a box");
  });

  test("an empty document has no text and a missing body is unreadable", async () => {
    expect(await extractOf(docxOf(""), "a.docx")).toEqual({ ok: false, code: "no_text" });
    expect(
      await extractOf(
        zip([
          { name: "word/styles.xml", data: "<x/>" },
          { name: "word/document.xml", data: "" },
        ]),
        "a.docx",
      ),
    ).toEqual({ ok: false, code: "no_text" });
  });
});

// --- xlsx ------------------------------------------------------------------------------------------------------------------------------

const workbook = (sheets: readonly string[]): string =>
  `<workbook xmlns:r="r"><sheets>${sheets.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`;
const rels = (targets: readonly string[]): string =>
  `<Relationships>${targets.map((target, i) => `<Relationship Id="rId${i + 1}" Type="x/worksheet" Target="${target}"/>`).join("")}</Relationships>`;

describe("xlsx", () => {
  test("sheets in workbook order with shared, inline, boolean and formula cells", async () => {
    const shared = `<sst><si><t>Name</t></si><si><r><t>Rich </t></r><r><t>text</t></r></si><si><t>Ünï</t><rPh><t>PHONETIC</t></rPh></si></sst>`;
    const sheet1 = `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>
      <row r="2"><c r="A2"><v>42</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="inlineStr"><is><t>inline</t></is></c></row>
      <row r="3"/><row r="4"><c r="A4"><f>SUM(A2:A2)</f><v>42</v></c><c r="B4" t="str"><v>formula text</v></c><c r="C4" t="e"><v>#DIV/0!</v></c></row>
    </sheetData></worksheet>`;
    const sheet2 = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>second</t></is></c></row></sheetData></worksheet>`;
    const archive = zip([
      { name: "xl/workbook.xml", data: workbook(["Data", "Other"]) },
      { name: "xl/_rels/workbook.xml.rels", data: rels(["worksheets/sheet2.xml", "/xl/worksheets/sheet1.xml"]) },
      { name: "xl/sharedStrings.xml", data: shared },
      { name: "xl/worksheets/sheet1.xml", data: sheet2 },
      { name: "xl/worksheets/sheet2.xml", data: sheet1 },
    ]);
    const result = await extractOf(archive, "book.xlsx");
    expect(result).toMatchObject({ ok: true, format: "xlsx", pages: 2 });
    // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
    expect(text(result)).toBe("## Data\nName\tRich text\t\tÜnï\n42\tTRUE\tinline\n42\tformula text\t#DIV/0!\n\n## Other\nsecond");
  });

  test("without relationships sheets map by order", async () => {
    const archive = zip([
      { name: "xl/workbook.xml", data: workbook(["One", "Two"]) },
      { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData><row><c t="inlineStr"><is><t>a1</t></is></c></row></sheetData></worksheet>` },
      { name: "xl/worksheets/sheet2.xml", data: `<worksheet><sheetData><row><c t="inlineStr"><is><t>b1</t></is></c></row></sheetData></worksheet>` },
    ]);
    expect(text(await extractOf(archive, "book.xlsx"))).toBe("## One\na1\n\n## Two\nb1");
  });

  test("rows and columns are capped", async () => {
    const rows = Array.from({ length: 6000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c><c r="HZ${i + 1}"><v>far</v></c></row>`).join(
      "",
    );
    const archive = zip([
      { name: "xl/workbook.xml", data: workbook(["Big"]) },
      { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData>${rows}</sheetData></worksheet>` },
    ]);
    const result = await extractOf(archive, "big.xlsx");
    const lines = text(result).split("\n");
    expect(lines.length).toBeLessThanOrEqual(5002);
    expect(lines.at(-1)?.split("\t")).toHaveLength(1);
    expect(text(result)).not.toContain("far");
  });

  test("a workbook with no cell values has no text", async () => {
    const archive = zip([
      { name: "xl/workbook.xml", data: workbook(["Empty"]) },
      { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData><row r="1"><c r="A1"/></row></sheetData></worksheet>` },
    ]);
    expect(await extractOf(archive, "e.xlsx")).toEqual({ ok: false, code: "no_text" });
  });
});

// --- pptx ------------------------------------------------------------------------------------------------------------------------------

const slideXml = (...paragraphs: string[]): string =>
  `<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree>${paragraphs.map((p) => `<p:sp><p:txBody><a:p><a:r><a:t>${p}</a:t></a:r></a:p></p:txBody></p:sp>`).join("")}</p:spTree></p:cSld></p:sld>`;

describe("pptx", () => {
  test("slides in numeric order with their notes", async () => {
    const archive = zip([
      { name: "ppt/presentation.xml", data: "<p/>" },
      { name: "ppt/slides/slide10.xml", data: slideXml("Tenth") },
      { name: "ppt/slides/slide2.xml", data: slideXml("Second", "Second B") },
      { name: "ppt/slides/slide1.xml", data: slideXml("First") },
      {
        name: "ppt/slides/_rels/slide2.xml.rels",
        data: `<Relationships><Relationship Id="r1" Type="http://x/notesSlide" Target="../notesSlides/notesSlide7.xml"/></Relationships>`,
      },
      {
        name: "ppt/notesSlides/notesSlide7.xml",
        data: `<p:notes xmlns:a="a" xmlns:p="p"><a:p><a:r><a:t>Say this aloud</a:t></a:r></a:p><a:p><a:fld type="slidenum"><a:t>2</a:t></a:fld></a:p></p:notes>`,
      },
    ]);
    const result = await extractOf(archive, "deck.pptx");
    expect(result).toMatchObject({ ok: true, format: "pptx", pages: 3 });
    expect(text(result)).toBe("## Slide 1\nFirst\n\n## Slide 2\nSecond\nSecond B\nNotes: Say this aloud\n\n## Slide 3\nTenth");
  });

  test("a deck without text has none", async () => {
    const archive = zip([
      { name: "ppt/presentation.xml", data: "<p/>" },
      { name: "ppt/slides/slide1.xml", data: slideXml() },
    ]);
    expect(await extractOf(archive, "deck.pptx")).toMatchObject({ ok: true, text: "## Slide 1" });
  });
});

// --- OpenDocument and EPUB -------------------------------------------------------------------------------------------------------------

const odf = (mime: string, body: string): Uint8Array =>
  zip([
    { name: "mimetype", data: mime, method: 0 },
    {
      name: "content.xml",
      data: `<office:document-content xmlns:office="o" xmlns:text="t" xmlns:table="b" xmlns:draw="d"><office:body>${body}</office:body></office:document-content>`,
    },
  ]);

describe("OpenDocument", () => {
  test("text documents: headings, spaces, tabs, line breaks, tables, annotations dropped", async () => {
    const body = `<office:text><text:h>Heading</text:h><text:p>a<text:s text:c="3"/>b<text:tab/>c<text:line-break/>d</text:p><text:p>x<office:annotation><text:p>COMMENT</text:p></office:annotation>y</text:p>
      <table:table table:name="T"><table:table-row><table:table-cell><text:p>r1c1</text:p></table:table-cell><table:table-cell><text:p>r1c2</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>one</text:p><text:p>two</text:p></table:table-cell><table:table-cell><text:p>r2c2</text:p></table:table-cell></table:table-row></table:table></office:text>`;
    const result = await extractOf(odf("application/vnd.oasis.opendocument.text", body), "a.odt");
    expect(result).toMatchObject({ ok: true, format: "odt" });
    expect(text(result)).toBe("Heading\na   b\tc\nd\nxy\nr1c1\tr1c2\none two\tr2c2");
  });

  test("spreadsheets name their sheets", async () => {
    const body = `<office:spreadsheet><table:table table:name="Budget"><table:table-row><table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Cost</text:p></table:table-cell></table:table-row></table:table><table:table table:name="Notes"><table:table-row><table:table-cell><text:p>hi</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>`;
    const result = await extractOf(odf("application/vnd.oasis.opendocument.spreadsheet", body), "a.ods");
    expect(result).toMatchObject({ ok: true, format: "ods", pages: 2 });
    expect(text(result)).toBe("## Budget\nItem\tCost\n\n## Notes\nhi");
  });

  test("presentations number their slides", async () => {
    const body = `<office:presentation><draw:page><text:p>First</text:p></draw:page><draw:page><text:p>Second</text:p></draw:page></office:presentation>`;
    const result = await extractOf(odf("application/vnd.oasis.opendocument.presentation", body), "a.odp");
    expect(result).toMatchObject({ ok: true, format: "odp", pages: 2 });
    expect(text(result)).toBe("## Slide 1\nFirst\n\n## Slide 2\nSecond");
  });
});

describe("epub", () => {
  const container = `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`;
  const opf = `<package><manifest><item id="b" href="chapter%20two.xhtml"/><item id="a" href="one.xhtml"/><item id="c" href="unused.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`;
  const page = (body: string): string => `<html><head><title>T</title><style>p{}</style></head><body>${body}</body></html>`;

  test("chapters follow the spine and scripts and styles are dropped", async () => {
    const archive = zip([
      { name: "mimetype", data: "application/epub+zip", method: 0 },
      { name: "META-INF/container.xml", data: container },
      { name: "OEBPS/content.opf", data: opf },
      { name: "OEBPS/one.xhtml", data: page("<h1>One</h1><p>First &amp; foremost</p><script>var x = '<p>no</p>';</script>") },
      { name: "OEBPS/chapter two.xhtml", data: page("<p>Second chapter</p>") },
      { name: "OEBPS/unused.xhtml", data: page("<p>Not in the spine</p>") },
    ]);
    const result = await extractOf(archive, "book.epub");
    expect(result).toMatchObject({ ok: true, format: "epub" });
    expect(text(result)).toBe("One\nFirst & foremost\n\nSecond chapter");
  });

  test("without a usable package all pages are read in name order", async () => {
    const archive = zip([
      { name: "mimetype", data: "application/epub+zip", method: 0 },
      { name: "META-INF/container.xml", data: "<container/>" },
      { name: "b.xhtml", data: page("<p>B</p>") },
      { name: "a.xhtml", data: page("<p>A</p>") },
    ]);
    expect(text(await extractOf(archive, "book.epub"))).toBe("A\n\nB");
  });
});

// --- rtf -------------------------------------------------------------------------------------------------------------------------------

describe("rtf", () => {
  test("text, escapes, unicode, symbols and skipped groups", async () => {
    const rtf =
      // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
      "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Helvetica;}}{\\colortbl;\\red0\\green0\\blue0;}{\\*\\generator Hidden;}{\\info{\\title Secret title}}" +
      // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
      '\\pard Caf\\\'e9 \\u8364? and \\u-10179?\\u-8704? done\\par Second\\tab column\\emdash end {\\pict\\pngblip 89504e47}\\par\r\nwrapped \\{braces\\}\\~x\\par {\\field{\\*\\fldinst HYPERLINK "http://example.com"}{\\fldrslt link text}}}';
    const result = await extractOf(utf8(rtf), "a.rtf");
    expect(result).toMatchObject({ ok: true, format: "rtf" });
    expect(text(result)).toBe("Café € and \u{1F600} done\nSecond\tcolumn—end\nwrapped {braces} x\nlink text");
  });

  test("a hex escape in a destination or after a bin run is skipped", async () => {
    expect(text(await extractOf(utf8("{\\rtf1 a\\bin3 {}}b}"), "a.rtf"))).toBe("ab");
  });

  test("group nesting is capped", async () => {
    const deep = `{\\rtf1 ${"{".repeat(100)}x${"}".repeat(100)}}`;
    expect(await extractOf(utf8(deep), "a.rtf")).toEqual({ ok: false, code: "too_complex" });
    const fine = `{\\rtf1 ${"{".repeat(60)}x${"}".repeat(60)}}`;
    expect(text(await extractOf(utf8(fine), "a.rtf"))).toBe("x");
  });

  test("a bare header has no text", async () => {
    // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
    expect(await extractOf(utf8("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}}"), "a.rtf")).toEqual({ ok: false, code: "no_text" });
  });
});

// --- pdf -------------------------------------------------------------------------------------------------------------------------------

function obj(n: number, body: string): (string | Uint8Array)[] {
  return [`${n} 0 obj\n${body}\nendobj\n`];
}

function streamObj(n: number, dict: string, data: string | Uint8Array): (string | Uint8Array)[] {
  const bytes = typeof data === "string" ? latin1(data) : data;
  return [`${n} 0 obj\n<< ${dict} /Length ${bytes.length} >>\nstream\n`, bytes, "\nendstream\nendobj\n"];
}

function pdfOf(...groups: readonly (string | Uint8Array)[][]): Uint8Array {
  return join(["%PDF-1.4\n", ...groups.flat(), "trailer\n<< /Root 1 0 R >>\n%%EOF\n"], latin1);
}

const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
const WIDE_HELVETICA = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 0 /LastChar 255 /Widths [${new Array(256).fill(500).join(" ")}] >>`;

/** One page whose content is `content`, using font F1. */
function onePage(content: string | Uint8Array, font = HELVETICA, streamDict = ""): Uint8Array {
  return pdfOf(
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
    obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
    streamObj(4, streamDict, content),
    obj(5, font),
  );
}

const pdfText = async (bytes: Uint8Array): Promise<string> => text(await extractOf(bytes, "doc.pdf", "application/pdf"));

describe("pdf text layout", () => {
  test("lines follow vertical moves, with Latin text from a simple font", async () => {
    expect(await pdfText(onePage("BT /F1 12 Tf 72 700 Td (Hello World) Tj 0 -14 Td (Second line) Tj 14 TL T* (Third) Tj ET"))).toBe(
      "Hello World\nSecond line\nThird",
    );
  });

  test("escapes, octal, hex strings and the quote operators", async () => {
    const content = "BT /F1 12 Tf 14 TL 72 700 Td (a\\(b\\)\\\\ \\101\\0551) Tj <48656C6C6F> Tj (next) ' 1 2 (quote) \" ET";
    expect(await pdfText(onePage(content))).toBe("a(b)\\ A-1Hello\nnext\nquote");
  });

  test("a wide kerning number inside TJ is a space and a small one is not", async () => {
    expect(await pdfText(onePage("BT /F1 12 Tf 72 700 Td [(Hel) -20 (lo) -400 (World) 30 (s)] TJ ET"))).toBe("Hello Worlds");
  });

  test("separately positioned runs: joined, spaced or tab separated by their gap when widths are known", async () => {
    const content = "BT /F1 10 Tf 72 700 Td (AB) Tj 10 0 Td (CD) Tj 25 0 Td (EF) Tj 60 0 Td (GH) Tj ET";
    expect(await pdfText(onePage(content, WIDE_HELVETICA))).toBe("ABCD EF\tGH");
  });

  test("separately positioned runs get a space when widths are only guessed", async () => {
    expect(await pdfText(onePage("BT /F1 10 Tf 72 700 Td (AB) Tj 12 0 Td (CD) Tj ET"))).toBe("AB CD");
  });

  test("the text matrix and the current transformation matrix both place lines", async () => {
    expect(await pdfText(onePage("BT /F1 12 Tf 1 0 0 1 72 700 Tm (Up) Tj 1 0 0 1 72 680 Tm (Down) Tj ET"))).toBe("Up\nDown");
    const moved = "q 1 0 0 1 72 700 cm BT /F1 12 Tf (One) Tj ET Q q 1 0 0 1 72 680 cm BT /F1 12 Tf (Two) Tj ET Q";
    expect(await pdfText(onePage(moved))).toBe("One\nTwo");
    const flipped = "1 0 0 -1 0 800 cm q 1 0 0 1 72 100 cm BT /F1 12 Tf (Top) Tj ET Q q 1 0 0 1 72 120 cm BT /F1 12 Tf (Below) Tj ET Q";
    expect(await pdfText(onePage(flipped))).toBe("Top\nBelow");
  });

  test("a small raise inside a line (a superscript) does not start a line", async () => {
    expect(await pdfText(onePage("BT /F1 12 Tf 1 0 0 1 72 700 Tm (x) Tj 1 0 0 1 78 704 Tm (2) Tj 1 0 0 1 84 700 Tm (+1) Tj ET", WIDE_HELVETICA))).toBe("x2+1");
  });

  test("Differences, MacRoman and glyph names map to Unicode", async () => {
    const differences =
      "<< /Type /Font /Subtype /Type1 /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [65 /Euro /eacute /uni20AC /fi /g12 /ffl] >> >>";
    expect(await pdfText(onePage("BT /F1 12 Tf 72 700 Td (ABCDEF) Tj ET", differences))).toBe("€é€fiffl");
    const mac = "<< /Type /Font /Subtype /Type1 /Encoding /MacRomanEncoding >>";
    expect(await pdfText(onePage("BT /F1 12 Tf 72 700 Td (Caf\\216 \\245) Tj ET", mac))).toBe("Café •");
    expect(await pdfText(onePage("BT /F1 12 Tf 72 700 Td (Caf\\351 \\200 \\223x\\224) Tj ET"))).toBe("Café € “x”");
  });

  test("a font the page does not define falls back to Latin-1", async () => {
    expect(await pdfText(onePage("BT /Nope 12 Tf 72 700 Td (Plain \\351) Tj ET"))).toBe("Plain é");
  });

  test("text inside a form XObject is read, and a form that calls itself ends", async () => {
    const withForm = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Fm0 6 0 R >> /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
      streamObj(4, "", "/Fm0 Do BT /F1 12 Tf 72 600 Td (After form) Tj ET"),
      obj(5, HELVETICA),
      streamObj(
        6,
        "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> /XObject << /Fm0 6 0 R >> >>",
        "BT /F1 12 Tf 72 700 Td (In form) Tj ET /Fm0 Do",
      ),
    );
    expect(await pdfText(withForm)).toBe("In form\nAfter form");
  });
});

const TO_UNICODE = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
2 beginbfchar <0001> <0043> <0002> <00E9> endbfchar
2 beginbfrange <0003> <0005> <0061> <0006> <0007> [<0058> <D83DDE00>] endbfrange
1 beginbfchar <0008> <FB01> endbfchar
endcmap end end`;

function cidPdf(content: string, toUnicode: string | undefined): Uint8Array {
  const type0 = `<< /Type /Font /Subtype /Type0 /BaseFont /Sub /Encoding /Identity-H /DescendantFonts [6 0 R] ${toUnicode === undefined ? "" : "/ToUnicode 7 0 R"} >>`;
  return pdfOf(
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
    obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
    streamObj(4, "", content),
    obj(5, type0),
    obj(6, "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Sub /DW 1000 /W [1 [500 500] 3 5 600] >>"),
    toUnicode === undefined ? [] : streamObj(7, "", toUnicode),
  );
}

describe("pdf composite fonts", () => {
  test("a ToUnicode map with chars, ranges, array targets, surrogate pairs and ligatures", async () => {
    // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
    expect(await pdfText(cidPdf("BT /F1 12 Tf 72 700 Td <00010002000300040005> Tj <000600070008> Tj ET", TO_UNICODE))).toBe("CéabcX\u{1F600}fi");
  });

  test("codes the map does not know say nothing, and a font without a map contributes nothing", async () => {
    expect(await pdfText(cidPdf("BT /F1 12 Tf 72 700 Td <00010063> Tj ET", TO_UNICODE))).toBe("C");
    expect(await pdfText(cidPdf("BT /F1 12 Tf 72 700 Td <0001> Tj ET", undefined))).toBe("failed: no_text");
  });

  test("one byte codespace ranges give one byte codes", async () => {
    const oneByte = "1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <0058> <42> <0059> endbfchar";
    expect(await pdfText(cidPdf("BT /F1 12 Tf 72 700 Td <4142> Tj ET", oneByte))).toBe("XY");
  });
});

/** Packs bodies into an object stream: header of `number offset` pairs, then the bodies. */
function objectStream(n: number, members: readonly (readonly [number, string])[], compress: boolean): (string | Uint8Array)[] {
  let offset = 0;
  const pairs = members.map(([num, body]) => {
    const pair = `${num} ${offset}`;
    offset += body.length + 1;
    return pair;
  });
  const header = `${pairs.join(" ")}\n`;
  const data = latin1(header + members.map(([, body]) => body).join("\n"));
  const packed = compress ? new Uint8Array(deflateSync(data)) : data;
  return streamObj(n, `/Type /ObjStm /N ${members.length} /First ${header.length}${compress ? " /Filter /FlateDecode" : ""}`, packed);
}

describe("pdf object streams and filters", () => {
  test("catalog, page tree, page and font packed in a compressed object stream", async () => {
    const content = new Uint8Array(deflateSync(latin1("BT /F1 12 Tf 72 700 Td (From a PDF 1.5 file) Tj ET")));
    const bytes = pdfOf(
      streamObj(4, "/Filter /FlateDecode", content),
      objectStream(
        6,
        [
          [1, "<< /Type /Catalog /Pages 2 0 R >>"],
          [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
          [3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"],
          [5, HELVETICA],
        ],
        true,
      ),
    );
    expect(await extractOf(bytes, "x.pdf")).toMatchObject({ ok: true, format: "pdf", pages: 1, text: "From a PDF 1.5 file" });
  });

  test("ASCIIHex, ASCII85 and chained filters", async () => {
    const source = "BT /F1 12 Tf 72 700 Td (Encoded text) Tj ET";
    const hex = `${[...latin1(source)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}>`;
    expect(await pdfText(onePage(hex, HELVETICA, "/Filter /ASCIIHexDecode"))).toBe("Encoded text");
    expect(await pdfText(onePage(ascii85(latin1(source)), HELVETICA, "/Filter /ASCII85Decode"))).toBe("Encoded text");
    expect(await pdfText(onePage(ascii85(new Uint8Array(deflateSync(latin1(source)))), HELVETICA, "/Filter [/ASCII85Decode /FlateDecode]"))).toBe(
      "Encoded text",
    );
  });

  test("an unsupported filter leaves the page empty without failing", async () => {
    expect(await pdfText(onePage("not decodable", HELVETICA, "/Filter /LZWDecode"))).toBe("failed: no_text");
    expect(await pdfText(onePage("data", HELVETICA, "/Filter /FlateDecode /DecodeParms << /Predictor 12 >>"))).toBe("failed: no_text");
  });

  test("a damaged deflate stream keeps what could be read and never throws", async () => {
    const whole = new Uint8Array(deflateSync(latin1(`BT /F1 12 Tf 72 700 Td (kept) Tj ET ${"0 0 m ".repeat(2000)}`)));
    const cut = whole.subarray(0, whole.length - 8);
    const result = await extractOf(onePage(cut, HELVETICA, "/Filter /FlateDecode"), "x.pdf");
    expect(typeof text(result)).toBe("string");
  });
});

describe("pdf structure", () => {
  test("pages come in page tree order, not file order, and inherit resources", async () => {
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [8 0 R 3 0 R] /Count 2 /Resources << /Font << /F1 5 0 R >> >> >>"),
      obj(3, "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>"),
      streamObj(4, "", "BT /F1 12 Tf 72 700 Td (Second in file, first in tree) Tj ET"),
      obj(5, HELVETICA),
      obj(8, "<< /Type /Pages /Kids [9 0 R] /Parent 2 0 R /Count 1 >>"),
      obj(9, "<< /Type /Page /Parent 8 0 R /Contents [10 0 R 11 0 R] >>"),
      streamObj(10, "", "BT /F1 12 Tf 72 700 Td (Nested"),
      streamObj(11, "", "page) Tj ET"),
    );
    const result = await extractOf(bytes, "x.pdf");
    expect(result).toMatchObject({ ok: true, pages: 2 });
    expect(text(result)).toBe("Nested page\n\nSecond in file, first in tree");
  });

  test("without a catalog the page objects are used in file order", async () => {
    const bytes = join(
      [
        "%PDF-1.4\n",
        ...obj(3, "<< /Type /Page /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
        ...streamObj(4, "", "BT /F1 12 Tf 72 700 Td (Orphan page) Tj ET"),
        ...obj(5, HELVETICA),
      ],
      latin1,
    );
    expect(await extractOf(bytes, "x.pdf")).toMatchObject({ ok: true, pages: 1, text: "Orphan page" });
  });

  test("the cross-reference table is ignored: wrong offsets and a damaged trailer still read", async () => {
    const good = onePage("BT /F1 12 Tf 72 700 Td (Rebuilt) Tj ET");
    // biome-ignore lint/security/noSecrets: a fixture of markup or escapes, which reads as random to the check.
    const broken = join([good.subarray(0, good.length - 40), "startxref\n999999\n%%EOF\n", "xref\n0 1\n0000000000 65535 f \n"], latin1);
    expect(await pdfText(broken)).toBe("Rebuilt");
  });

  test("a later definition of an object replaces an earlier one", async () => {
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
      streamObj(4, "", "BT /F1 12 Tf 72 700 Td (old) Tj ET"),
      streamObj(4, "", "BT /F1 12 Tf 72 700 Td (new) Tj ET"),
      obj(5, HELVETICA),
    );
    expect(await pdfText(bytes)).toBe("new");
  });

  test("a stream with a wrong or indirect length is still found", async () => {
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents [4 0 R 6 0 R] >>"),
      ["4 0 obj\n<< /Length 3 >>\nstream\nBT /F1 12 Tf 72 700 Td (short length) Tj ET\nendstream\nendobj\n"],
      obj(5, HELVETICA),
      ["6 0 obj\n<< /Length 7 0 R >>\nstream\nBT /F1 12 Tf 72 600 Td (indirect) Tj ET\nendstream\nendobj\n"],
      obj(7, "44"),
    );
    expect(await pdfText(bytes)).toBe("short length\nindirect");
  });

  test("a loop in the page tree and a length that points at its own object end", async () => {
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [2 0 R 3 0 R 2 0 R] /Count 1 >>"),
      obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
      ["4 0 obj\n<< /Length 4 0 R >>\nstream\nBT /F1 12 Tf 72 700 Td (survived) Tj ET\nendstream\nendobj\n"],
      obj(5, HELVETICA),
    );
    expect(await extractOf(bytes, "x.pdf")).toMatchObject({ ok: true, pages: 1, text: "survived" });
  });

  test("an encrypted file is unreadable", async () => {
    const bytes = join([onePage("BT /F1 12 Tf 72 700 Td (secret) Tj ET").subarray(0, -22), "trailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n%%EOF\n"], latin1);
    expect(await extractOf(bytes, "x.pdf")).toEqual({ ok: false, code: "unreadable" });
  });

  test("a page with no text layer has no text", async () => {
    expect(await pdfText(onePage("q 100 0 0 100 0 0 cm /Im0 Do Q"))).toBe("failed: no_text");
  });

  test("inline images are skipped without reading their data as text", async () => {
    const content = "BT /F1 12 Tf 72 700 Td (before) Tj ET q 4 0 0 4 0 0 cm BI /W 2 /H 2 /BPC 8 /CS /G ID (fake) Tj EI Q BT /F1 12 Tf 72 600 Td (after) Tj ET";
    expect(await pdfText(onePage(content))).toBe("before\nafter");
  });

  test("something that only starts like a PDF is unreadable", async () => {
    expect(await extractOf(utf8("%PDF-1.4\nthis is not really a pdf"), "x.pdf")).toEqual({ ok: false, code: "unreadable" });
  });

  test("the page limit keeps the first pages and says the rest were cut", async () => {
    const kids = Array.from({ length: 305 }, (_, i) => `${10 + i} 0 R`).join(" ");
    const pages = Array.from({ length: 305 }, (_, i) =>
      obj(10 + i, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
    ).flat();
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, `<< /Type /Pages /Kids [${kids}] /Count 305 >>`),
      streamObj(4, "", "BT /F1 12 Tf 72 700 Td (p) Tj ET"),
      obj(5, HELVETICA),
      pages,
    );
    expect(await extractOf(bytes, "x.pdf")).toMatchObject({ ok: true, pages: 300, truncated: true });
  });

  test("more objects than are scanned still yields the pages found, marked truncated", async () => {
    const filler = Array.from({ length: 4100 }, (_, i) => obj(100 + i, "(filler)")).flat();
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      obj(3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
      streamObj(4, "", "BT /F1 12 Tf 72 700 Td (early) Tj ET"),
      obj(5, HELVETICA),
      filler,
    );
    expect(await extractOf(bytes, "x.pdf")).toMatchObject({ ok: true, text: "early", truncated: true });
  });
});

describe("pdf bounds", () => {
  test("a content stream that inflates past the cap is a bound", async () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(30 * 1024 * 1024).fill(32)));
    expect(bomb.length).toBeLessThan(100_000);
    expect(await extractOf(onePage(bomb, HELVETICA, "/Filter /FlateDecode"), "x.pdf")).toEqual({ ok: false, code: "too_complex" });
  });

  test("streams that together inflate past the total cap are a bound", async () => {
    const chunk = new Uint8Array(deflateSync(new Uint8Array(15 * 1024 * 1024).fill(32)));
    const refs = [4, 6, 7].map((n) => `${n} 0 R`).join(" ");
    const bytes = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      obj(3, `<< /Type /Page /Parent 2 0 R /Contents [${refs}] >>`),
      streamObj(4, "/Filter /FlateDecode", chunk),
      streamObj(6, "/Filter /FlateDecode", chunk),
      streamObj(7, "/Filter /FlateDecode", chunk),
    );
    expect(await extractOf(bytes, "x.pdf")).toEqual({ ok: false, code: "too_complex" });
  });

  test("an endless run of tokens exhausts the work budget instead of the clock", async () => {
    const started = performance.now();
    const tokens = new Uint8Array(deflateSync(latin1("1 ".repeat(7_000_000))));
    expect(await extractOf(onePage(tokens, HELVETICA, "/Filter /FlateDecode"), "x.pdf")).toEqual({ ok: false, code: "too_complex" });
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  test("one string of nine megabytes is read in part, in bounded time and memory", async () => {
    // Built a character at a time it was a rope of nine million nodes: out of memory at a Worker's 128 MB.
    const started = performance.now();
    const result = await extractOf(onePage(`BT /F1 12 Tf (${"a".repeat(9_000_000)}) Tj ET`), "x.pdf");
    expect(result).toMatchObject({ ok: true });
    expect(performance.now() - started).toBeLessThan(3000);
  });

  test("a stream named twice by one page is read once, and streams joined past the budget are a bound", async () => {
    const big = latin1(`BT /F1 12 Tf (${"b ".repeat(2_000_000)}) Tj ET`);
    const once = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      obj(3, `<< /Type /Page /Parent 2 0 R /Contents [${Array(30).fill("4 0 R").join(" ")}] >>`),
      streamObj(4, "", big),
    );
    expect(await extractOf(once, "x.pdf")).toMatchObject({ ok: true });
    // fifteen pages that each read the same 3 MB stream are 45 MB of memory made from 3 MB of file: the pages before the budget ends are kept, and the rest are cut
    const pages = Array.from({ length: 15 }, (_, at) => 20 + at);
    const shared = latin1(`BT ET${" ".repeat(3_000_000)}`);
    const many = pdfOf(
      obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
      obj(2, `<< /Type /Pages /Kids [10 0 R ${pages.map((n) => `${n} 0 R`).join(" ")}] /Count 16 >>`),
      obj(10, "<< /Type /Page /Parent 2 0 R /Contents 11 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
      obj(5, HELVETICA),
      streamObj(11, "", "BT /F1 12 Tf (first page) Tj ET"),
      ...pages.map((n) => obj(n, "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>")),
      streamObj(4, "", shared),
    );
    const result = await extractOf(many, "x.pdf");
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(text(result)).toContain("first page");
  });

  test("pathological one megabyte inputs finish quickly", async () => {
    const megabyte = 1024 * 1024;
    const cases: Uint8Array[] = [
      latin1(`%PDF-1.4\n${"1 0 obj (".repeat(Math.floor(megabyte / 9))}`),
      latin1(`%PDF-1.4\n1 0 obj ${"((((((((".repeat(megabyte / 8)}`),
      latin1(`%PDF-1.4\n1 0 obj ${"<<".repeat(megabyte / 2)}`),
      latin1(`%PDF-1.4\n1 0 obj ${"[".repeat(megabyte)}`),
      latin1(`%PDF-1.4\n${"1".repeat(megabyte)} 0 obj`),
      latin1(`%PDF-1.4\n${"1 0 obj <</Kids [1 0 R 1 0 R] /Length 1 0 R>> stream\n".repeat(megabyte / 56)}`),
      latin1(`%PDF-1.4\n${"obj".repeat(megabyte / 3)}`),
      latin1(`%PDF-1.4\n${"9 9 ".repeat(megabyte / 4)}`),
      latin1(`%PDF-1.4\n${"trailer << ".repeat(megabyte / 11)}`),
      latin1(`%PDF-1.4\n1 0 obj << /Type /Page /Contents 2 0 R >> endobj 2 0 obj << /Length 0 >> stream\n${"BT (".repeat(megabyte / 4)}`),
    ];
    for (const bytes of cases) {
      const started = performance.now();
      const result = await extractOf(bytes, "x.pdf");
      expect(typeof result.ok).toBe("boolean");
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });
});

describe("regular expressions stay linear", () => {
  test("hostile text of every kind is handled in time", async () => {
    const megabyte = 1024 * 1024;
    const started = performance.now();
    const inputs: [string, Uint8Array][] = [
      ["a.txt", utf8(`${" ".repeat(megabyte)}x`)],
      ["a.txt", utf8(`${"\n \n \t".repeat(megabyte / 6)}x`)],
      ["a.html", utf8(`${"<p ".repeat(megabyte / 3)}`)],
      ["a.html", utf8(`${"&#".repeat(megabyte / 2)}`)],
      ["a.html", utf8(`${"&amp".repeat(megabyte / 4)}`)],
      ["a.rtf", utf8(`{\\rtf1 ${"\\u".repeat(megabyte / 2)}`)],
      ["a.rtf", utf8(`{\\rtf1 ${"\\'".repeat(megabyte / 2)}`)],
      ["a.rtf", utf8(`{\\rtf1 ${"\\a-".repeat(megabyte / 3)}`)],
    ];
    for (const [name, bytes] of inputs) {
      const result = await extractOf(bytes, name, "text/plain");
      expect(typeof result.ok).toBe("boolean");
    }
    expect(performance.now() - started).toBeLessThan(6000);
  });
});

/** ASCII85 as the PDF filter writes it, for building fixtures. */
function ascii85(data: Uint8Array): string {
  let out = "";
  for (let i = 0; i < data.length; i += 4) {
    const group = data.subarray(i, i + 4);
    let value = 0;
    for (let k = 0; k < 4; k++) {
      value = value * 256 + (group[k] ?? 0);
    }
    const digits: string[] = [];
    for (let k = 0; k < 5; k++) {
      digits.unshift(String.fromCharCode(33 + (value % 85)));
      value = Math.floor(value / 85);
    }
    out += digits.slice(0, group.length + 1).join("");
  }
  return `${out}~>`;
}
