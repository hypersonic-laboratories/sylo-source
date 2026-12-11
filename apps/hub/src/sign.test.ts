import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { sha256 } from "./build.ts";
import { core } from "./core.ts";
import { checkHead, DAY_MS, signHead } from "./head.ts";
import { type CoreKey, testKey } from "./keys.ts";
import { recordSeq, signedSeq, signNext } from "./sign.ts";

let crypto: Awaited<ReturnType<typeof core>>;
beforeAll(async () => {
  crypto = await core();
});

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NOW = 1_790_000_000_000;
const INDEX = sha256(new TextEncoder().encode("the index everyone signs"));
const indexBytes = new Uint8Array(Buffer.from(INDEX, "hex"));

function setup(generation = 1) {
  const key = testKey("sign", "staging", generation);
  const keys: CoreKey[] = [{ kid: key.kid, pk: key.publicKey, generation }];
  const held = signHead({ key, env: "staging", seq: 4, issued: NOW - 25 * DAY_MS, expires: NOW + 5 * DAY_MS, index: indexBytes });
  return { key, keys, held };
}

describe("signing a head", () => {
  test("the next seq is above the floor, with a new 30 days, and a reader holding the old head takes it", () => {
    const { key, keys, held } = setup();
    const floor = { generation: 1, seq: 4, held };
    const out = signNext({ env: "staging", crypto, key, keys, indexHash: INDEX, seeded: floor, recorded: 0, days: 30, now: NOW });
    expect(out.seq).toBe(5);
    const taken = checkHead(crypto, { head: out.head, keys, env: "staging", now: NOW, accepted: floor });
    expect(taken).toMatchObject({ generation: 1, seq: 5, issued: NOW, expires: NOW + 30 * DAY_MS });
  });

  test("the seq is above the key's record when that is higher", () => {
    const { key, keys, held } = setup();
    const out = signNext({ env: "staging", crypto, key, keys, indexHash: INDEX, seeded: { generation: 1, seq: 4, held }, recorded: 12, days: 30, now: NOW });
    expect(out.seq).toBe(13);
  });

  test("a seq that is not above the floor is refused", () => {
    const { key, keys, held } = setup();
    expect(() =>
      signNext({ env: "staging", crypto, key, keys, indexHash: INDEX, seeded: { generation: 1, seq: 4, held }, recorded: 0, seq: 4, days: 30, now: NOW }),
    ).toThrow(/is not after/);
  });

  test("a key the build does not pin is refused", () => {
    const { keys, held } = setup();
    const other = testKey("somebody else", "staging", 1);
    expect(() =>
      signNext({ env: "staging", crypto, key: other, keys, indexHash: INDEX, seeded: { generation: 1, seq: 4, held }, recorded: 0, days: 30, now: NOW }),
    ).toThrow(/not one apps\/hub\/keys\/staging.json pins/);
  });

  test("a key of an older generation than the floor's is refused", () => {
    const { key, keys } = setup(1);
    const newer = testKey("sign", "staging", 2);
    const held = signHead({ key: newer, env: "staging", seq: 1, issued: NOW, expires: NOW + DAY_MS, index: indexBytes });
    expect(() =>
      signNext({ env: "staging", crypto, key, keys, indexHash: INDEX, seeded: { generation: 2, seq: 1, held }, recorded: 0, days: 30, now: NOW }),
    ).toThrow(/newer than this key's/);
  });
});

describe("the seq record beside a key", () => {
  test("is written in one step, mode 600, and read back", () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-sign-test-"));
    scratch.push(dir);
    const file = join(dir, "staging-1.key.seq");
    expect(signedSeq(file)).toBe(0);
    recordSeq(file, 7);
    expect(signedSeq(file)).toBe(7);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.new`)).toBe(false);
  });
});
