// A standalone server's challenges for addresses off its list, without a backend: their form, that only their key knows them and that a restart
// keeps them, how a try on one is answered, and how many tries are held.
import { createSecretKey, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CODE_MINUTES } from "../mail/templates.ts";
import { SignInList, UNLISTED_TRIES_HELD } from "./allowlist.ts";
import { MAX_ATTEMPTS } from "./email-codes.ts";

const T0 = Date.UTC(2026, 9, 17, 9, 0, 0);
const CODE_MS = CODE_MINUTES * 60_000;

function listUnder(key: Buffer = randomBytes(32)): SignInList {
  return new SignInList({ allowedEmails: new Set(["ana@example.com"]), unlistedKey: createSecretKey(key) });
}

/** `count` tries on `challenge` at `now`, as answered. */
function tries(list: SignInList, challenge: Uint8Array, count: number, now: number): (string | undefined)[] {
  return Array.from({ length: count }, () => list.unlistedTry(challenge, now));
}

describe("an unlisted address's challenge", () => {
  it("is 16 bytes of no visible form, each its own however many are made in one millisecond", () => {
    const list = listUnder();
    const made = Array.from({ length: 4_000 }, () => Buffer.from(list.unlistedChallenge(T0)));
    expect(new Set(made.map((challenge) => challenge.toString("hex"))).size).toBe(made.length);
    expect(made.every((challenge) => challenge.length === 16)).toBe(true);
    // A byte the plaintext fixes (its time, its zeros) would show as a few values at its place; random bytes take nearly all 256 at every place.
    for (let at = 0; at < 16; at += 1) {
      expect(new Set(made.map((challenge) => challenge[at])).size, `byte ${at}`).toBeGreaterThan(240);
    }
  });

  it("is known under its own key alone, at a later start holding that key too, and no other 16 bytes are taken for one", () => {
    const key = randomBytes(32);
    const challenge = listUnder(key).unlistedChallenge(T0);
    expect(listUnder(key).unlistedTry(challenge, T0)).toBe("wrong_code");
    expect(listUnder().unlistedTry(challenge, T0)).toBeUndefined();
    // A real challenge is 16 random bytes: one decrypts to the 8 zero bytes with odds of 1 in 2^64.
    const list = listUnder(key);
    const taken = Array.from({ length: 20_000 }, () => list.unlistedTry(randomBytes(16), T0)).filter((answer) => answer !== undefined);
    expect(taken).toEqual([]);
    for (const length of [0, 15, 17, 32]) {
      expect(list.unlistedTry(randomBytes(length), T0), String(length)).toBeUndefined();
    }
    const changed = Buffer.from(challenge);
    changed[15] = (changed[15] ?? 0) ^ 0x80;
    expect(list.unlistedTry(changed, T0)).toBeUndefined();
  });

  it("is answered as a row is: wrong until the millisecond its code would expire, whichever way the clock went, its fifth wrong try the last", () => {
    const list = listUnder();
    const made = T0 + 12_345;
    const challenge = list.unlistedChallenge(made);
    expect(list.unlistedTry(challenge, made - 86_400_000)).toBe("wrong_code");
    expect(tries(list, challenge, MAX_ATTEMPTS, made + CODE_MS - 1)).toEqual([...Array(MAX_ATTEMPTS - 1).fill("wrong_code"), "code_expired"]);
    const other = list.unlistedChallenge(made);
    expect([list.unlistedTry(other, made + CODE_MS - 1), list.unlistedTry(other, made + CODE_MS)]).toEqual(["wrong_code", "code_expired"]);
  });
});

describe("the tries held for unlisted challenges", () => {
  it("hold one for each challenge tried, none for one never tried, and let one go once it reads as expired", () => {
    const list = listUnder();
    const asked = Array.from({ length: 3 }, () => list.unlistedChallenge(T0));
    list.unlistedChallenge(T0);
    for (const challenge of asked) {
      list.unlistedTry(challenge, T0);
    }
    expect(list.triesHeld).toBe(3);
    expect(list.unlistedTry(asked[0] ?? new Uint8Array(), T0 + CODE_MS)).toBe("code_expired");
    expect(list.triesHeld).toBe(2);
  });

  it(`hold at most ${UNLISTED_TRIES_HELD}: past it the one tried first is dropped and reads as untried, and every later one is kept`, () => {
    const list = listUnder();
    const first = list.unlistedChallenge(T0);
    expect(tries(list, first, MAX_ATTEMPTS + 1, T0).at(-1)).toBe("code_expired");
    const second = list.unlistedChallenge(T0);
    list.unlistedTry(second, T0);
    for (let other = 2; other < UNLISTED_TRIES_HELD; other += 1) {
      list.unlistedTry(list.unlistedChallenge(T0 + 1), T0 + 1);
    }
    expect(list.triesHeld).toBe(UNLISTED_TRIES_HELD);
    list.unlistedTry(list.unlistedChallenge(T0 + 2), T0 + 2);
    expect(list.triesHeld).toBe(UNLISTED_TRIES_HELD);
    // The second, tried once before them, is still held: four more wrong codes burn it.
    expect(tries(list, second, MAX_ATTEMPTS, T0 + 2)).toEqual([...Array(MAX_ATTEMPTS - 1).fill("wrong_code"), "code_expired"]);
    // The first, burned before all of them, was dropped.
    expect(list.unlistedTry(first, T0 + 2)).toBe("wrong_code");
  });

  it("let expired ones go before a live one when full, so the live one keeps its count", () => {
    const list = listUnder();
    for (let other = 1; other < UNLISTED_TRIES_HELD; other += 1) {
      list.unlistedTry(list.unlistedChallenge(T0), T0);
    }
    const live = list.unlistedChallenge(T0 + 60_000);
    list.unlistedTry(live, T0 + 60_000);
    expect(list.triesHeld).toBe(UNLISTED_TRIES_HELD);
    list.unlistedTry(list.unlistedChallenge(T0 + CODE_MS), T0 + CODE_MS);
    expect(list.triesHeld).toBe(2);
    expect(tries(list, live, MAX_ATTEMPTS, T0 + CODE_MS)).toEqual([...Array(MAX_ATTEMPTS - 1).fill("wrong_code"), "code_expired"]);
  });
});
