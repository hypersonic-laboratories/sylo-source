// The key page over the crypto core's own web-device operations (PR7w: sealRest, openRest, the web proofs and the retire statement), not the
// fake of core.fixture.ts. It runs where the module has them and is skipped where it does not, so this file passes before and after PR7w lands.
import { SyloCrypto } from "@sylo/crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { b64 } from "./chats-protocol.ts";
import { FakeTalk, fakeTalkCore, fakeWrap } from "./core.fixture.ts";
import { realCore, type WebTalkCore } from "./core.ts";
import { harness } from "./harness.fixture.ts";

const real = realCore(SyloCrypto.instantiate(await loadKeyPageModule(), { environment: "staging" }));
const available = real !== undefined;
/** Whether the module has the core's device-cache seal for a web device's store of chats (rule 199; the client protocol's rule 1176). */
const sealsChats = real?.talk?.sealChats !== undefined && real.talk.openChats !== undefined;

describe.skipIf(!available)("the key page over the real core", () => {
  it("joins, locks, unlocks again over the same storage with one assertion, and registers by a proof the entry's background key made", async () => {
    const h = await harness({ core: "real" });
    expect(await h.page.join("Chrome on MacBook Pro")).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(h.world.registered).toHaveLength(1);
    expect(h.world.asked).toContain("put_device 200");
    h.page.lock();
    expect(h.page.vault).toBeUndefined();
    const again = await harness({ core: "real", store: h.store, world: h.world });
    again.authenticator.credentials.push(...h.authenticator.credentials);
    expect(await again.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(again.authenticator.calls.map((call) => call.kind)).toEqual(["get"]);
  });

  it("holds chats on a module of core 7: a wrap the core doesn't open leaves the page unlocked, with no chats and nothing kept", async () => {
    const h = await harness({ core: "real" });
    expect(h.core?.talk).toBeDefined();
    expect(await h.page.join("Chrome on MacBook Pro")).toMatchObject({ ok: true, result: { state: "unlocked" } });
    // Bytes that aren't a talk wrap to this device's recipient: the core refuses them by a code, and the unlock goes on.
    h.world.talkWraps = [{ rotations: 0, n: 1, envelope: new Uint8Array(120).fill(1) }];
    h.page.lock();
    expect(await h.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(h.world.asked).toContain("get_talk_wraps 200");
    expect(await h.page.chats({ op: "talk_numbers" })).toEqual({ ok: false, code: "no_chats" });
    expect(await h.store.get("sealed-talk")).toBeUndefined();
    expect(await h.store.get("talk-refused")).toBeUndefined();
  });

  it("retires with a statement the phone's chain verifies as a device's retire, and leaves nothing stored", async () => {
    const h = await harness({ core: "real" });
    await h.page.join("Chrome on MacBook Pro");
    expect(await h.page.retire()).toEqual({ ok: true, result: { state: "empty" } });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(h.world.cancels).toHaveLength(1);
    const verified = h.world.phone.chain.verifyCancel(h.world.cancels[0] ?? new Uint8Array(), h.world.clock());
    expect(verified).toMatchObject({ ok: true, names: "device" });
    expect(h.store.entries.size).toBe(0);
  });

  it.skipIf(!sealsChats)("seals and opens the store of chats with the core's own seal once unlocked with chats, and refuses while locked", async () => {
    // No real talk wrap can be made here (that needs the test build's `talk.seal_wrap`), so the wraps are the fake's; the store's seal is the core's.
    const fake = new FakeTalk();
    const talk = (core: WebTalkCore | undefined): WebTalkCore => {
      const { sealChats, openChats } = core ?? {};
      return { ...fakeTalkCore(fake, { cache: false }), ...(sealChats && openChats ? { sealChats, openChats } : {}) };
    };
    const h = await harness({ core: "real", talk });
    expect(await h.page.join("Chrome on MacBook Pro")).toMatchObject({ ok: true, result: { state: "unlocked" } });
    const device = h.page.vault?.device ?? new Uint8Array();
    const plaintext = new TextEncoder().encode("what waits to be sent");
    // Unlocked, but holding no talk secret yet: no chats, so no store.
    expect(await h.page.chats({ op: "chats_seal", slot: "outbox:1", plaintext })).toEqual({ ok: false, code: "no_chats" });

    fake.device = device;
    h.world.talkWraps = [{ rotations: 0, n: 1, envelope: fakeWrap({ device, rotations: 0, n: 1, t: new Uint8Array(32).fill(0xa1) }) }];
    h.page.lock();
    expect(await h.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    const sealed = await h.page.chats({ op: "chats_seal", slot: "outbox:1", plaintext });
    const envelope = decodeBase64url((sealed as { result?: { chats?: { sealed?: string } } }).result?.chats?.sealed ?? "") ?? new Uint8Array();
    expect(envelope.length).toBeGreaterThan(plaintext.length);
    const opened = await h.page.chats({ op: "chats_open", slot: "outbox:1", envelope });
    expect(opened).toMatchObject({ ok: true, result: { chats: { plaintext: b64(plaintext) } } });
    expect(await h.page.chats({ op: "chats_open", slot: "outbox:2", envelope })).toMatchObject({ ok: true, result: { chats: { refused: "wrong_context" } } });

    // It is rule 199's envelope: the phone's core opens it under `vault` with the browser's id and the slot.
    const { phone } = h.world;
    const ctx = { use: "device-cache", device: b64(device), slot: "outbox:1" };
    expect(phone.device.open({ chain: phone.chain, scope: "vault", ctx, envelope, authenticated: true })).toEqual({ ok: true, plaintext, authenticated: true });

    // Locked, the page seals and opens nothing; unlocked again, what it sealed opens, as on the next visit.
    h.page.lock();
    expect(await h.page.chats({ op: "chats_seal", slot: "outbox:1", plaintext })).toEqual({ ok: false, code: "locked" });
    expect(await h.page.chats({ op: "chats_open", slot: "outbox:1", envelope })).toEqual({ ok: false, code: "locked" });
    expect(await h.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(await h.page.chats({ op: "chats_open", slot: "outbox:1", envelope })).toMatchObject({ ok: true, result: { chats: { plaintext: b64(plaintext) } } });
  });
});
