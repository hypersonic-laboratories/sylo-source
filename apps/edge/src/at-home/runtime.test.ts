// What pays for a home's paid call (the home spec, rule 26), as the runtime chooses it per call: a routine's run under the release its
// computer's keeper made pays with that release's home receipt and its routine, for a turn and a token's renewal alike, and nothing pays for
// what only a person connected may ask (transcription, a code's exchange) while no channel is open. And which of the agent's notices change anything.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { HOME_RECEIPTS } from "../keyrelease.ts";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { dump } from "../test-package.ts";
import { HeldMail } from "./mailbox.ts";
import { HomeRuntime, type RuntimeHost } from "./runtime.ts";

const HOUR = 3_600_000;

function bytes(text: string): Uint8Array {
  return decodeBase64url(text) ?? new Uint8Array();
}

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${JSON.stringify(outcome)}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/** What a runtime over `keys` takes from its object, with nothing bound: no keeper, no edge, so nothing it asks leaves. */
function hostOver(keys: SyloKeys, heads: readonly Uint8Array[]): RuntimeHost {
  const nothing = () => undefined;
  return {
    env: {},
    keys,
    heads: async () => heads,
    log: nothing,
    now: () => Date.now(),
    version: "0",
    storageVersion: 1,
    cancelled: () => [],
    release: async () => ({ ok: false, code: "unavailable" }),
    link: async () => ({ ok: false, code: "unavailable" }),
    accept: async () => undefined,
    answer: () => false,
    take: async () => undefined,
    oneTurn: async () => "unavailable",
    checkItem: async () => undefined,
    openItem: nothing,
    admit: async () => "invalid",
    quiet: () => true,
    seal: nothing,
    spent: nothing,
    connectCode: async () => undefined,
    ledger: () => undefined,
    homeState: nothing,
    holding: () => false,
    leaving: () => false,
    takeTail: async () => ({ package: "AAAAAAAAAAAAAAAAAAAAAA", refused: "not_moving" }),
    takeBox: async () => ({ refused: "no_box" }),
    restart: nothing,
    awaitingTail: () => false,
    notHome: () => undefined,
    noTail: nothing,
  };
}

/** A runtime over `keys` with nothing bound. */
function runtimeOver(keys: SyloKeys, heads: readonly Uint8Array[]): HomeRuntime {
  return new HomeRuntime(hostOver(keys, heads));
}

describe("the authority a home's call carries", () => {
  it("is a routine's home receipt and its routine for the run's turn and a token's renewal, and none for a person's own asks", async () => {
    const person = new TestPerson();
    const { device, crypto: core, account } = person;
    const now = Date.now();
    const id = device.info().id;
    const statement = ok(device.sign("home", { account, prev: person.chain.last().head, seq: 1, to: id, at: now - HOUR }, "passcode")).signed;
    const home = ok(device.signHomeHead({ chain: person.chain, statement, home: id, at: now - HOUR })).head;
    ok(person.chain.extend(home));
    const heads = [...person.heads, home];
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", account, state.storage);
      expect(await keys.loadChain(async () => heads)).toBe(true);
      const runtime = runtimeOver(keys, heads);
      expect(runtime.authority("turn")).toBeUndefined();

      const routine = person.routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      const scopes = ok(device.homeReleaseScopes({ chain: person.chain, intent: routine.bytes })).scopes;
      const activation = bytes(keys.activationKey);
      const members = {
        account,
        bundle: person.chain.last().head,
        seq: 1,
        intent: routine.id,
        aud: ok(core.decodeObject("activation-key", activation)).id,
        scopes: scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
        due: now,
        at: now,
      };
      const receipt = ok(device.sign("home-receipt", members, "background")).signed;
      const receiptId = ok(core.decodeObject("home-receipt", receipt)).id;
      const release = ok(device.sealHomeRelease({ chain: person.chain, activationKey: activation, receipt: receiptId, scopes })).release;
      ok(keys.openRelease({ receipt, release, intent: routine.bytes, keySet: HOME_RECEIPTS }));

      const paid = { receipt: encodeBase64url(receipt), routine: encodeBase64url(routine.bytes) };
      expect(runtime.authority("turn")).toEqual(paid);
      expect(runtime.authority("background")).toEqual(paid);
      expect(runtime.authority("oauth_token")).toEqual(paid);
      // A voice message, a Connect Link and a revocation wait for the person.
      expect(runtime.authority("transcription")).toBeUndefined();
      expect(runtime.authority("composio_link")).toBeUndefined();
      expect(runtime.authority("oauth_revoke")).toBeUndefined();
      runtime.stop();
    });
  });
});

describe("the mailbox at home", () => {
  it("keeps nothing of a held item in the object's storage, so no package carries one: the relay holds it until the receipt", async () => {
    const person = new TestPerson();
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      expect(await keys.loadChain(async () => person.heads)).toBe(true);
      const before = dump(state.storage);
      const mail = new HeldMail(keys);
      const routine = person.routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      const item = { clientMessageId: "held-1", at: Date.now(), item: new Uint8Array([1]), intent: routine.bytes, keys: new Uint8Array([2]) };
      expect(mail.take(item)).toBe("taken");
      mail.spend(new Uint8Array(32).fill(4));
      expect(mail.held().map((each) => each.clientMessageId)).toEqual(["held-1"]);
      expect(dump(state.storage)).toEqual(before);
      // Another account's item is refused, as the relay is told.
      const other = new TestPerson().routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      expect(mail.take({ ...item, clientMessageId: "held-2", intent: other.bytes })).toBe("wrong_account");
      mail.clear();
      expect(mail.held()).toEqual([]);
    });
  });
});

describe("the agent's start notice", () => {
  it("changes something only when the timers or the tunnel start, not with each health check that finds them running", async () => {
    const person = new TestPerson();
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const tried: string[] = [];
      // A relay out of reach: each tunnel is refused, and the next waits for its retry.
      const edge = {
        fetch: async (input: RequestInfo | URL) => {
          tried.push(String(input));
          return new Response(null, { status: 503 });
        },
      };
      const runtime = new HomeRuntime({
        ...hostOver(keys, person.heads),
        env: { HOME_EDGE: edge as unknown as Fetcher, HOME_EDGE_ORIGIN: "https://edge.example.invalid" },
      });
      expect(runtime.notice("start")).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(tried).toHaveLength(1);
      expect(runtime.notice("start")).toBe(false);
      expect(runtime.notice("start")).toBe(false);
      expect(tried).toHaveLength(1);
      // Asleep, nothing runs: the next start starts it all again.
      expect(runtime.notice("sleep")).toBe(true);
      expect(runtime.notice("start")).toBe(true);
      expect(runtime.notice("wake")).toBe(true);
      runtime.stop();
    });
  });
});
