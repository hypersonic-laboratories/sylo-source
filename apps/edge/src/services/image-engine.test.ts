// The shared suite on the cloud's adapter, over the test pool's stand-in for the service, and how a home's adapter starts its sandbox. The sandbox itself, in the workerd a
// home ships, runs the same suite in `apps/home/src/image-engine.test.ts`.
import { env } from "cloudflare:workers";
import { ATTACH_TRANSFORM_USD, transformCostOf } from "@sylo/loop/attachment-image";
import { describe, expect, it } from "vitest";
import { cloudflareImages, ImagesUnavailable } from "../images.ts";
import { runImageEngineConformance } from "../test-image-engine.ts";
import { sandboxedImages } from "./image-sandbox.ts";

const binding = (env as unknown as { readonly IMAGES: ImagesBinding }).IMAGES;

runImageEngineConformance({ name: "the cloud's adapter over the test pool's stand-in", engine: () => cloudflareImages(binding), standIn: true });

interface Started {
  readonly name: string | null;
  readonly code: WorkerLoaderWorkerCode;
}

function loaderOf(answers: Record<string, () => Promise<unknown>>): { readonly loader: WorkerLoader; readonly started: Started[] } {
  const started: Started[] = [];
  const loader = {
    get(name: string | null, getCode: () => WorkerLoaderWorkerCode) {
      started.push({ name, code: getCode() });
      return { getEntrypoint: () => answers };
    },
  } as unknown as WorkerLoader;
  return { loader, started };
}

describe("a home's adapter over its sandbox", () => {
  it("starts the sandbox with no bindings and no network, under one name, with the code and the library by the names they import each other", async () => {
    const { loader, started } = loaderOf({ info: () => Promise.resolve({ format: "image/png", width: 1, height: 1 }) });
    const wasm = new ArrayBuffer(4);
    const engine = sandboxedImages(loader, "the code", wasm);
    await engine.info(new Uint8Array(1));
    await engine.info(new Uint8Array(1));
    expect(started.map(({ name }) => name)).toEqual(["image-sandbox", "image-sandbox"]);
    const [first] = started;
    expect(first?.code.globalOutbound).toBeNull();
    expect(first?.code.env).toBeUndefined();
    expect(first?.code.mainModule).toBe("image-sandbox.js");
    expect(first?.code.modules).toEqual({ "image-sandbox.js": "the code", "magick.wasm": { wasm } });
  });

  it("says nothing of what the sandbox said: its words might hold the file's own", async () => {
    const secret = "the words of a hostile file";
    const failing = () => Promise.reject(new Error(secret));
    const { loader } = loaderOf({ info: failing, transform: failing, thumbnail: failing });
    const engine = sandboxedImages(loader, "the code", new ArrayBuffer(4));
    for (const call of [engine.info(new Uint8Array(1)), engine.transform(new Uint8Array(1), { width: 1, quality: 1 }), engine.thumbnail?.(new Uint8Array(1))]) {
      const error = await Promise.resolve(call).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ImagesUnavailable);
      expect(String((error as Error).message)).not.toContain(secret);
    }
  });

  it("costs nothing to transform, as nobody bills the person's own computer for it", () => {
    const { loader } = loaderOf({});
    expect(transformCostOf(sandboxedImages(loader, "the code", new ArrayBuffer(4)))).toBe(0);
    expect(transformCostOf(cloudflareImages(binding))).toBe(ATTACH_TRANSFORM_USD);
  });
});
