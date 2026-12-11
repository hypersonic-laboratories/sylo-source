// What a tile may be drawn from: decided from the item alone, never by a read, and never trusting a name for what a decoder is given.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { itemFromDocument, itemFromFile } from "../stored";
import { THUMB_RENDERER } from "./host";
import { askKey, HTML_MAX_BYTES, IMAGE_MAX_BYTES, imageMime, TEXT_KEEP, textHead, thumbKey, thumbSpec } from "./spec";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const file = (over: Partial<FileRef> = {}): FileRef =>
  ({
    id: "FFFFFFFFFFFFFFFFFFFFFF",
    name: "page.html",
    media: "text/html",
    size: 2000,
    path: undefined,
    sha256: "h1",
    at: "2026-11-02T10:00:00.000Z",
    source: { kind: "output" },
    ...over,
  }) as unknown as FileRef;

const doc = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id: "BBBBBBBBBBBBBBBBBBBBBB",
  kind: "document",
  format: "html",
  title: "Landing",
  version: 1,
  state: "ready",
  excerpt: "<!doctype html><html><body><h1>Hi</h1>",
  bytes: 2000,
  at: "2026-11-02T10:00:00.000Z",
  changedAt: "2026-11-02T10:00:00.000Z",
  kept: false,
  ...over,
});

describe("pictures, videos and PDFs a device decodes (change drive_media)", () => {
  const from = { fromBytes: true };

  it("gives a 6 MB JPEG, a HEIC, an MP4 and a PDF each a spec where the platform makes them from bytes", () => {
    expect(thumbSpec(itemFromFile(file({ name: "big.jpg", media: "image/jpeg", size: 6_000_000 })), from)).toMatchObject({
      how: "photo",
      mime: "image/jpeg",
      bytes: 6_000_000,
    });
    expect(thumbSpec(itemFromFile(file({ name: "IMG_1.HEIC", media: "image/heic", size: 2_000 })), from)?.how).toBe("photo");
    expect(thumbSpec(itemFromFile(file({ name: "clip.mp4", media: "video/mp4", size: 9_000_000 })), from)).toMatchObject({ how: "video", mime: "video/mp4" });
    expect(thumbSpec(itemFromFile(file({ name: "lease.pdf", media: "application/pdf", size: 400_000 })), from)?.how).toBe("pdf");
  });

  it("keeps the small picture the thumbnailer draws as it was", () => {
    expect(thumbSpec(itemFromFile(file({ name: "shot.png", media: "image/png", size: 100_000 })), from)?.how).toBe("image");
  });

  it("gives none past the file limit, and none where only a path would make them (a phone: at upload, not from the Drive)", () => {
    expect(thumbSpec(itemFromFile(file({ name: "clip.mp4", media: "video/mp4", size: 11_000_000 })), from)).toBeUndefined();
    for (const [name, media] of [
      ["big.jpg", "image/jpeg"],
      ["clip.mp4", "video/mp4"],
      ["lease.pdf", "application/pdf"],
    ] as const) {
      expect(thumbSpec(itemFromFile(file({ name, media, size: 3_000_000 })), { fromBytes: false })).toBeUndefined();
    }
  });
});

describe("what gets a thumbnail", () => {
  it("a page file is rendered, a page document is rendered, a Markdown document keeps its designed face", () => {
    expect(thumbSpec(itemFromFile(file()))).toMatchObject({ how: "html", from: { kind: "file", id: "FFFFFFFFFFFFFFFFFFFFFF" }, sha256: "h1" });
    expect(thumbSpec(itemFromDocument(doc()))).toMatchObject({ how: "html", from: { kind: "document", id: "BBBBBBBBBBBBBBBBBBBBBB" } });
    expect(thumbSpec(itemFromDocument(doc({ format: "md", title: "Trip", excerpt: "# Lisbon\n\nFour nights" })))).toBeUndefined();
  });

  it("an HTML fragment note is a page too", () => {
    expect(thumbSpec(itemFromDocument(doc({ format: "md", title: "legacy.html", excerpt: "<h1>Hello</h1><p>a note</p>", bytes: 30 })))?.how).toBe("html");
  });

  it("an SVG is drawn as an image, a raster picture as itself, by its name (the media type is only a guess)", () => {
    expect(thumbSpec(itemFromFile(file({ name: "logo.svg", media: "text/xml" })))?.how).toBe("svg");
    expect(thumbSpec(itemFromFile(file({ name: "shot.png", media: "application/octet-stream" })))?.how).toBe("image");
    expect(thumbSpec(itemFromFile(file({ name: "x", media: "image/webp" })))?.how).toBe("image");
  });

  it("an SVG saved as a document is drawn as an image, named for what it is, from its words", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h4v4z"/></svg>';
    for (const title of ["logo.svg", "Logo"]) {
      const item = itemFromDocument(doc({ format: "md", title, excerpt: svg, bytes: 90 }));
      expect(thumbSpec(item), title).toMatchObject({ how: "svg", from: { kind: "document", id: "BBBBBBBBBBBBBBBBBBBBBB" } });
    }
    // a name alone does not make Markdown a drawing
    expect(thumbSpec(itemFromDocument(doc({ format: "md", title: "logo.svg", excerpt: "# A logo\n\nA leaf" })))).toBeUndefined();
  });

  it("CSV, JSON, text and Markdown files show their first lines", () => {
    for (const name of ["a.csv", "a.json", "a.txt", "a.md"])
      expect(thumbSpec(itemFromFile(file({ name, media: "application/octet-stream" })))?.how, name).toBe("text");
  });

  it("a PDF, an unknown file, a HEIC, a waiting file and what is too large keep their designed face", () => {
    expect(thumbSpec(itemFromFile(file({ name: "a.pdf", media: "application/pdf" })))).toBeUndefined();
    expect(thumbSpec(itemFromFile(file({ name: "a.zip", media: "application/zip" })))).toBeUndefined();
    expect(thumbSpec(itemFromFile(file({ name: "a.heic", media: "image/heic" })))).toBeUndefined();
    expect(thumbSpec(itemFromFile(file({ waiting: true } as Partial<FileRef>)))).toBeUndefined();
    expect(thumbSpec(itemFromFile(file({ size: HTML_MAX_BYTES + 1 })))).toBeUndefined();
    expect(thumbSpec(itemFromFile(file({ name: "big.png", media: "image/png", size: IMAGE_MAX_BYTES + 1 })))).toBeUndefined();
    expect(thumbSpec(itemFromFile(file({ name: "big.svg", media: "image/svg+xml", size: 600_000 })))).toBeUndefined();
  });
});

describe("when a tile asks for its thumbnail again", () => {
  it("does so when the reference of a thumbnail put after the upload arrives, though the file is the same", () => {
    const bare = itemFromFile(file({ name: "clip.mp4", media: "video/mp4" }));
    const told = itemFromFile(file({ name: "clip.mp4", media: "video/mp4", thumb: { of: "h1", r: 4, kind: "image", size: 900 } } as Partial<FileRef>));
    expect(thumbKey(told)).toBe(thumbKey(bare));
    expect(askKey(told)).not.toBe(askKey(bare));
    expect(askKey(told)).toBe(
      askKey(itemFromFile(file({ name: "clip.mp4", media: "video/mp4", thumb: { of: "h1", r: 4, kind: "image", size: 900 } } as Partial<FileRef>))),
    );
  });
});

describe("what a thumbnail was made from", () => {
  it("changes with the file's content, so an edited page is drawn again", () => {
    const a = itemFromFile(file({ sha256: "h1" }));
    expect(thumbKey(a)).toBe(thumbKey(itemFromFile(file({ sha256: "h1" }))));
    expect(thumbKey(a)).not.toBe(thumbKey(itemFromFile(file({ sha256: "h2" }))));
    // a document is named by its version, not by when it changed or how big it is
    expect(thumbKey(itemFromDocument(doc()))).toBe(thumbKey(itemFromDocument(doc())));
    expect(thumbKey(itemFromDocument(doc()))).not.toBe(thumbKey(itemFromDocument(doc({ version: 2 }))));
    expect(thumbKey(itemFromDocument(doc()))).toBe(thumbKey(itemFromDocument(doc({ changedAt: "2026-11-03T10:00:00.000Z" }))));
  });

  it("changes with how it is made, so the same bytes read as another kind are made again", () => {
    const asPage = itemFromFile(file({ name: "mark.html", media: "text/html", sha256: "h1" }));
    const asDrawing = itemFromFile(file({ name: "mark.svg", media: "image/svg+xml", sha256: "h1" }));
    expect(thumbSpec(asPage)?.how).toBe("html");
    expect(thumbSpec(asDrawing)?.how).toBe("svg");
    expect(thumbKey(asPage)).not.toBe(thumbKey(asDrawing));
  });

  it("names the renderer that drew it for a page, a drawing and a picture alike, and not for a text file (its head is not drawn)", () => {
    expect(thumbKey(itemFromFile(file()))).toContain(`|r${THUMB_RENDERER}`);
    expect(thumbKey(itemFromFile(file({ name: "a.png", media: "image/png" })))).toContain(`|r${THUMB_RENDERER}`);
    expect(thumbKey(itemFromFile(file({ name: "a.svg", media: "image/svg+xml" })))).toContain(`|r${THUMB_RENDERER}`);
    expect(thumbKey(itemFromFile(file({ name: "a.csv", media: "text/csv" })))).not.toMatch(/\|r\d/u);
  });
});

describe("imageMime", () => {
  const bytes = (...b: number[]) => new Uint8Array([...b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  it("reads the picture type from the signature, never from a name", () => {
    expect(imageMime(bytes(0x89, 0x50, 0x4e, 0x47))).toBe("image/png");
    expect(imageMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(imageMime(bytes(0x47, 0x49, 0x46, 0x38))).toBe("image/gif");
    expect(imageMime(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(imageMime(new TextEncoder().encode("\0\0\0\x1cftypavif\0\0\0\0"))).toBe("image/avif");
    expect(imageMime(bytes(0x42, 0x4d))).toBe("image/bmp");
  });
  it("hands a decoder nothing that is not a picture: HTML, SVG, an executable", () => {
    expect(imageMime(new TextEncoder().encode("<html><script>alert(1)</script>"))).toBeUndefined();
    expect(imageMime(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeUndefined();
    expect(imageMime(bytes(0x4d, 0x5a))).toBeUndefined();
    expect(imageMime(new Uint8Array())).toBeUndefined();
  });
});

describe("textHead", () => {
  it("keeps a short file whole and cuts a long one on a line", () => {
    expect(textHead(new TextEncoder().encode("a,b\n1,2\n"))).toBe("a,b\n1,2");
    const long = `${"row,of,data\n".repeat(200)}`;
    const head = textHead(new TextEncoder().encode(long)) ?? "";
    expect(Array.from(head).length).toBeLessThanOrEqual(TEXT_KEEP);
    expect(head.endsWith("row,of,data")).toBe(true);
  });
  it("shows nothing of a binary file", () => {
    expect(textHead(new Uint8Array([0x50, 0x4b, 0, 3, 4, 5]))).toBeUndefined();
  });
});
