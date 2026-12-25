// The epoch name `talk-box` at the backend (crypto objects rule 371): a head lists it beside the scopes, and the backend stores nothing under
// it. The chain's part is the real core's; the reserved space and a scope wrap are the fake core's heads, as in rotation.test.ts and
// web-device.test.ts.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { wasmCore } from "../core-wasm.ts";
import { bearer, devSignIn, json, startBackend, type TestBackend } from "../test/backend.ts";
import { instance } from "../test/core.ts";
import { FAKE_SCOPES, fakeEnvelope, fakeHead, fakeHeadId, fakeRecipient } from "../test/fake-core.ts";
import { deviceId, postHead } from "../test/fake-requests.ts";
import { approver, approverWrite, b64, PHONE, pairingBackend, WEB_DEVICE } from "../test/pairing.ts";
import { PLAIN_MAX_SCOPES } from "./bundle.ts";
import { ChainCache } from "./chains.ts";
import { entryOf, epochOf, rotatedOf, writableOf } from "./epochs.ts";

const TALK_BOX = "talk-box";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

function kept(backend: TestBackend): TestBackend {
  backends.push(backend);
  return backend;
}

describe("a head that lists talk-box", () => {
  it("is stored as any head is, and its entry answers for its own name alone", async () => {
    const phone = await instance("local");
    const core = wasmCore(await instance("local"));
    const backend = kept(await startBackend({ core }));
    const at = backend.clock.now;
    const device = phone.createDevDevice();
    const made = device.genesis({ at, epochs: [{ scope: "core", epoch: 1, from: at }] });
    if (!made.ok) {
      throw new Error(made.code);
    }
    const opened = phone.openChain({ heads: [made.head], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const last = opened.chain.last();
    const signed = device.signHead({
      seq: 1,
      account: last.account,
      prev: last.head,
      at: at + 1,
      devices: [device.deviceEntry()],
      scopes: [device.epochEntry({ scope: "core", epoch: 1, from: at }), device.epochEntry({ scope: TALK_BOX, epoch: 1, from: at })],
    });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    const genesis = core.decodeBundleHead(made.head);
    const user = await devSignIn(backend, "dev-test", genesis.ok ? { identity: genesis.identity } : {});
    for (const [seq, head] of [made.head, signed.head].entries()) {
      const answer = await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]));
      expect(answer.json).toMatchObject({ seq });
    }

    const decoded = core.decodeBundleHead(signed.head);
    expect(decoded.ok && decoded.epochs).toEqual([
      { scope: "core", epoch: 1 },
      { scope: TALK_BOX, epoch: 1 },
    ]);
    await new ChainCache(core).with(backend.pool, user.user, async (held) => {
      if (held?.ok !== true) {
        throw new Error("the chain isn't held");
      }
      const entries = held.chain.epochs();
      const talk = entries.find((entry) => entry.scope === TALK_BOX);
      const kid = talk?.kid ?? new Uint8Array();
      expect(talk).toMatchObject({ epoch: 1, kem: 32 });
      expect(entryOf(entries, kid)).toBe(talk);
      // A record is of the scope it is stored under, so one sealed to this name's key is of no epoch of `core`.
      expect(epochOf(entries, "core", kid)).toBeNull();
      const writable = writableOf(entries, "core", at + 2, rotatedOf(held.chain));
      expect(writable.map((entry) => entry.kid)).toEqual([entries.find((entry) => entry.scope === "core")?.kid]);
    });
  });

  it("counts as one of the 240 names a plain head may bring a chain to", async () => {
    const backend = kept(await startBackend());
    const user = await devSignIn(backend);
    const routine = (index: number) => ({ scope: `routine:${String(index).padStart(22, "0")}`, epoch: 1 });
    const names = Array.from({ length: PLAIN_MAX_SCOPES }, (_, index) => routine(index));
    const talk = { scope: TALK_BOX, epoch: 1 };
    const [phone, idOf] = [deviceId(1), (head: Uint8Array) => encodeBase64url(fakeHeadId(head))];
    const genesis = fakeHead({ seq: 0, devices: [phone], biometric: true, epochs: names.slice(1) });
    expect((await postHead(backend, user.token, genesis)).status).toBe(200);
    // One name of room: the last one goes to a routine here, and `talk-box` is then one too many.
    const full = fakeHead({ seq: 1, devices: [phone], prev: idOf(genesis), epochs: names });
    expect((await postHead(backend, user.token, full)).status).toBe(200);
    const more = fakeHead({ seq: 2, devices: [phone], prev: idOf(full), epochs: [...names, talk] });
    expect((await postHead(backend, user.token, more)).json).toEqual({ error: "quota_exceeded" });

    const other = kept(await startBackend());
    const roomy = await devSignIn(other);
    expect((await postHead(other, roomy.token, genesis)).status).toBe(200);
    const last = fakeHead({ seq: 1, devices: [phone], prev: idOf(genesis), epochs: [...names.slice(1), talk] });
    expect((await postHead(other, roomy.token, last)).status).toBe(200);
  });

  it("gives a web device no wrap of it, and takes no record under it", async () => {
    const { backend } = await pairingBackend();
    kept(backend);
    const phone = await approver(backend, "dev-a", [PHONE, WEB_DEVICE], [WEB_DEVICE]);
    const listed = [...FAKE_SCOPES, TALK_BOX].map((scope) => ({ scope, epoch: 1 }));
    const head = { seq: 1, devices: [PHONE, WEB_DEVICE], web: [WEB_DEVICE], webUntil: [backend.clock.now + 60_000], epochs: listed };
    expect((await postHead(backend, phone.user.token, fakeHead(head))).status).toBe(200);
    const recipient = fakeRecipient(WEB_DEVICE);
    const put = (scope: string) => {
      const ctx = { use: "scope-wrap", account: phone.account, device: new Uint8Array(Buffer.from(WEB_DEVICE, "base64url")), scope, epoch: 1 };
      const envelope = b64(fakeEnvelope({ kid: recipient.kid, kem: recipient.kem, ctx }));
      return approverWrite(backend, phone, json("PUT", `/v1/scope-wraps/${WEB_DEVICE}/${scope}/1`, { envelope }));
    };
    expect((await put("vault")).json).toEqual({});
    expect((await put(TALK_BOX)).json).toEqual({ error: "invalid_request" });
    const records = (scope: string) => backend.send({ method: "GET", target: `/v1/records/${scope}/note`, headers: [bearer(phone.user.token)] });
    expect((await records("core")).status).toBe(200);
    expect((await records(TALK_BOX)).json).toEqual({ error: "invalid_request" });
  });
});
