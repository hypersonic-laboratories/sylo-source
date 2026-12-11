import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { build, sha256 } from "./build.ts";
import { loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent } from "./content.ts";
import { core } from "./core.ts";
import { DAY_MS, signHead } from "./head.ts";
import { type CoreKey, testKey, unhex } from "./keys.ts";
import { openPods } from "./pod.ts";
import { type Fetch, pullPublication } from "./pull.ts";

let crypto: Awaited<ReturnType<typeof core>>;
let served: Map<string, Uint8Array>;
const key = testKey("pull", "staging", 1);
const keys: CoreKey[] = [{ kid: key.kid, pk: key.publicKey, generation: 1 }];
const BASE = "https://hub.example.invalid/v1/";

beforeAll(async () => {
  crypto = await core();
  const content = readContent();
  const built = build({
    sources: content.sources.slice(0, 3),
    withdrawn: content.withdrawn,
    catalogue: loadCatalogue(),
    crypto,
    clay: clayNames(),
    pods: await openPods(content.sources),
  });
  if (!built.ok) {
    throw new Error(built.problems.join("\n"));
  }
  const now = Date.now();
  const head = signHead({ key, env: "staging", seq: 6, issued: now, expires: now + 30 * DAY_MS, index: unhex(built.indexHash, 32, "hash") });
  served = new Map<string, Uint8Array>([
    [`${BASE}head`, head],
    [`${BASE}index/${built.indexHash}`, new TextEncoder().encode(built.index)],
    ...[...built.blobs].map(([hash, bytes]) => [`${BASE}blob/${hash}`, bytes] as const),
  ]);
});

const fetcher =
  (files: Map<string, Uint8Array>): Fetch =>
  async (url) =>
    files.has(url) ? new Response(files.get(url) as Uint8Array) : new Response("", { status: 404 });
const temp = () => join(mkdtempSync(join(tmpdir(), "hub-pull-")), "seed");

describe("pulling the live Hub as a seed", () => {
  test("a published head, its index and its blobs are written as a seed's files", async () => {
    const dir = temp();
    const pulled = await pullPublication({ crypto, env: "staging", keys, dir, fetcher: fetcher(served), base: BASE });
    expect(pulled).toMatchObject({ seq: 6, generation: 1, entries: 3 });
    expect(readdirSync(dir).sort()).toEqual(["blob", "head", "index"]);
    rmSync(join(dir, ".."), { recursive: true, force: true });
  });

  test("a blob that is not the bytes of its name, or a missing one, writes nothing", async () => {
    const [blob] = [...served.keys()].filter((url) => url.includes("/blob/"));
    for (const files of [new Map(served).set(blob as string, new TextEncoder().encode("tampered")), new Map([...served].filter(([url]) => url !== blob))]) {
      const dir = temp();
      await expect(pullPublication({ crypto, env: "staging", keys, dir, fetcher: fetcher(files), base: BASE })).rejects.toThrow(/does not hash to its name/);
      expect(() => readdirSync(dir)).toThrow();
    }
  });

  test("a head the build does not pin is refused, and an index that does not hash to its name", async () => {
    const stranger = testKey("stranger", "staging", 1);
    await expect(
      pullPublication({
        crypto,
        env: "staging",
        keys: [{ kid: stranger.kid, pk: stranger.publicKey, generation: 1 }],
        dir: temp(),
        fetcher: fetcher(served),
        base: BASE,
      }),
    ).rejects.toThrow(/live head is refused/);
    const index = [...served.keys()].find((url) => url.includes("/index/")) as string;
    await expect(
      pullPublication({ crypto, env: "staging", keys, dir: temp(), fetcher: fetcher(new Map(served).set(index, new TextEncoder().encode("{}"))), base: BASE }),
    ).rejects.toThrow(/does not hash/);
    expect(sha256(new TextEncoder().encode("{}"))).not.toBe(index.split("/").at(-1));
  });
});
