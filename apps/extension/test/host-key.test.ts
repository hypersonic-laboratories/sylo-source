// The signing of a paired extension's fill key: what it asks the filler to sign, until when, and that a key it cannot sign is no offer.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { HostKeyInput } from "../../browser/src/broker/filler.ts";
import { hostKeyMaker, SIGNED_KEY_MS } from "../src/host-key.ts";
import type { LinkStore } from "../src/link.ts";
import type { OwnAddress } from "../src/pair-build.ts";

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const ACCOUNT = new Uint8Array(32).fill(1);
const GRANT = new Uint8Array(32).fill(2);
const BROWSER = new Uint8Array(65).fill(3);

function store(items: Record<string, unknown>): LinkStore {
  return { get: async (keys) => Object.fromEntries(keys.map((key) => [key, items[key]])), set: async () => undefined, remove: async () => undefined };
}

const EDGE = "wss://edge.example.com/box";
const own: readonly OwnAddress[] = [{ edge: EDGE, api: "https://api.example.com" }];

const paired = (exp: number = NOW + 604_800_000, edge = EDGE) => ({
  link: { edge, token: "t", hostId: encodeBase64url(GRANT), grant: "grant-text", exp },
  "pairing.account": encodeBase64url(ACCOUNT),
});

function filler(answer: { ok: true; signed: Uint8Array } | { ok: false; code: string } | undefined) {
  const asked: { run: string; input: HostKeyInput }[] = [];
  return {
    asked,
    signedKey: (run: string, input: HostKeyInput) => {
      asked.push({ run, input });
      return answer === undefined ? undefined : Promise.resolve(answer);
    },
  };
}

const session = { publicKey: BROWSER, sign: async () => new Uint8Array(64) };

describe("a paired extension's signed fill key", () => {
  it("asks the filler to sign under the account, the grant's id and the session key, for ten minutes, and returns the grant with it", async () => {
    const make = hostKeyMaker({ own, store: store(paired()), sessionKey: async () => session, now: () => NOW });
    const signed = new Uint8Array([9, 9]);
    const f = filler({ ok: true, signed });
    expect(await make("run-7", f)).toEqual({ signed, grant: "grant-text" });
    expect(f.asked).toEqual([{ run: "run-7", input: { account: ACCOUNT, grant: GRANT, browser: BROWSER, exp: NOW + SIGNED_KEY_MS } }]);
  });

  it("ends no later than the grant", async () => {
    const make = hostKeyMaker({ own, store: store(paired(NOW + 60_000)), sessionKey: async () => session, now: () => NOW });
    const f = filler({ ok: true, signed: new Uint8Array([1]) });
    await make("run-7", f);
    expect(f.asked[0]?.input.exp).toBe(NOW + 60_000);
  });

  it("signs nothing for a link another build made: its grant is not this build's to sign for", async () => {
    const make = hostKeyMaker({
      own,
      store: store(paired(NOW + 604_800_000, "wss://edge.example.invalid/box")),
      sessionKey: async () => session,
      now: () => NOW,
    });
    const f = filler({ ok: true, signed: new Uint8Array([1]) });
    expect(await make("run-7", f)).toBeUndefined();
    expect(f.asked).toEqual([]);
  });

  it("signs nothing without a grant, as a development link has none", async () => {
    const dev = { link: { edge: "wss://edge.example.com/box", token: "t", hostId: "dev", secret: "s" } };
    const make = hostKeyMaker({ own, store: store(dev), sessionKey: async () => session, now: () => NOW });
    const f = filler({ ok: true, signed: new Uint8Array([1]) });
    expect(await make("run-7", f)).toBeUndefined();
    expect(f.asked).toEqual([]);
  });

  it("fails rather than offer an unsigned key: no session key, no account, a core that refuses, or a run with no key", async () => {
    const f = filler({ ok: true, signed: new Uint8Array([1]) });
    await expect(hostKeyMaker({ own, store: store(paired()), sessionKey: async () => undefined, now: () => NOW })("run-7", f)).rejects.toThrow();
    await expect(hostKeyMaker({ own, store: store({ link: paired().link }), sessionKey: async () => session, now: () => NOW })("run-7", f)).rejects.toThrow();
    const make = hostKeyMaker({ own, store: store(paired()), sessionKey: async () => session, now: () => NOW });
    await expect(make("run-7", filler({ ok: false, code: "unknown_key" }))).rejects.toThrow("unknown_key");
    await expect(make("run-7", filler(undefined))).rejects.toThrow();
  });
});
