// A picture a person attaches, made the one a Sylo keeps (client protocol, rule 553): the sniff, the engine's size, one or two encodes within the
// byte limit, the thumbnail, the budget asked before each transform, and an engine that fails refusing the picture and never throwing.
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import { THUMB_MAX_BYTES, thumbBytesProblem } from "@sylo/protocol/client/library-thumbs";
import { describe, expect, it } from "vitest";
import {
  checkAttachmentImage,
  FIRST_COVER,
  FIRST_KEPT,
  FIRST_LOOK,
  LOOK_BYTES,
  makeAttachmentImage,
  makeCoverImage,
  makeLookImage,
  SECOND_COVER,
  SECOND_KEPT,
  SECOND_LOOK,
  THUMB,
} from "./attachment-image.ts";
import type { ImageEngine, ImageInfo } from "./feed-image-check.ts";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

function join(...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array {
  const arrays = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const out = new Uint8Array(arrays.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of arrays) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const le32 = (value: number): Uint8Array => Uint8Array.of(value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255);
const chunk = (fourcc: string, data: Uint8Array): Uint8Array => join(text(fourcc), le32(data.length), data, data.length % 2 === 1 ? [0] : []);
const riff = (...chunks: readonly Uint8Array[]): Uint8Array => {
  const body = join(...chunks);
  return join(text("RIFF"), le32(4 + body.length), text("WEBP"), body);
};
// A lossy WebP of 832 by 480 pixels, `size` bytes of picture.
const webp = (size = 2000): Uint8Array => riff(chunk("VP8 ", join([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x40, 0x03, 0xe0, 0x01], new Uint8Array(size - 10))));
const JPEG = join([0xff, 0xd8, 0xff, 0xe0], new Uint8Array(4092));
const allow = (): boolean => true;

interface Script {
  readonly info?: ImageInfo | Error;
  readonly answers?: readonly (Uint8Array | Error)[];
}

function engine(script: Script = {}): ImageEngine & { readonly asked: { width: number; height?: number | undefined; quality: number }[] } {
  const asked: { width: number; height?: number | undefined; quality: number }[] = [];
  return {
    asked,
    async info() {
      const info = script.info ?? { format: "image/jpeg", width: 4000, height: 3000 };
      if (info instanceof Error) {
        throw info;
      }
      return info;
    },
    async transform(_bytes, box) {
      asked.push(box);
      const answer = script.answers?.[asked.length - 1] ?? webp();
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
}

describe("what may go to the engine", () => {
  it("takes a picture by its first bytes, and nothing empty, over the file limit, or opening as markup", () => {
    expect(checkAttachmentImage(JPEG)).toBe("image/jpeg");
    expect(checkAttachmentImage(new Uint8Array(0))).toBeUndefined();
    expect(checkAttachmentImage(join(JPEG, new Uint8Array(ATTACH_LIMITS.perFileBytes)))).toBeUndefined();
    expect(checkAttachmentImage(text("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBeUndefined();
    expect(checkAttachmentImage(text("not a picture at all"))).toBeUndefined();
  });
});

describe("the picture that is kept", () => {
  it("is one encode at 1568 pixels and quality 80, then a 256 pixel thumbnail, each charged first", async () => {
    const eng = engine();
    let charged = 0;
    const made = await makeAttachmentImage(JPEG, eng, {
      charge: () => {
        charged += 1;
        return true;
      },
    });
    expect(made).toMatchObject({ ok: true, w: 832, h: 480, transforms: 2 });
    expect(eng.asked).toEqual([FIRST_KEPT, THUMB]);
    expect(charged).toBe(2);
    expect(FIRST_KEPT).toMatchObject({ width: 1568, height: 1568 });
    expect(THUMB).toMatchObject({ width: 256, height: 256 });
  });

  it("is encoded again at 1280 pixels and quality 70 when the first is over 512 KiB, for three charged transforms", async () => {
    const eng = engine({ answers: [webp(ATTACH_LIMITS.keptBytes + 5000), webp(3000), webp(900)] });
    let charged = 0;
    const made = await makeAttachmentImage(JPEG, eng, { charge: () => ++charged > 0 });
    expect(made).toMatchObject({ ok: true, transforms: 3 });
    expect(eng.asked).toEqual([FIRST_KEPT, SECOND_KEPT, THUMB]);
    expect(charged).toBe(3);
  });

  it("is too_big when the second encode is still over 512 KiB", async () => {
    const over = webp(ATTACH_LIMITS.keptBytes + 5000);
    const made = await makeAttachmentImage(JPEG, engine({ answers: [over, over] }), { charge: allow });
    expect(made).toEqual({ ok: false, code: "too_big", transforms: 2 });
  });

  it("is refused as budget the moment the day has no room, before that transform is made", async () => {
    const eng = engine();
    let calls = 0;
    const made = await makeAttachmentImage(JPEG, eng, { charge: () => ++calls <= 1 });
    // the first encode was paid for, the thumbnail was not
    expect(made).toEqual({ ok: false, code: "budget", transforms: 1 });
    expect(eng.asked).toEqual([FIRST_KEPT]);
    const none = engine();
    expect(await makeAttachmentImage(JPEG, none, { charge: () => false })).toEqual({ ok: false, code: "budget", transforms: 0 });
    expect(none.asked).toEqual([]);
  });

  it("keeps no metadata: an answer with EXIF and XMP chunks is written again without them", async () => {
    const dirty = riff(
      chunk("VP8X", Uint8Array.of(0x08 | 0x04, 0, 0, 0, 0x3f, 0x03, 0, 0xdf, 0x01, 0)),
      chunk("VP8 ", join([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x40, 0x03, 0xe0, 0x01], new Uint8Array(1000))),
      // biome-ignore lint/security/noSecrets: a GPS tag stand-in for a test, not a secret.
      chunk("EXIF", text("Exif\0\0GPSLatitudeRef=N 51.5007")),
    );
    const made = await makeAttachmentImage(JPEG, engine({ answers: [dirty, dirty] }), { charge: allow });
    expect(made.ok).toBe(true);
    if (made.ok) {
      expect(new TextDecoder("latin1").decode(made.main)).not.toContain("GPS");
      expect(new TextDecoder("latin1").decode(made.thumb)).not.toContain("GPS");
    }
  });
});

describe("a picture the engine can't make", () => {
  it("is unreadable when the engine can't measure it, or finds another type than the bytes show, or a size past 40 megapixels", async () => {
    expect(await makeAttachmentImage(JPEG, engine({ info: new Error("no") }), { charge: allow })).toEqual({ ok: false, code: "unreadable", transforms: 0 });
    expect(await makeAttachmentImage(JPEG, engine({ info: { format: "image/png", width: 10, height: 10 } }), { charge: allow })).toMatchObject({
      ok: false,
      code: "unreadable",
    });
    expect(await makeAttachmentImage(JPEG, engine({ info: { format: "image/jpeg", width: 8001, height: 5000 } }), { charge: allow })).toMatchObject({
      ok: false,
      code: "unreadable",
    });
  });

  it("is unreadable when a transform fails or answers what is not a still WebP, and never throws", async () => {
    expect(await makeAttachmentImage(JPEG, engine({ answers: [new Error("down")] }), { charge: allow })).toEqual({
      ok: false,
      code: "unreadable",
      transforms: 1,
    });
    expect(await makeAttachmentImage(JPEG, engine({ answers: [JPEG] }), { charge: allow })).toMatchObject({ ok: false, code: "unreadable" });
    expect(await makeAttachmentImage(JPEG, engine({ answers: [webp(), new Error("down")] }), { charge: allow })).toEqual({
      ok: false,
      code: "unreadable",
      transforms: 2,
    });
  });

  it("is not_allowed_type for bytes that aren't a picture, with the engine never asked", async () => {
    const eng = engine();
    expect(await makeAttachmentImage(text("hello"), eng, { charge: allow })).toEqual({ ok: false, code: "not_allowed_type", transforms: 0 });
    expect(eng.asked).toEqual([]);
  });

  it("is unreadable when the engine takes longer than the call limit", async () => {
    const slow: ImageEngine = { info: () => new Promise(() => undefined), transform: () => new Promise(() => undefined) };
    expect(await makeAttachmentImage(JPEG, slow, { charge: allow, callMs: 20 })).toEqual({ ok: false, code: "unreadable", transforms: 0 });
  });
});

describe("the picture of a file the model is shown", () => {
  it("is one encode at 1280 pixels, charged first, within the browser look's 150,000 bytes, with no thumbnail", async () => {
    const eng = engine();
    let charged = 0;
    const made = await makeLookImage(JPEG, eng, {
      charge: () => {
        charged += 1;
        return true;
      },
    });
    expect(LOOK_BYTES).toBe(150_000);
    expect(made).toMatchObject({ ok: true, w: 832, h: 480, transforms: 1 });
    expect(eng.asked).toEqual([FIRST_LOOK]);
    expect(charged).toBe(1);
  });

  it("is encoded once more, smaller and coarser, when the first is over the bytes, and refused as too big when the second is too", async () => {
    const twice = engine({ answers: [webp(LOOK_BYTES + 10), webp(3000)] });
    expect(await makeLookImage(JPEG, twice, { charge: allow })).toMatchObject({ ok: true, transforms: 2 });
    expect(twice.asked).toEqual([FIRST_LOOK, SECOND_LOOK]);
    const never = engine({ answers: [webp(LOOK_BYTES + 10), webp(LOOK_BYTES + 10)] });
    expect(await makeLookImage(JPEG, never, { charge: allow })).toEqual({ ok: false, code: "too_big", transforms: 2 });
  });

  it("sends the engine nothing that is not a picture by its first bytes, nor transforms what it measures as another type or over 40 megapixels", async () => {
    const eng = engine();
    expect(await makeLookImage(text("%PDF-1.7 a document"), eng, { charge: allow })).toEqual({ ok: false, code: "not_allowed_type", transforms: 0 });
    expect(await makeLookImage(JPEG, engine({ info: { format: "image/png", width: 10, height: 10 } }), { charge: allow })).toMatchObject({
      code: "unreadable",
    });
    const huge = engine({ info: { format: "image/jpeg", width: 10_000, height: 5_000 } });
    expect(await makeLookImage(JPEG, huge, { charge: allow })).toMatchObject({ ok: false, code: "too_big", transforms: 0 });
    expect(huge.asked).toEqual([]);
    expect(eng.asked).toEqual([]);
  });

  it("stops before a transform the day has no room for, and an engine that fails refuses it without throwing", async () => {
    const eng = engine();
    expect(await makeLookImage(JPEG, eng, { charge: () => false })).toEqual({ ok: false, code: "budget", transforms: 0 });
    expect(eng.asked).toEqual([]);
    expect(await makeLookImage(JPEG, engine({ answers: [new Error("down")] }), { charge: allow })).toEqual({ ok: false, code: "unreadable", transforms: 1 });
    expect(await makeLookImage(JPEG, engine({ info: new Error("down") }), { charge: allow })).toMatchObject({ ok: false, code: "unreadable" });
  });
});

describe("a song's cover", () => {
  // 512 by 512, `size` bytes of picture.
  const square = (size: number): Uint8Array =>
    riff(chunk("VP8 ", join([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x00, 0x02, 0x00, 0x02], new Uint8Array(size - 10))), chunk("EXIF", text("GPS 51.5")));
  const small = riff(chunk("VP8 ", join([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x40, 0x01, 0x40, 0x01], new Uint8Array(2000))));

  it("is made a picture a file's thumbnail may be, with no metadata, once more smaller when the first is over the bytes", async () => {
    const once = await makeCoverImage(JPEG, engine({ answers: [square(3000)] }), { charge: allow });
    expect(once).toMatchObject({ ok: true, w: 512, h: 512, transforms: 1 });
    expect(once.ok && thumbBytesProblem({ mime: "image/webp", bytes: once.data, w: once.w, h: once.h })).toBeUndefined();
    expect(once.ok && new TextDecoder("latin1").decode(once.data)).not.toContain("EXIF");
    const eng = engine({ answers: [square(THUMB_MAX_BYTES + 10), small] });
    expect(await makeCoverImage(JPEG, eng, { charge: allow })).toMatchObject({ ok: true, w: 320, h: 320, transforms: 2 });
    expect(eng.asked).toEqual([FIRST_COVER, SECOND_COVER]);
  });
});
