import { describe, expect, test, vi } from "vitest";
import {
  ARTIFACT_ID,
  type ArtifactRef,
  artifactCursorOf,
  artifactPageProblem,
  artifactRefSchema,
  artifactTitle,
  checkArtifactBody,
  cutTitle,
  excerptOf,
  HTML_DOCUMENT_MINOR,
  isArtifactTitle,
  MAX_ARTIFACT_BODY_FRAME_BYTES,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_EXCERPT,
  MAX_ARTIFACT_PAGE,
  MAX_ARTIFACT_TITLE,
  PICTURE_MINOR,
  pictureExcerpt,
  readArtifactCursor,
  readPictureSize,
  shownRef,
  shownTitle,
} from "./artifacts.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { ARTIFACTS_MINOR, forMinor, frameMinor, MAX_FRAME_BYTES, type ServerFrame, serverFrameSchema } from "./frames.ts";

// biome-ignore lint/security/noSecrets: an example document id, not a secret
const ID = "k3J9x0Qm1uV2aB7cD4eF5g";

function ref(over: Partial<ArtifactRef> = {}): ArtifactRef {
  return {
    id: ID,
    kind: "document",
    format: "md",
    title: "Weekly report",
    version: 1,
    state: "ready",
    excerpt: "Six things happened.",
    bytes: 20,
    at: "2026-10-16T09:00:00.000Z",
    changedAt: "2026-10-16T09:04:12.000Z",
    kept: false,
    ...over,
  };
}

describe("a title", () => {
  test("is one line of at most 120 code points, with nothing left over white space", () => {
    expect(artifactTitle("  Weekly\n\treport   ")).toBe("Weekly report");
    expect(artifactTitle("\u{1F994}".repeat(200))).toBe(`${"\u{1F994}".repeat(119)}\u2026`);
    expect(artifactTitle(" \n\t")).toBeUndefined();
    expect(artifactTitle("a\uD800b")).toBe("a�b");
    expect(isArtifactTitle("Weekly report")).toBe(true);
    expect(["", " a", "a ", "a\nb", "a  b"].map(isArtifactTitle)).toEqual([false, false, false, false, false]);
  });
});

// biome-ignore lint/security/noSecrets: a family emoji, joined with zero width joiners
const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
// biome-ignore lint/security/noSecrets: a flag, two regional indicators
const FLAG = "\u{1F1E8}\u{1F1E6}";
// biome-ignore lint/security/noSecrets: a waving hand with a skin tone modifier
const WAVE = "\u{1F44B}\u{1F3FD}";
const ACCENT = "e\u0301";
// biome-ignore lint/security/noSecrets: Japanese with no space
const JAPANESE = "\u65e5\u672c\u8a9e";
const THAI = "\u0e2a\u0e27\u0e31\u0e2a\u0e14\u0e35\u0e04\u0e23\u0e31\u0e1a";

/**
 * An emoji family, a flag, a skin tone and a letter with a combining accent are each whole or absent in a cut title, wherever the cut falls: no half family,
 * no lone regional indicator, no bare joiner or modifier.
 */
function wholeLetters(cut: (title: string) => string): void {
  for (const unit of [FAMILY, FLAG, WAVE, ACCENT]) {
    for (let pad = 0; pad < [...unit].length + 1; pad++) {
      const cutTo = cut(`${"x".repeat(119 - pad)}${unit.repeat(10)}`);
      expect(cutTo.endsWith("\u2026")).toBe(true);
      expect([...cutTo].length).toBeLessThanOrEqual(MAX_ARTIFACT_TITLE);
      expect(cutTo.slice(0, -1).replace(/^x+/u, "").replaceAll(unit, "")).toBe("");
    }
  }
}

describe("a title that is too long", () => {
  const Prompt =
    "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and friendly, with a tiny scarf";

  test('is cut at a word with a closing ellipsis, never in the middle of one (the picture caption that read "cozy and frien")', () => {
    const title = artifactTitle(Prompt) ?? "";
    expect([...title].length).toBeLessThanOrEqual(MAX_ARTIFACT_TITLE);
    expect(title).toBe("A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and\u2026");
    expect(Prompt.startsWith(title.slice(0, -1))).toBe(true);
    expect(Prompt[title.length - 1]).toBe(" ");
  });

  test("is still a title: cutting it again changes nothing, and a title within the limit is returned as it is", () => {
    const title = artifactTitle(Prompt) ?? "";
    expect(isArtifactTitle(title)).toBe(true);
    expect(artifactTitle(title)).toBe(title);
    const exact = `${"word ".repeat(23)}words`.slice(0, 120);
    expect([...exact]).toHaveLength(120);
    expect(cutTitle(exact)).toBe(exact);
  });

  test("keeps the whole word that ends exactly at the room and drops hanging punctuation", () => {
    expect(cutTitle(`${"a".repeat(119)} bcd efg`)).toBe(`${"a".repeat(119)}\u2026`);
    expect(cutTitle(`${"a".repeat(118)} bcd efg`)).toBe(`${"a".repeat(118)}\u2026`);
    expect(cutTitle(`${"ab, ".repeat(40)}`.trim())).toBe(`${"ab, ".repeat(29)}ab\u2026`);
  });

  test("with no space to cut at still ends in an ellipsis, within the limit, and never inside a letter", () => {
    const check = (title: string, tail: RegExp) => {
      const cut = cutTitle(title);
      expect([...cut].length).toBeLessThanOrEqual(MAX_ARTIFACT_TITLE);
      expect(cut.endsWith("\u2026")).toBe(true);
      expect(isArtifactTitle(cut)).toBe(true);
      expect(cut.slice(0, -1)).toMatch(tail);
      return cut;
    };
    expect(check("x".repeat(200), /^x+$/)).toBe(`${"x".repeat(119)}\u2026`);
    // CJK and Thai: no space anywhere
    expect([...check(JAPANESE.repeat(60), /^[\u65e5\u672c\u8a9e]+$/)].length).toBeGreaterThan(100);
    check(THAI.repeat(30), /^[\u0e00-\u0e7f]+$/u);
    // a web address cuts at a part of it, not mid-word where a boundary is in reach
    check(`https://example.com/${"path/".repeat(40)}`, /path$/);
    wholeLetters(cutTitle);
  });

  test("is shown cut at a word with an ellipsis in the same way, when a title without spaces filled the limit", () => {
    const old = "x".repeat(120);
    expect(shownTitle(old)).toBe(`${"x".repeat(119)}\u2026`);
    const cjk = JAPANESE.repeat(40);
    expect(shownTitle(cjk).endsWith("\u2026")).toBe(true);
    expect([...shownTitle(cjk)].length).toBeLessThanOrEqual(120);
  });

  test("cuts on whole letters in a runtime with no Intl.Segmenter too (Hermes)", async () => {
    const segmenter = Reflect.get(Intl, "Segmenter");
    vi.resetModules();
    Object.defineProperty(Intl, "Segmenter", { value: undefined, configurable: true, writable: true });
    try {
      const bare = await import("./artifacts.ts?no-segmenter" as string);
      wholeLetters(bare.cutTitle);
      expect(bare.cutTitle("x".repeat(200))).toBe(`${"x".repeat(119)}\u2026`);
    } finally {
      Object.defineProperty(Intl, "Segmenter", { value: segmenter, configurable: true, writable: true });
    }
  });

  test("is shown cut at its last word when a stored title fills the limit (an earlier Sylo cut it on a code point)", () => {
    const old = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and frien";
    expect([...old]).toHaveLength(120);
    expect(shownTitle(old)).toBe("A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and\u2026");
    expect(shownTitle("Weekly report")).toBe("Weekly report");
    const clean = artifactTitle(Prompt) ?? "";
    expect(shownTitle(clean)).toBe(clean);
    expect(shownTitle(`${"x".repeat(119)}\u2026`)).toBe(`${"x".repeat(119)}\u2026`);
  });
});

describe("a reference as the app holds it", () => {
  const titled = (title: string) => ({ id: "a".repeat(22), title, version: 1 });
  test("has its title shown and nothing else changed; one that needs no change is the same object", () => {
    const old = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and frien";
    expect(shownRef(titled(old))).toEqual(titled(`${old.slice(0, -5).trimEnd()}\u2026`));
    const fine = titled("Weekly report");
    expect(shownRef(fine)).toBe(fine);
  });
  test("is a title the schema still accepts, and is the same again when shown twice", () => {
    const old = "word ".repeat(30).trim().slice(0, 120);
    expect([...old]).toHaveLength(120);
    const once = shownRef(titled(old));
    expect(isArtifactTitle(once.title)).toBe(true);
    expect(shownRef(once)).toBe(once);
  });
});

describe("a body", () => {
  test("turns every line break into a line feed and drops a byte order mark", () => {
    expect(checkArtifactBody("﻿a\r\nb\rc\n")).toEqual({ ok: true, text: "a\nb\nc\n", bytes: 6 });
  });

  test("refuses text that is not well-formed or holds a control character but the tab and the line feed", () => {
    expect(checkArtifactBody("a\uD800")).toEqual({ ok: false, code: "malformed" });
    for (const bad of ["a\u0000", "a\u0007", "a\u001b[0m", "a\u007f", "a\u0085"]) {
      expect(checkArtifactBody(bad), JSON.stringify(bad)).toEqual({ ok: false, code: "malformed" });
    }
    expect(checkArtifactBody("a\tb\n")).toMatchObject({ ok: true });
  });

  test("is at most 1 MiB, counted in bytes", () => {
    expect(checkArtifactBody("x".repeat(MAX_ARTIFACT_BYTES))).toMatchObject({ ok: true, bytes: MAX_ARTIFACT_BYTES });
    expect(checkArtifactBody("x".repeat(MAX_ARTIFACT_BYTES + 1))).toEqual({ ok: false, code: "too_large" });
    expect(checkArtifactBody("é".repeat(MAX_ARTIFACT_BYTES / 2))).toMatchObject({ ok: true });
    expect(checkArtifactBody("é".repeat(MAX_ARTIFACT_BYTES / 2 + 1))).toEqual({ ok: false, code: "too_large" });
  });
});

describe("an excerpt", () => {
  test("is the body's own Markdown when it is short, without blank lines at the start or white space at the end", () => {
    const body = "# Laptops 2026\n\n> **Short answer:** buy the *first* one.\n\n- [ ] [Link text](https://example.com) and `code`\n";
    expect(excerptOf(`\n \n${body}\n\n`)).toBe(body.trimEnd());
    expect(excerptOf("  indented\nline")).toBe("  indented\nline");
    expect(excerptOf("")).toBe("");
    expect(excerptOf(" \n\t\n")).toBe("");
  });

  test("is cut at the last block boundary that leaves 600 code points or fewer", () => {
    const first = `# Title\n\n${"a".repeat(300)}`;
    const second = "b".repeat(200);
    const third = "c".repeat(200);
    expect(excerptOf(`${first}\n\n${second}\n\n${third}\n\nmore`)).toBe(`${first}\n\n${second}`);
    // The block that ends exactly at the cap stays whole.
    const exact = "x".repeat(MAX_ARTIFACT_EXCERPT);
    expect(excerptOf(`${exact}\n\nnext`)).toBe(exact);
  });

  test("does not cut inside a code fence while a block boundary before it will do", () => {
    const fence = `\`\`\`js\n${"const a = 1;\n\n".repeat(60)}\`\`\``;
    expect(excerptOf(`Intro line\n\n${fence}\n\nafter`)).toBe("Intro line");
  });

  test("falls back to the last line, then the last space, then a code point", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index} ${"w".repeat(20)}`).join("\n");
    const byLine = excerptOf(lines);
    expect(lines.startsWith(byLine)).toBe(true);
    expect([...byLine].length).toBeLessThanOrEqual(MAX_ARTIFACT_EXCERPT);
    expect(byLine.endsWith("w")).toBe(true);
    const words = Array.from({ length: 200 }, () => "word").join(" ");
    expect(excerptOf(words).endsWith("word")).toBe(true);
    expect([...excerptOf(words)].length).toBeLessThanOrEqual(MAX_ARTIFACT_EXCERPT);
    const emoji = excerptOf("\u{1F994}".repeat(1000));
    expect([...emoji]).toHaveLength(MAX_ARTIFACT_EXCERPT);
    expect(emoji.isWellFormed()).toBe(true);
  });
});

describe("a reference", () => {
  test("reads what it writes and holds no member besides its own", () => {
    expect(artifactRefSchema.safeParse(ref()).success).toBe(true);
    expect(artifactRefSchema.safeParse({ ...ref(), text: "Body" }).success).toBe(false);
    expect(ARTIFACT_ID.test(ID)).toBe(true);
    expect(ARTIFACT_ID.test(`${ID}A`)).toBe(false);
  });

  test("lists newest change first and none twice", () => {
    // biome-ignore lint/security/noSecrets: an example document id, not a secret
    const older = ref({ id: "Zm9vYmFyYmF6cXV4MTIzNA", changedAt: "2026-10-16T08:00:00.000Z" });
    expect(artifactPageProblem([ref(), older])).toBeUndefined();
    expect(artifactPageProblem([older, ref()])).toBeDefined();
    expect(artifactPageProblem([ref(), ref()])).toBeDefined();
  });

  test("continues a list from a cursor that only the server's own writing reads back", () => {
    const cursor = artifactCursorOf(Date.UTC(2026, 9, 16, 9), ID);
    expect(readArtifactCursor(cursor)).toEqual({ changedAt: Date.UTC(2026, 9, 16, 9), id: ID });
    for (const bad of ["", "abc", `!.${ID}`, `${"z".repeat(13)}.${ID}`, "a b.c"]) {
      expect(readArtifactCursor(bad), bad).toBeUndefined();
    }
  });
});

describe("the frames at their widest", () => {
  const body = (text: string, bytes = new TextEncoder().encode(text).byteLength): ServerFrame => ({
    type: "artifact_body",
    requestId: "r".repeat(64),
    id: ID,
    version: 2_000_000_000,
    format: "md",
    text,
    bytes,
  });

  test("a body of 1 MiB of quotes, backslashes and line feeds is within the body frame's limit, and reads back whole", () => {
    for (const piece of ['"', "\\", "\n", "\t"]) {
      const text = piece.repeat(MAX_ARTIFACT_BYTES);
      const written = encodeServerFrame(body(text), ARTIFACTS_MINOR);
      expect(new TextEncoder().encode(written).byteLength, JSON.stringify(piece)).toBeLessThanOrEqual(MAX_ARTIFACT_BODY_FRAME_BYTES);
      expect(new TextEncoder().encode(written).byteLength).toBeGreaterThan(2 * MAX_ARTIFACT_BYTES);
      expect(decodeServerFrame(written)).toEqual({ ok: true, frame: body(text) });
    }
  });

  test("a body of 1 MiB written with an escape for every code point is the widest JSON can make it, and is still refused only past the limit", () => {
    const text = "\u{1F994}".repeat(MAX_ARTIFACT_BYTES / 4);
    const frame = body(text);
    const escaped = JSON.stringify({ v: 1, ...frame }).replace(/[\u{10000}-\u{10FFFF}]/gu, (each) => {
      const unit = (offset: number): string => `\\u${(each.charCodeAt(offset) + 0x10000).toString(16).slice(1)}`;
      return `${unit(0)}${unit(1)}`;
    });
    // A sender never writes it so, and a receiver's limit leaves it out: it is refused as too long.
    expect(decodeServerFrame(escaped)).toMatchObject({ ok: false, code: "frame_too_large" });
  });

  test("a body one byte past the cap is not a frame, and a page of 30 widest references fits the usual limit", () => {
    expect(decodeServerFrame(encodeServerFrame(body("x"), ARTIFACTS_MINOR)).ok).toBe(true);
    expect(() => encodeServerFrame(body("x", MAX_ARTIFACT_BYTES + 1), ARTIFACTS_MINOR)).toThrow();
    const wide = (index: number): ArtifactRef =>
      ref({
        id: `${String(index).padStart(2, "0")}${"x".repeat(20)}`,
        title: "\u{1F994}".repeat(120),
        excerpt: "\u{1F994}".repeat(MAX_ARTIFACT_EXCERPT),
        runId: "r".repeat(64),
        thread: "t".repeat(64),
        seq: 2_000_000_000,
        changedAt: `2026-10-16T09:00:${String(59 - (index % 60)).padStart(2, "0")}.000Z`,
      });
    const page: ServerFrame = {
      type: "artifacts_page",
      requestId: "r".repeat(64),
      artifacts: Array.from({ length: MAX_ARTIFACT_PAGE }, (_, index) => wide(index)),
      next: "n".repeat(80),
    };
    const written = encodeServerFrame(page, ARTIFACTS_MINOR);
    expect(new TextEncoder().encode(written).byteLength).toBeLessThan(MAX_FRAME_BYTES);
    expect(decodeServerFrame(written)).toEqual({ ok: true, frame: page });
  });
});

describe("pictures in the library (rules 910 to 914)", () => {
  const picture = (over: Partial<ArtifactRef> = {}): ArtifactRef =>
    ref({ kind: "picture", format: "webp", title: "A hedgehog", excerpt: "1024x768", bytes: 9000, ...over });

  test("a picture is webp and a document is md, and no other pairing is a reference", () => {
    expect(artifactRefSchema.safeParse(picture()).success).toBe(true);
    expect(artifactRefSchema.safeParse(picture({ format: "md" })).success).toBe(false);
    expect(artifactRefSchema.safeParse(ref({ format: "webp" })).success).toBe(false);
    expect(artifactRefSchema.safeParse(ref({ kind: "sheet" as never })).success).toBe(false);
  });

  test("its excerpt is its size, read back and nothing else", () => {
    expect(pictureExcerpt(1024, 768)).toBe("1024x768");
    expect(readPictureSize("1024x768")).toEqual({ width: 1024, height: 768 });
    for (const text of ["", "1024", "0x10", "10x0", "1024 x 768", "100000x10", "axb", "1024x768\n"]) {
      expect(readPictureSize(text)).toBeUndefined();
    }
  });

  test("goes to a connection of the picture minor, and to an older one as nothing: not in a message's cards, not in a page of the library", () => {
    const message = {
      type: "message",
      seq: 4,
      at: 1,
      from: "sylo",
      text: "Here.",
      messageId: "m4",
      artifacts: [picture({ id: "a".repeat(22) }), ref()],
    } as ServerFrame;
    expect(forMinor(message, PICTURE_MINOR)).toBe(message);
    expect(forMinor(message, PICTURE_MINOR - 1)).toMatchObject({ artifacts: [expect.objectContaining({ kind: "document" })] });
    const only = { ...message, artifacts: [picture()] } as ServerFrame;
    expect(forMinor(only, PICTURE_MINOR - 1)).not.toHaveProperty("artifacts");
    const page = { type: "artifacts_page", requestId: "r", artifacts: [picture({ id: "b".repeat(22) }), ref()] } as ServerFrame;
    expect(forMinor(page, PICTURE_MINOR - 1)).toMatchObject({ artifacts: [expect.objectContaining({ kind: "document" })] });
    expect(forMinor(page, PICTURE_MINOR)).toBe(page);
  });

  test("an artifact frame of a picture needs the picture minor; a document's needs no more than before", () => {
    expect(frameMinor({ type: "artifact", artifact: picture() } as ServerFrame)).toBe(PICTURE_MINOR);
    expect(frameMinor({ type: "artifact", artifact: ref() } as ServerFrame)).toBe(ARTIFACTS_MINOR);
  });

  test("the body of a picture is whole with its format, and still one frame", () => {
    const body = { type: "artifact_body", requestId: "r", id: ID, version: 1, format: "webp", text: btoa("bytes"), bytes: 8 } as ServerFrame;
    expect(decodeServerFrame(encodeServerFrame(body, PICTURE_MINOR)).ok).toBe(true);
  });
});

describe("a document that is a web page (rules 985 and 986)", () => {
  const page = (over: Partial<ArtifactRef> = {}) => ref({ format: "html", title: "hello.html", excerpt: "<!doctype html>\n<h1>Hello</h1>", ...over });

  test("is a document of the format html, and never a picture", () => {
    expect(artifactRefSchema.safeParse(page()).success).toBe(true);
    expect(artifactRefSchema.safeParse(ref({ kind: "picture", format: "html" })).success).toBe(false);
  });

  test("goes to a connection of its minor as a page, and to an older one as Markdown, its source as its text: nothing is left out", () => {
    const message = {
      type: "message",
      seq: 4,
      at: 1,
      from: "sylo",
      text: "Here.",
      messageId: "m4",
      artifacts: [page(), ref({ id: "a".repeat(22) })],
    } as ServerFrame;
    expect(forMinor(message, HTML_DOCUMENT_MINOR)).toBe(message);
    expect(forMinor(message, HTML_DOCUMENT_MINOR - 1)).toMatchObject({
      artifacts: [expect.objectContaining({ id: ID, format: "md", excerpt: page().excerpt }), expect.objectContaining({ format: "md" })],
    });
    const library = { type: "artifacts_page", requestId: "r", artifacts: [page()] } as ServerFrame;
    expect(forMinor(library, HTML_DOCUMENT_MINOR - 1)).toMatchObject({ artifacts: [expect.objectContaining({ format: "md" })] });
    expect(forMinor({ type: "artifact", artifact: page() } as ServerFrame, HTML_DOCUMENT_MINOR - 1)).toMatchObject({ artifact: { format: "md" } });
    const body = { type: "artifact_body", requestId: "r", id: ID, version: 1, format: "html", text: "<p>Hi</p>", bytes: 9 } as ServerFrame;
    expect(forMinor(body, HTML_DOCUMENT_MINOR)).toBe(body);
    expect(forMinor(body, HTML_DOCUMENT_MINOR - 1)).toMatchObject({ format: "md", text: "<p>Hi</p>" });
  });
  test("goes to an older connection as Markdown in every frame that carries a reference, found from the schema and not from a list", () => {
    // Every frame whose schema holds a reference anywhere: a frame that comes to carry one fails here until it has a sample below.
    const carrying = framesHolding(serverFrameSchema, artifactRefSchema);
    const samples: Record<string, ServerFrame> = {
      message: { type: "message", seq: 4, at: 1, from: "sylo", text: "Here.", messageId: "m4", artifacts: [page()] } as ServerFrame,
      messages_page: {
        type: "messages_page",
        requestId: "r",
        messages: [{ seq: 4, at: 1, from: "sylo", text: "Here.", messageId: "m4", artifacts: [page()] }],
        found: true,
        moreBefore: false,
        moreAfter: false,
      } as ServerFrame,
      artifacts_page: { type: "artifacts_page", requestId: "r", artifacts: [page()] } as ServerFrame,
      artifact: { type: "artifact", artifact: page() } as ServerFrame,
      artifact_result: { type: "artifact_result", opId: "o", outcome: "done", artifact: page() } as ServerFrame,
      // a list of Trash names the documents in it (capability `doc_trash`)
      files_page: { type: "files_page", requestId: "r", files: [], docs: [{ ...page(), trashed: 5 }] } as ServerFrame,
    };
    expect([...carrying].sort()).toEqual(Object.keys(samples).sort());
    for (const [type, frame] of Object.entries(samples)) {
      expect(JSON.stringify(frame), type).toContain('"format":"html"');
      expect(forMinor(frame, HTML_DOCUMENT_MINOR), type).toBe(frame);
      const old = JSON.stringify(forMinor(frame, HTML_DOCUMENT_MINOR - 1));
      expect(old, type).not.toContain('"format":"html"');
      expect(old, type).toContain(`"excerpt":${JSON.stringify(page().excerpt)}`);
    }
  });
});

// biome-ignore lint/style/useNamingConvention: zod's own member
type Walkable = { readonly _zod?: { readonly def?: Record<string, unknown> } };

/** The `type` of every server frame whose schema holds `target` anywhere inside it. */
function framesHolding(union: unknown, target: unknown): Set<string> {
  const found = new Set<string>();
  const options = ((union as Walkable)._zod?.def?.options ?? []) as unknown[];
  for (const option of options) {
    if (holds(option, target, new Set())) {
      for (const type of literalTypes(option, new Set())) {
        found.add(type);
      }
    }
  }
  return found;
}

function partsOf(schema: object): unknown[] {
  const def = (schema as Walkable)._zod?.def;
  if (def === undefined) {
    return Array.isArray(schema) ? schema : Object.values(schema);
  }
  const parts: unknown[] = Object.values(def);
  if (typeof def.getter === "function") {
    parts.push((def.getter as () => unknown)());
  }
  return parts;
}

function holds(schema: unknown, target: unknown, seen: Set<unknown>): boolean {
  if (schema === target) {
    return true;
  }
  if (schema === null || typeof schema !== "object" || seen.has(schema)) {
    return false;
  }
  seen.add(schema);
  return partsOf(schema).some((part) => typeof part === "object" && part !== null && holds(part, target, seen));
}

/** The `type` literals a frame's schema (an object, or a union of objects) can carry. */
function literalTypes(schema: unknown, seen: Set<unknown>): string[] {
  const def = (schema as Walkable)._zod?.def;
  if (def === undefined || seen.has(schema)) {
    return [];
  }
  seen.add(schema);
  const shape = def.shape as Record<string, Walkable> | undefined;
  const values = shape?.type?._zod?.def?.values as unknown[] | undefined;
  if (values) {
    return values.filter((value): value is string => typeof value === "string");
  }
  const inner = [def.options, def.in, def.innerType, def.schema].flat().filter(Boolean);
  return inner.flatMap((part) => literalTypes(part, seen));
}
