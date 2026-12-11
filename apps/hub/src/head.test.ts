import { beforeAll, describe, expect, test } from "vitest";
import { sha256 } from "./build.ts";
import { core } from "./core.ts";
import { checkHead, DAY_MS, signHead } from "./head.ts";
import { type CoreKey, testKey } from "./keys.ts";

const NOW = 1_790_000_000_000;
const index = new Uint8Array(Buffer.from(sha256(new TextEncoder().encode("an index")), "hex"));

let crypto: Awaited<ReturnType<typeof core>>;
beforeAll(async () => {
  crypto = await core();
});

const pinned = (key: ReturnType<typeof testKey>): CoreKey => ({ kid: key.kid, pk: key.publicKey, generation: key.generation });

describe("a head the tool signs", () => {
  const key = testKey("signer", "staging", 3);
  const head = signHead({ key, env: "staging", seq: 7, issued: NOW - DAY_MS, expires: NOW + 29 * DAY_MS, index });

  test("is accepted by the core, with the generation of its key and the index it names", () => {
    expect(checkHead(crypto, { head, keys: [pinned(key)], env: "staging", now: NOW })).toMatchObject({ generation: 3, seq: 7, index });
  });

  test("is refused by another environment, by a key the build doesn't pin, and with a byte changed", () => {
    expect(checkHead(crypto, { head, keys: [pinned(key)], env: "production", now: NOW })).toBe("wrong_env");
    expect(checkHead(crypto, { head, keys: [pinned(testKey("other", "staging", 3))], env: "staging", now: NOW })).toBe("unknown_key");
    const tampered = new Uint8Array(head);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 1;
    expect(checkHead(crypto, { head: tampered, keys: [pinned(key)], env: "staging", now: NOW })).toBe("bad_signature");
  });

  test("runs out, and a seed's check sets only that aside", () => {
    const later = NOW + 40 * DAY_MS;
    expect(checkHead(crypto, { head, keys: [pinned(key)], env: "staging", now: later })).toBe("expired");
    expect(checkHead(crypto, { head, keys: [pinned(key)], env: "staging", now: later, expiryAside: true })).toMatchObject({ seq: 7, index });
    expect(checkHead(crypto, { head, keys: [pinned(testKey("other", "staging", 3))], env: "staging", now: later, expiryAside: true })).toBe("unknown_key");
  });

  test("lives at most 30 days: the core refuses a longer one", () => {
    const long = signHead({ key, env: "staging", seq: 1, issued: NOW, expires: NOW + 30 * DAY_MS + 1, index });
    expect(checkHead(crypto, { head: long, keys: [pinned(key)], env: "staging", now: NOW })).toBe("invalid_object");
  });

  test("is held against the head accepted before: a higher seq passes, the same bytes pass, other bytes of the same seq and a lower seq do not", () => {
    const held = head;
    const accepted = { generation: 3, seq: 7, held };
    const again = (seq: number, issued = NOW - DAY_MS) => signHead({ key, env: "staging", seq, issued, expires: NOW + 29 * DAY_MS, index });
    const at = (candidate: Uint8Array) => checkHead(crypto, { head: candidate, keys: [pinned(key)], env: "staging", now: NOW, accepted });
    expect(at(again(8))).toMatchObject({ seq: 8 });
    expect(at(held)).toMatchObject({ seq: 7 });
    expect(at(again(7, NOW - DAY_MS + 1))).toBe("rolled_back");
    expect(at(again(6))).toBe("rolled_back");
    const older = testKey("signer", "staging", 2);
    expect(
      checkHead(crypto, {
        head: signHead({ key: older, env: "staging", seq: 99, issued: NOW, expires: NOW + DAY_MS, index }),
        keys: [pinned(older)],
        env: "staging",
        now: NOW,
        accepted,
      }),
    ).toBe("rolled_back");
  });
});
