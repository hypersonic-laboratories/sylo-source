// A person's pictures made again on their own computer: what the cloud's image service does, in a Worker the runtime's loader starts with no bindings and no network,
// handed only a picture's bytes. Hostile files are opened here, so nothing here holds a key. Each call is on the runtime's one thread, so a slow picture holds it.
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  ColorProfile,
  type IMagickImage,
  ImageMagick,
  initializeImageMagick,
  MagickFormat,
  MagickGeometry,
  MagickReadSettings,
  ResourceLimits,
} from "@imagemagick/magick-wasm";
// The build leaves this name for the file the home's configuration hands to the loader beside this code.
import WASM from "@imagemagick/magick-wasm/magick.wasm";
import { type ImageType, LOOKALIKE_BYTES, LOOKALIKE_SIDE } from "@sylo/loop/feed-image-check";
import { decodable, MAX_PIXELS, PictureRefused } from "./declared.ts";
import { firstFrameOfWebp, isAnimatedWebp } from "./first-frame.ts";
import { srgbProfile } from "./srgb.ts";

const DECODERS: Readonly<Record<ImageType, MagickFormat>> = {
  "image/jpeg": MagickFormat.Jpeg,
  "image/png": MagickFormat.Png,
  "image/webp": MagickFormat.WebP,
  "image/avif": MagickFormat.Avif,
  "image/gif": MagickFormat.Gif,
};
/** The largest colour profile read: real ones are a few KB, and a file may say it holds any. */
const MAX_PROFILE_BYTES = 8 * 1024 * 1024;
/** The most either side of a picture may have, which is what the library's own decoders hold it to. */
const MAX_SIDE = 65_535;

// The library's limits take a bigint, which nothing else here does.
// biome-ignore lint/plugin: the one API that asks for a bigint, and these are small constants.
const limit = (value: number): bigint => BigInt(value);

// One instance for the runtime's life, kept between pictures: a new one holds on to its memory until the loader lets its isolate go, which it may never do.
let ready: Promise<ColorProfile> | undefined;

function library(): Promise<ColorProfile> {
  ready ??= initializeImageMagick(WASM).then(() => {
    // Behind the header check, for what a file's header didn't say. Nothing may spill to a disk there isn't, and a picture is its first frame.
    ResourceLimits.area = limit(MAX_PIXELS);
    ResourceLimits.width = limit(MAX_SIDE);
    ResourceLimits.height = limit(MAX_SIDE);
    ResourceLimits.listLength = limit(2);
    ResourceLimits.disk = limit(0);
    ResourceLimits.maxProfileSize = limit(MAX_PROFILE_BYTES);
    return new ColorProfile(srgbProfile());
  });
  return ready;
}

// The picture's first frame, by the one decoder its first bytes named: the library reads far more than the five types, and a file doesn't get to choose among them.
function read<T>(bytes: Uint8Array, use: (image: IMagickImage) => T): T {
  const { format, width, height } = decodable(bytes);
  if (format === "image/webp" && isAnimatedWebp(bytes)) {
    const frame = firstFrameOfWebp(bytes);
    if (frame === undefined || frame.x + frame.width > width || frame.y + frame.height > height) {
      throw new PictureRefused("unreadable");
    }
    return ImageMagick.read(frame.still, new MagickReadSettings({ format: MagickFormat.WebP }), (image) => {
      if (image.width !== width || image.height !== height) {
        image.extent(new MagickGeometry(-frame.x, -frame.y, width, height));
      }
      return use(image);
    });
  }
  return ImageMagick.read(bytes, new MagickReadSettings({ format: DECODERS[format], frameIndex: 0, frameCount: 1 }), (image) => {
    if (image.width * image.height > MAX_PIXELS) {
      throw new PictureRefused("dims");
    }
    return use(image);
  });
}

// As the cloud keeps one: upright, in sRGB, with nothing of the file's but its pixels.
function plain(image: IMagickImage, srgb: ColorProfile): void {
  image.autoOrient();
  try {
    image.transformColorSpace(srgb);
  } catch {
    // A profile the library can't use leaves the picture's numbers as they are, which is what a picture with no profile means.
  }
  image.strip();
}

// biome-ignore lint/style/noDefaultExport: the runtime takes a Worker's entry from its default export.
export default class ImageSandbox extends WorkerEntrypoint {
  async info(bytes: Uint8Array): Promise<{ format: ImageType; width: number; height: number }> {
    return decodable(bytes);
  }

  async transform(bytes: Uint8Array, options: { readonly width: number; readonly height?: number; readonly quality: number }): Promise<Uint8Array> {
    const srgb = await library();
    return read(bytes, (image) => {
      plain(image, srgb);
      // Fits inside the box and never scales up.
      const box = new MagickGeometry(options.width, options.height ?? MAX_SIDE);
      box.greater = true;
      image.resize(box);
      image.quality = options.quality;
      return image.write(MagickFormat.WebP, (out) => out.slice());
    });
  }

  async thumbnail(bytes: Uint8Array): Promise<Uint8Array> {
    const srgb = await library();
    return read(bytes, (image) => {
      plain(image, srgb);
      const box = new MagickGeometry(LOOKALIKE_SIDE, LOOKALIKE_SIDE);
      box.ignoreAspectRatio = true;
      image.resize(box);
      image.depth = 8;
      const rgb = image.write(MagickFormat.Rgb, (out) => out.slice());
      if (rgb.length !== LOOKALIKE_BYTES) {
        throw new PictureRefused("unreadable");
      }
      return rgb;
    });
  }
}
