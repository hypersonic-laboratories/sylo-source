// A person's own computer makes its pictures with a library in a sandbox (apps/home's `image-sandbox`), which the home's configuration hands over as a binding, so the
// library is built into a home's bundle alone and never reaches the cloud's Worker. Started once, by the runtime's loader, and kept: it holds no key and only ever a picture.
import type { ImageEngine, ImageInfo } from "@sylo/loop/feed-image-check";
import { ImagesUnavailable } from "../images.ts";

/** The Worker runtime the sandbox's code is written for, as a Hub app's is: a bundle runs under one date. */
const COMPATIBILITY_DATE = "2026-08-15";
/** One isolate for one home: one person's pictures, and a new one would keep hold of the last one's memory, as the loader lets none go. */
const ISOLATE = "image-sandbox";
const CODE_MODULE = "image-sandbox.js";
/** The name the sandbox's code imports the library's module by. */
const WASM_MODULE = "magick.wasm";

interface Sandbox {
  info(bytes: Uint8Array): Promise<ImageInfo>;
  transform(bytes: Uint8Array, options: { readonly width: number; readonly height?: number; readonly quality: number }): Promise<Uint8Array>;
  thumbnail(bytes: Uint8Array): Promise<Uint8Array>;
}

/** Whatever the sandbox said of a picture stays there: an answer that isn't a picture is one the caller refuses, and its words might hold the file's own. */
async function answered<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch {
    // biome-ignore lint/style/useErrorCause: the cause is what this leaves behind, as its message may hold the words of a hostile file.
    throw new ImagesUnavailable("unreadable");
  }
}

/** The engine in its sandbox: no bindings, as `env` is left out, and no network. */
export function sandboxedImages(loader: WorkerLoader, code: string, wasm: ArrayBuffer): ImageEngine {
  const sandbox = (): Sandbox =>
    loader
      .get(ISOLATE, () => ({
        compatibilityDate: COMPATIBILITY_DATE,
        mainModule: CODE_MODULE,
        modules: { [CODE_MODULE]: code, [WASM_MODULE]: { wasm } },
        globalOutbound: null,
      }))
      .getEntrypoint() as unknown as Sandbox;
  return {
    info: (bytes) => answered(sandbox().info(bytes)),
    transform: (bytes, options) => answered(sandbox().transform(bytes, options)),
    thumbnail: (bytes) => answered(sandbox().thumbnail(bytes)),
    // It runs on the person's own computer: no one bills it.
    transformUsd: 0,
  };
}
