// The image engine: the adapter over the Images binding refuses an answer that was not transformed, the fake is deterministic, and a JPEG with a
// GPS position in its EXIF comes out of the whole pipeline with no metadata chunk in it.
import { processImage, webpChunks } from "@sylo/loop/feed-image-check";
import { describe, expect, it } from "vitest";
import { cloudflareImages, fakeImages, ImagesUnavailable, imagesFromEnv } from "./images.ts";
import { filler, GPS_WORDS, gif, ICC_WORDS, jpeg, latin1, png, text, XMP_WORDS } from "./test-images.ts";

const allow = () => true;
const fetched = (body: Uint8Array, contentType = "image/jpeg") => ({ status: 200, contentType, body, truncated: false });

describe("the metadata a photo carries", () => {
  it("is in the fake's encoding, as a careless encoder would leave it, and in none of what the pipeline stores", async () => {
    const photo = jpeg({ exif: true, xmp: true, icc: true });
    const engine = fakeImages();
    // The fixture really holds what a phone's photo holds.
    expect(latin1(photo)).toContain(GPS_WORDS);
    expect(latin1(photo)).toContain(XMP_WORDS);
    // The fake's encoder carried all of it across, so this test would fail if the filter did not strip it.
    const raw = await engine.transform(photo, { width: 1080, quality: 78 });
    expect(webpChunks(raw)).toEqual(["VP8X", "ICCP", "VP8 ", "EXIF", "XMP "]);
    expect(latin1(raw)).toContain(GPS_WORDS);
    expect(latin1(raw)).toContain("xmpmeta");
    expect(latin1(raw)).toContain(ICC_WORDS);

    const done = await processImage(fetched(photo), engine, { charge: allow });
    expect(done.ok).toBe(true);
    if (!done.ok) {
      return;
    }
    expect(webpChunks(done.bytes)).toEqual(["VP8X", "VP8 "]);
    const stored = latin1(done.bytes);
    for (const gone of [GPS_WORDS, "GPS", "xmpmeta", "exif:", ICC_WORDS, "ICCP", "EXIF", "XMP "]) {
      expect(stored).not.toContain(gone);
    }
    // The flags of the VP8X header say there is no profile, EXIF, XMP or animation.
    expect(done.bytes[20]).toBe(0);
  });

  it("is also dropped from a picture that has only some of it, and from PNG and GIF sources", async () => {
    const sources: [Uint8Array, string][] = [
      [jpeg({ exif: true }), "image/jpeg"],
      [jpeg({ xmp: true }), "image/jpeg"],
      [jpeg({ icc: true }), "image/jpeg"],
      [jpeg(), "image/jpeg"],
      [png(), "image/png"],
      [gif(), "image/gif"],
    ];
    for (const [source, type] of sources) {
      const done = await processImage(fetched(source, type), fakeImages(), { charge: allow });
      expect(done.ok).toBe(true);
      expect(done.ok && webpChunks(done.bytes)).toEqual(["VP8X", "VP8 "]);
    }
  });
});

describe("the fake", () => {
  it("measures what a JPEG, PNG or GIF declares, and refuses what it can't read as the binding does", async () => {
    const engine = fakeImages();
    expect(await engine.info(jpeg({ width: 800, height: 600 }))).toEqual({ format: "image/jpeg", width: 800, height: 600 });
    expect(await engine.info(png(640, 480))).toEqual({ format: "image/png", width: 640, height: 480 });
    expect(await engine.info(gif(500, 300))).toEqual({ format: "image/gif", width: 500, height: 300 });
    await expect(engine.info(filler(4000))).rejects.toThrow(ImagesUnavailable);
    await expect(engine.info(text("<svg/>"))).rejects.toThrow(ImagesUnavailable);
    await expect(fakeImages({ failInfo: true }).info(jpeg())).rejects.toThrow(ImagesUnavailable);
    expect(await fakeImages({ size: { width: 20000, height: 20000 } }).info(jpeg())).toMatchObject({ width: 20000, height: 20000 });
  });

  it("answers the same bytes for the same picture and others for another, no wider than asked", async () => {
    const engine = fakeImages();
    const one = await engine.transform(jpeg({ seed: 1 }), { width: 1080, quality: 78 });
    expect(await engine.transform(jpeg({ seed: 1 }), { width: 1080, quality: 78 })).toEqual(one);
    expect(await engine.transform(jpeg({ seed: 2 }), { width: 1080, quality: 78 })).not.toEqual(one);
    expect(engine.transforms).toHaveLength(3);
    expect(engine.transforms[0]).toEqual({ bytes: jpeg({ seed: 1 }).length, width: 1080, quality: 78 });
  });

  it("can be told to fail, to answer an animation, to answer big, and to answer what a zone with transformations off answers", async () => {
    await expect(fakeImages({ failTransform: true }).transform(jpeg(), { width: 1080, quality: 78 })).rejects.toThrow(ImagesUnavailable);
    await expect(fakeImages({ passthrough: true }).transform(jpeg(), { width: 1080, quality: 78 })).rejects.toThrow(ImagesUnavailable);
    expect(webpChunks(await fakeImages({ animated: true }).transform(jpeg(), { width: 1080, quality: 78 }))).toContain("ANIM");
    const big = await fakeImages({ payload: () => 200_000 }).transform(jpeg(), { width: 1080, quality: 78 });
    expect(big.length).toBeGreaterThan(160 * 1024);
  });
});

// A binding that answers what it is told, the way the real one's streams do.
function binding(
  answer: { readonly bytes: Uint8Array; readonly contentType: string },
  info: ImageInfoResponse = { format: "image/jpeg", fileSize: 5000, width: 1200, height: 630 },
): ImagesBinding {
  const transformer = {
    transform: () => transformer,
    output: async () => ({
      contentType: () => answer.contentType,
      image: () => new Blob([answer.bytes.slice()]).stream(),
      response: () => new Response(answer.bytes.slice()),
    }),
  };
  return { info: async () => info, input: () => transformer } as unknown as ImagesBinding;
}

describe("the adapter over the Images binding", () => {
  it("returns what the binding transformed", async () => {
    const webp = await fakeImages().transform(jpeg(), { width: 1080, quality: 78 });
    const engine = cloudflareImages(binding({ bytes: webp, contentType: "image/webp" }));
    expect(await engine.transform(jpeg(), { width: 1080, quality: 78 })).toEqual(webp);
    expect(await engine.info(jpeg())).toEqual({ format: "image/jpeg", width: 1200, height: 630 });
  });

  it("asks for a 16 pixel square of raw RGB, and takes no other size of answer", async () => {
    const rgb = new Uint8Array(16 * 16 * 3);
    expect(await cloudflareImages(binding({ bytes: rgb, contentType: "image/rgb" })).thumbnail?.(jpeg())).toEqual(rgb);
    await expect(cloudflareImages(binding({ bytes: rgb.slice(0, 30), contentType: "image/rgb" })).thumbnail?.(jpeg())).rejects.toThrow("images: unreadable");
    const asked: unknown[] = [];
    const watching = binding({ bytes: rgb, contentType: "image/rgb" });
    const real = watching.input;
    watching.input = (...args) => {
      const transformer = real.apply(watching, args) as unknown as { transform: (options: unknown) => unknown; output: (options: unknown) => unknown };
      const { transform, output } = transformer;
      transformer.transform = (options) => {
        asked.push(options);
        return transform(options);
      };
      transformer.output = (options) => {
        asked.push(options);
        return output(options);
      };
      return transformer as never;
    };
    await cloudflareImages(watching).thumbnail?.(jpeg());
    expect(asked).toEqual([{ width: 16, height: 16, fit: "squeeze" }, { format: "rgb" }]);
  });

  it("refuses the original bytes handed back, as a zone with transformations off does", async () => {
    const original = jpeg();
    const engine = cloudflareImages(binding({ bytes: original, contentType: "image/jpeg" }));
    await expect(engine.transform(original, { width: 1080, quality: 78 })).rejects.toThrow("images: untransformed");
  });

  it("refuses a WebP that is the very bytes it was given, and an answer that is not a WebP whatever its content type says", async () => {
    const webp = await fakeImages().transform(jpeg(), { width: 1080, quality: 78 });
    await expect(cloudflareImages(binding({ bytes: webp, contentType: "image/webp" })).transform(webp, { width: 1080, quality: 78 })).rejects.toThrow(
      ImagesUnavailable,
    );
    await expect(
      cloudflareImages(binding({ bytes: jpeg({ seed: 4 }), contentType: "image/webp" })).transform(jpeg(), { width: 1080, quality: 78 }),
    ).rejects.toThrow(ImagesUnavailable);
    await expect(cloudflareImages(binding({ bytes: webp, contentType: "image/jpeg" })).transform(jpeg(), { width: 1080, quality: 78 })).rejects.toThrow(
      ImagesUnavailable,
    );
    await expect(
      cloudflareImages(binding({ bytes: text("<svg/>"), contentType: "image/webp" })).transform(jpeg(), { width: 1080, quality: 78 }),
    ).rejects.toThrow(ImagesUnavailable);
  });

  it("reports an SVG with no size, which the pipeline then refuses as a type", async () => {
    const engine = cloudflareImages(binding({ bytes: jpeg(), contentType: "image/webp" }, { format: "image/svg+xml" }));
    expect(await engine.info(text("<svg/>"))).toEqual({ format: "image/svg+xml", width: 0, height: 0 });
  });

  it("is none without a binding", () => {
    expect(imagesFromEnv({})).toBeUndefined();
    expect(imagesFromEnv({ IMAGES: undefined })).toBeUndefined();
    expect(imagesFromEnv({ IMAGES: binding({ bytes: jpeg(), contentType: "image/webp" }) })).toBeDefined();
  });
});
