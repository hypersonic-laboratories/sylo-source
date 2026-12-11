// biome-ignore-all lint/security/noSecrets: digests of pictures, no secret among them.
// The picture engine in the workerd a home ships, under a home's own configuration, through the edge's adapter: the shared suite every engine runs, and what only this one
// has to answer for. It runs on each system CI has, so the bytes below are a claim about all of them: WebAssembly gives one answer whatever the machine under it.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pictureBytes, runImageEngineConformance } from "@sylo/edge/src/test-image-engine.ts";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { stillWebp } from "@sylo/loop/feed-image-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildImageSandbox, bundleForWorkerd, IMAGE_SANDBOX } from "./build.ts";
import { homeArgs, homeConfig } from "./config.ts";
import { listenKeeper } from "./testing.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

const FRONT = new URL("fixtures/image-engine-front.js", import.meta.url);

const MADE_BYTES = {
  jpeg: "c70fe07f8d7a84ee",
  png: "c70fe07f8d7a84ee",
  webp: "c70fe07f8d7a84ee",
  gif: "c70fe07f8d7a84ee",
  avif: "c70fe07f8d7a84ee",
  alphaPng: "2270c8b4158820d1",
  rotatedJpeg: "8f2e86c5be19ae3d",
  animatedGif: "c70fe07f8d7a84ee",
  animatedWebp: "c70fe07f8d7a84ee",
  wideJpeg: "ef8be00d5d9ab9e1",
  widePng: "29f5229147882664",
  cmykJpeg: "c70fe07f8d7a84ee",
} as const;

const root = mkdtempSync(join(tmpdir(), "sylo image-engine-"));
const keeper = createServer((_request, response) => response.end("no"));
let home: Running;

async function asked(path: string, bytes: Uint8Array): Promise<Response> {
  const answer = await fetch(`http://127.0.0.1:${home.port}${path}`, { method: "POST", body: new Uint8Array(bytes) });
  if (!answer.ok) {
    throw new Error("refused");
  }
  return answer;
}

const engine: ImageEngine = {
  info: async (bytes) => (await asked("/info", bytes)).json() as ReturnType<ImageEngine["info"]>,
  transform: async (bytes, { width, height, quality }) => {
    const query = new URLSearchParams({ width: String(width), quality: String(quality), ...(height === undefined ? {} : { height: String(height) }) });
    return new Uint8Array(await (await asked(`/transform?${query}`, bytes)).arrayBuffer());
  },
  thumbnail: async (bytes) => new Uint8Array(await (await asked("/thumbnail", bytes)).arrayBuffer()),
};

beforeAll(async () => {
  const bundle = join(root, "bundle");
  mkdirSync(bundle, { recursive: true });
  const sandbox = buildImageSandbox(bundle);
  bundleForWorkerd(FRONT, join(bundle, "front.js"));
  const config = join(bundle, "config.capnp");
  writeFileSync(
    config,
    homeConfig({
      modules: [{ name: "front.js", type: "esModule" }],
      compatibilityDate: "2026-08-15",
      compatibilityFlags: [],
      environment: "local",
      imageSandbox: sandbox,
    }),
  );
  const [objects, blobs] = [join(root, "do"), join(root, "blobs")];
  mkdirSync(objects);
  mkdirSync(blobs);
  const keeperAt = await listenKeeper(keeper, join(root, "keeper.sock"));
  home = await startWorkerd(workerdBinary().path, homeArgs({ config, objects, blobs, keeper: keeperAt, port: 0, controlFd: 3 }));
}, 60_000);

afterAll(async () => {
  await home.stop();
  keeper.close();
  rmSync(root, { recursive: true, force: true });
});

runImageEngineConformance({ name: "the library in a home's sandbox", engine: () => engine, madeBytes: MADE_BYTES, tolerance: 6 });

describe("the picture engine at a home", () => {
  it("has its files beside the configuration, under the names it gives them", () => {
    for (const name of [IMAGE_SANDBOX.code, IMAGE_SANDBOX.wasm, ...IMAGE_SANDBOX.licences]) {
      expect(statSync(join(root, "bundle", name)).size, name).toBeGreaterThan(1000);
    }
    expect(readFileSync(join(root, "bundle", "config.capnp"), "utf8")).toContain(`(name = "HOME_IMAGE_WASM", data = embed "${IMAGE_SANDBOX.wasm}")`);
  });

  it("refuses a picture whose header says it's too big, before anything decodes it", async () => {
    // A PNG's signature and header alone, saying 65535 x 65535, and no pixels at all.
    const head = Uint8Array.of(
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      0,
      0,
      0xff,
      0xff,
      0,
      0,
      0xff,
      0xff,
      8,
      6,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    );
    await expect(engine.transform(head, { width: 100, quality: 80 })).rejects.toThrow();
  });

  it("refuses markup, whatever else it is: the library would hand an SVG to a program, and nothing gets that far", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    await expect(engine.info(svg)).rejects.toThrow();
    await expect(engine.transform(svg, { width: 100, quality: 80 })).rejects.toThrow();
  });

  it("refuses a JPEG with more scans than any real one, which would hold the runtime for seconds", async () => {
    const jpeg = pictureBytes("jpeg");
    const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0];
    const many = new Uint8Array([...jpeg.subarray(0, -2), ...Array.from({ length: 150 }, () => scan).flat(), 0xff, 0xd9]);
    await expect(engine.transform(many, { width: 100, quality: 80 })).rejects.toThrow();
  });

  it("answers the same bytes for a picture after it refused a bad one: the one instance is kept, and holds nothing of the last", async () => {
    const good = pictureBytes("png");
    const first = await engine.transform(good, { width: 100, quality: 80 });
    expect(stillWebp(first)).toBeDefined();
    await expect(engine.transform(good.subarray(0, 40), { width: 100, quality: 80 })).rejects.toThrow();
    expect(await engine.transform(good, { width: 100, quality: 80 })).toEqual(first);
  });

  it("keeps only the first frame of an animation, however many frames follow it", async () => {
    const bytes = pictureBytes("animatedGif");
    expect(stillWebp(await engine.transform(bytes, { width: 100, quality: 80 }))).toBeDefined();
  });
});
