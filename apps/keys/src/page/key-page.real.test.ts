// The key page over the crypto core's own web-device operations (PR7w: sealRest, openRest, the web proofs and the retire statement), not the
// fake of core.fixture.ts. It runs where the module has them and is skipped where it does not, so this file passes before and after PR7w lands.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { realCore } from "./core.ts";
import { harness } from "./harness.fixture.ts";

const available = realCore(SyloCrypto.instantiate(await loadModule(), { environment: "staging" })) !== undefined;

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
});
