import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { build } from "./build.ts";
import { loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent } from "./content.ts";
import { core } from "./core.ts";
import { staleSeeds } from "./current.ts";
import { DAY_MS, signHead } from "./head.ts";
import { type CoreKey, generateKey, hex, pinnedKeys, readKey, testKey, unhex } from "./keys.ts";
import { readPublication } from "./main.ts";
import { openPods } from "./pod.ts";
import { checkSeed, KEYS, SEEDS, writeLayout } from "./seed.ts";

let crypto: Awaited<ReturnType<typeof core>>;
let pods: Awaited<ReturnType<typeof openPods>>;
beforeAll(async () => {
  crypto = await core();
  pods = await openPods(readContent().sources);
});

const scratch: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "hub-seed-"));
  scratch.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const seedRoot = fileURLToPath(SEEDS);
const environments = (["staging", "production"] as const).filter((env) => existsSync(join(seedRoot, env)));

describe("the seed each build carries", () => {
  test("there is one for staging and one for production", () => {
    expect(environments).toContain("staging");
    expect(environments).toContain("production");
  });

  test.for(environments)("the %s seed passes verify_head (its expiry aside), the rules of the index and every hash", (env) => {
    const keys = pinnedKeys(join(fileURLToPath(KEYS), `${env}.json`));
    const result = checkSeed(crypto, { dir: join(seedRoot, env), env, keys, now: Date.now() });
    expect(result).not.toBeInstanceOf(Array);
    expect(result).toMatchObject({ generation: expect.any(Number), seq: expect.any(Number) });
  });

  // From 1.10 a seed is a byte-exact copy of a published head (rule 19): a content change needs no new signature, so the check is that the seed verifies and the bundles of it
  // are current, never that it signs the index the content builds.
  test("the seed verifies and every bundle of it is current", () => {
    expect(staleSeeds(crypto)).toEqual([]);
  });

  test("a content change with no new seed passes: the seed need not sign the index the content builds", () => {
    const content = readContent();
    const fewer = build({ sources: content.sources.slice(1), withdrawn: content.withdrawn, catalogue: loadCatalogue(), crypto, clay: clayNames(), pods });
    const whole = seeded();
    expect(
      fewer.ok &&
        fewer.indexHash !== (checkSeed(crypto, { dir: whole.dir, env: "staging", keys: whole.keys, now: Date.now() }) as { indexHash: string }).indexHash,
    ).toBe(true);
    expect(checkSeed(crypto, { dir: whole.dir, env: "staging", keys: whole.keys, now: Date.now() })).toMatchObject({ seq: 4 });
  });

  test("a head that expired is still a seed, and one signed by a key the build doesn't pin is not", () => {
    const keys = pinnedKeys(join(fileURLToPath(KEYS), "staging.json"));
    const dir = join(seedRoot, "staging");
    expect(checkSeed(crypto, { dir, env: "staging", keys, now: Date.now() + 400 * DAY_MS })).toMatchObject({ seq: expect.any(Number) });
    const stranger = testKey("stranger", "staging", 1);
    const other: CoreKey[] = [{ kid: stranger.kid, pk: stranger.publicKey, generation: 1 }];
    expect(checkSeed(crypto, { dir, env: "staging", keys: other, now: Date.now() })).toEqual(["the head is refused: unknown_key"]);
  });
});

// A seed of a test key's own, in a scratch folder, from the real content: what a tampered one looks like to the check.
function seeded(): { dir: string; keys: CoreKey[] } {
  const content = readContent();
  const built = build({ sources: content.sources, withdrawn: content.withdrawn, catalogue: loadCatalogue(), crypto, clay: clayNames(), pods });
  if (!built.ok) {
    throw new Error(built.problems.join("\n"));
  }
  const key = testKey("seed", "staging", 2);
  const now = Date.now();
  const head = signHead({ key, env: "staging", seq: 4, issued: now, expires: now + DAY_MS, index: unhex(built.indexHash, 32, "the index hash") });
  const dir = temp();
  writeLayout(dir, { head, indexHash: built.indexHash, index: built.index, blobs: built.blobs });
  return { dir, keys: [{ kid: key.kid, pk: key.publicKey, generation: 2 }] };
}

describe("a seed that is wrong is refused", () => {
  const check = (seed: { dir: string; keys: CoreKey[] }) => checkSeed(crypto, { dir: seed.dir, env: "staging", keys: seed.keys, now: Date.now() });

  test("a whole one passes", () => {
    expect(check(seeded())).toMatchObject({ generation: 2, seq: 4 });
  });

  test("a blob changed, a blob missing, a file nothing names", () => {
    const seed = seeded();
    const [first, second] = readdirSync(join(seed.dir, "blob")) as [string, string];
    writeFileSync(join(seed.dir, "blob", first), "changed");
    rmSync(join(seed.dir, "blob", second));
    writeFileSync(join(seed.dir, "blob", "f".repeat(64)), "extra");
    const problems = check(seed) as string[];
    expect(problems.some((each) => each.includes(`blob ${first} does not hash to its name`))).toBe(true);
    expect(problems.some((each) => each.includes(`blob ${second} is not in the seed`))).toBe(true);
    expect(problems).toContain(`blob/${"f".repeat(64)} is in the seed and nothing names it`);
  });

  test("an index that isn't the one the head names", () => {
    const seed = seeded();
    const name = readdirSync(join(seed.dir, "index"))[0] as string;
    const text = readFileSync(join(seed.dir, "index", name), "utf8");
    writeFileSync(join(seed.dir, "index", name), text.replace("Butler", "Footman"));
    expect(check(seed)).toEqual(["the index does not hash to its name"]);
  });

  test("a body or an index that is not well-formed UTF-8", () => {
    const seed = seeded();
    const entry = (
      JSON.parse(readFileSync(join(seed.dir, "index", readdirSync(join(seed.dir, "index"))[0] as string), "utf8")) as { entries: { body: string }[] }
    ).entries[0];
    writeFileSync(join(seed.dir, "blob", entry?.body as string), Uint8Array.of(0xff, 0xfe, 0x41));
    expect((check(seed) as string[]).some((each) => each.includes("does not hash to its name") || each.includes("not well-formed UTF-8"))).toBe(true);
  });

  test("a head for an index that isn't there", () => {
    const seed = seeded();
    rmSync(join(seed.dir, "index"), { recursive: true });
    expect((check(seed) as string[])[0]).toMatch(/is not in the seed/);
  });
});

describe("a publication is read before anything is written from it", () => {
  test("an index that names a file that is not a hash is refused, and a blob that doesn't hash to its name", () => {
    const seed = seeded();
    const name = readdirSync(join(seed.dir, "index"))[0] as string;
    const index = readFileSync(join(seed.dir, "index", name), "utf8");
    expect(() => readPublication(crypto, seed.dir, name)).not.toThrow();
    const [first] = readdirSync(join(seed.dir, "blob")) as [string];
    writeFileSync(join(seed.dir, "blob", first), "changed");
    expect(() => readPublication(crypto, seed.dir, name)).toThrow(/does not hash to its name/);
    const hostile = index.replace(/"picture":"[0-9a-f]{64}"/, '"picture":"../../../../etc/passwd"');
    writeFileSync(join(seed.dir, "index", name), hostile);
    expect(() => readPublication(crypto, seed.dir, name)).toThrow(/does not hash to its name/);
  });

  test("a folder that holds something else is not replaced", () => {
    const dir = temp();
    writeFileSync(join(dir, "precious.txt"), "mine");
    expect(() => writeLayout(dir, { indexHash: "a".repeat(64), index: "{}", blobs: new Map() })).toThrow(/precious\.txt, which no publication does/);
    expect(readFileSync(join(dir, "precious.txt"), "utf8")).toBe("mine");
  });
});

describe("a key file", () => {
  test("is made for its holder alone, signs a head the core accepts, and is refused once anyone else can read it", () => {
    const dir = temp();
    const file = join(dir, "staging-1.key");
    const made = generateKey(file, "staging", 1);
    expect(readFileSync(file, "utf8")).not.toContain(hex(made.publicKey));
    const key = readKey(file, "staging");
    expect(hex(key.kid)).toBe(hex(made.kid));
    const now = Date.now();
    const head = signHead({ key, env: "staging", seq: 1, issued: now, expires: now + DAY_MS, index: new Uint8Array(32) });
    expect(
      crypto.verifyHead({ head, keys: [{ kid: key.kid, pk: key.publicKey, generation: 1 }], env: "staging", accepted: { generation: 0, seq: 0 }, now }),
    ).toMatchObject({ ok: true, seq: 1 });
    chmodSync(file, 0o644);
    expect(() => readKey(file, "staging")).toThrow(/can be read by others/);
    chmodSync(file, 0o600);
    expect(() => readKey(file, "production")).toThrow(/not a production Hub key/);
  });

  test("is never overwritten", () => {
    const dir = temp();
    const file = join(dir, "k.key");
    generateKey(file, "staging", 1);
    expect(() => generateKey(file, "staging", 1)).toThrow();
  });
});
