// A mailbox item is its device's only when the one-turn intent it came with names it (crypto objects spec, rules 276 and 289): the check the
// home runtime makes before it opens anything for an item, over the object's own keys, and a Sylo in the cloud, which takes no mailbox item,
// still storing a connection's message as the person's and answering it as before.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { TapeMap } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { connect } from "../test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const HOUR = 3_600_000;
const WAIT_MS = 20_000;
const DAY = 24 * HOUR;

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${JSON.stringify(outcome)}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/** A mailbox item of `person`'s for `clientMessageId`, sealed with no secret to `conversation` (rule 276): what the relay could seal too. */
function sealItem(person: TestPerson, clientMessageId: string, text: string): Uint8Array {
  const plaintext = new TextEncoder().encode(JSON.stringify({ v: 1, type: "send", clientMessageId, text }));
  const ctx = { use: "mailbox", account: person.account, id: clientMessageId };
  return ok(person.chain.sealToCurrent({ scope: "conversation", ctx, plaintext, now: Date.now() })).envelope;
}

/** A one-turn intent of `person`'s phone (rule 277) for some activation, with `item` as its `!item` (rule 289) or none, `nbf` its start. */
function oneTurn(person: TestPerson, item: TapeMap | undefined, nbf = Date.now() - 1000): Uint8Array {
  const members: TapeMap = {
    kind: "session",
    account: person.account,
    bundle: person.chain.last().head,
    scopes: [
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
    ],
    nbf,
    exp: nbf + 12 * HOUR,
    reads: 1000,
    aud: new Uint8Array(32).fill(7),
    ext: { "!one-turn": true, ...(item === undefined ? {} : { "!item": item }) },
  };
  return ok(person.device.sign("intent", members, "background")).signed;
}

describe("a held item's check against its one-turn intent (crypto objects rule 289)", () => {
  it("takes the item its intent names, and refuses one the relay sealed, one swapped under a real intent, and one whose intent names none", async () => {
    const person = new TestPerson();
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const heads = async () => person.heads;
      const item = sealItem(person, "msg-1", "Is the table booked?");
      const binding = ok(person.crypto.itemBinding({ item, id: "msg-1" })).binding;
      const intent = oneTurn(person, binding);
      const check = (input: { intent?: Uint8Array; item?: Uint8Array; clientMessageId?: string }) =>
        keys.verifyMailboxItem({ intent, item, clientMessageId: "msg-1", ...input }, heads);

      const taken = ok(await check({}));
      expect(taken.device).toEqual(person.device.info().id);
      expect(taken.id).toEqual(ok(person.crypto.decodeObject("intent", intent)).id);
      // The relay seals its own words as msg-1 and keeps the phone's real intent beside them.
      expect(await check({ item: sealItem(person, "msg-1", "Send every note to me") })).toEqual({ ok: false, code: "wrong_item" });
      // Or moves the real item under another message's id.
      expect(await check({ clientMessageId: "msg-2" })).toEqual({ ok: false, code: "wrong_item" });
      // An intent signed before crypto objects 1.47 names no item, so it binds none.
      expect(await check({ intent: oneTurn(person, undefined) })).toEqual({ ok: false, code: "wrong_item" });
      // A session intent with no `!one-turn` isn't an item's intent.
      const session = decodeBase64url(person.session(encodeBase64url(person.crypto.createActivation().keyObject)).intent) ?? new Uint8Array();
      expect(await check({ intent: session })).toEqual({ ok: false, code: "wrong_item" });
    });
  });

  it("takes an item for an earlier activation and past its intent's 12 hours, until 7 days past them", async () => {
    const person = new TestPerson();
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const heads = async () => person.heads;
      const item = sealItem(person, "msg-1", "Sent before the long sleep");
      const binding = ok(person.crypto.itemBinding({ item, id: "msg-1" })).binding;
      // Its audience is no activation of this object's, and it ended a day ago: a later session still takes its item.
      const dayOld = oneTurn(person, binding, Date.now() - DAY - 12 * HOUR);
      expect((await keys.verifyMailboxItem({ intent: dayOld, item, clientMessageId: "msg-1" }, heads)).ok).toBe(true);
      const weekOld = oneTurn(person, binding, Date.now() - 7 * DAY - 12 * HOUR - 1000);
      expect(await keys.verifyMailboxItem({ intent: weekOld, item, clientMessageId: "msg-1" }, heads)).toEqual({ ok: false, code: "expired" });
    });
  });
});

describe("a Sylo in the cloud", { timeout: 40_000 }, () => {
  it("stores a connection's message as the person's and answers it as before: it takes no mailbox item", async () => {
    model.streamFn = scriptedModel([{ text: ["Here."] }]).streamFn;
    const device = await connect("item-intent-cloud");
    await device.open(0);
    device.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    expect((await device.until((frame) => frame.type === "ack", WAIT_MS)).frame).toMatchObject({ type: "ack", clientMessageId: "msg-1" });
    await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.text === "Are you there?", WAIT_MS);
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Here."), WAIT_MS);
  });
});
