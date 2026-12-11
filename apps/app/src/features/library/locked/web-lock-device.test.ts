// The web's LockDevice against a stand-in key page: what it asks (each op with exactly its members), what it makes of the answers, and that a refusal gives nothing.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { FakeKeyPage } from "../../web-device/fake-key-page";
import { KeyFrameClient } from "../../web-device/key-frame";
import { WebLockDevice } from "./web-lock-device";

const ORIGIN = STAGING_KEY_PAGE;
const lock = new Uint8Array(16).fill(1);
const kid = new Uint8Array(16).fill(2);
const ls = new Uint8Array(32).fill(3);
const activation = { id: new Uint8Array(32).fill(4), pk: new Uint8Array(32).fill(5) };
const b64 = encodeBase64url;

function setup(script: ConstructorParameters<typeof FakeKeyPage>[0]["script"]) {
  const page = new FakeKeyPage({ origin: ORIGIN, state: "unlocked", script });
  const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub });
  client.attach(page.window);
  const device = new WebLockDevice({ keys: client, lock: () => ({ lock, kid }), activation: () => activation });
  return { page, device };
}

describe("WebLockDevice", () => {
  it("unseals the lock from the key page's open, and keeps and forgets it there", async () => {
    const { page, device } = setup({ locked_open: { state: "unlocked", held: { lock: b64(lock), kid: b64(kid), ls: b64(ls) } } });
    expect(await device.unseal("open")).toEqual({ result: "passed", held: { lock, kid, ls } });
    expect(await device.keep({ lock, kid, ls })).toBe(true);
    await device.forget();
    expect(page.received.map((request) => request.op)).toEqual(["locked_open", "locked_keep", "locked_forget"]);
    expect(page.received[1]).toMatchObject({ lock: b64(lock), kid: b64(kid), ls: b64(ls) });
  });

  it("a cancelled check, a wrong passkey and nothing kept release nothing, each as its own result", async () => {
    for (const [code, result] of [
      ["cancelled", "cancelled"],
      ["wrong_passkey", "failed"],
      ["none", "none"],
      ["locked", "failed"],
    ] as const) {
      const { device } = setup({ locked_open: { code }, locked_keep: { code } });
      expect(await device.unseal("open")).toEqual({ result });
      expect(await device.keep({ lock, kid, ls })).toBe(false);
    }
    // an answer with no lock in it, or a damaged one, is a failure and not a pass
    expect(await setup({ locked_open: { state: "unlocked" } }).device.unseal("open")).toEqual({ result: "failed" });
    expect(await setup({ locked_open: { state: "unlocked", held: { lock: "!", kid: "!", ls: "!" } } }).device.unseal("open")).toEqual({ result: "failed" });
  });

  it("asks a move in and an opening signed with the lock, the items and, for an opening, the work and the activation's id", async () => {
    const { page, device } = setup({ locked_sign: { state: "unlocked", statement: b64(new Uint8Array([9, 9])) } });
    expect(await device.signPut({ lock, kid, items: ["a"], nbf: 10, exp: 20 })).toEqual({ ok: true, statement: new Uint8Array([9, 9]) });
    expect(await device.signOpen({ items: ["a", "b"], work: "turn-1", nbf: 10, exp: 20 })).toEqual({
      ok: true,
      statement: new Uint8Array([9, 9]),
      activation: activation.pk,
    });
    expect(page.received[0]).toEqual({
      v: 1,
      id: expect.any(String),
      op: "locked_sign",
      kind: "put",
      lock: b64(lock),
      kid: b64(kid),
      items: ["a"],
      nbf: 10,
      exp: 20,
    });
    expect(page.received[1]).toMatchObject({ kind: "open", work: "turn-1", activation: b64(activation.id), items: ["a", "b"] });
  });

  it("returns no statement when the key page refuses, or the lock or the activation is not known", async () => {
    expect(await setup({ locked_sign: { code: "cancelled" } }).device.signPut({ lock, kid, items: ["a"], nbf: 1, exp: 2 })).toEqual({
      ok: false,
      reason: "cancelled",
    });
    expect(await setup({ locked_sign: { state: "unlocked" } }).device.signPut({ lock, kid, items: ["a"], nbf: 1, exp: 2 })).toEqual({
      ok: false,
      reason: "failed",
    });
    const page = new FakeKeyPage({ origin: ORIGIN, state: "unlocked", script: {} });
    const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub });
    client.attach(page.window);
    const bare = new WebLockDevice({ keys: client, lock: () => undefined, activation: () => undefined });
    expect(await bare.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "closed" });
    expect(page.received).toEqual([]);
  });
});
