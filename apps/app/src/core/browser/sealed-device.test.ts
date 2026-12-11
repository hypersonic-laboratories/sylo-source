import { type CancelRecord, type PlatformDevice, type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type Keyholder, keyAlias, platformKeyholder } from "../device/keyholder.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { sealedViewDevice } from "./sealed-device.ts";

const T0 = 1_790_000_000_000;
const subtle = globalThis.crypto.subtle;
type Pair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

async function keyPair(): Promise<{ readonly pair: Pair; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as Pair;
  return { pair, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}

/**
 * A phone: a platform device whose keys a stand-in for the phone's key module holds, behind the app's own keyholder. The module records every
 * check of the person it shows, so a test can see that none was.
 */
async function setup() {
  const module = await loadModule();
  const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
  const extension = SyloCrypto.instantiate(module, { environment: "staging" });
  const keys = fakeKeys();
  const tag = "test";
  const background = await keys.generate(keyAlias(tag, "background"), "background");
  const biometric = await keys.generate(keyAlias(tag, "biometric"), "biometric");
  const device = ok(
    crypto.createDevice({
      keys: [
        { role: "background", pk: background.publicKey },
        { role: "biometric", pk: biometric.publicKey },
      ],
    }),
  ).device as PlatformDevice;
  const head = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const account = ok(crypto.openChain({ heads: [head], pinned: null })).account;
  const keyholder = platformKeyholder(device, keys, tag);
  return { crypto, extension, keyholder, account, head, prompts: keys.prompts };
}

describe("the device's side of a sealed view", () => {
  it("signs an offer for the verified computer's key with the background key, asking nobody, which that extension accepts and no other does", async () => {
    const { crypto, extension, keyholder, account, head, prompts } = await setup();
    const session = await keyPair();
    const device = sealedViewDevice({
      crypto,
      keyholder,
      account,
      computer: (host) => (host === "grant-1" ? { label: "Bison", browser: session.pk } : undefined),
      forget: () => undefined,
    });
    expect(device.computer("grant-1")?.browser).toEqual(session.pk);
    const begun = await device.begin({ view: "view-1", run: "run-1", host: "grant-1", now: T0 });
    if (begun === undefined || "lacks" in begun) {
      throw new Error("no offer");
    }
    // Watching the person's own Chrome asks for no fingerprint, face or passcode.
    expect(prompts).toEqual([]);
    const accepted = extension.acceptView({ offer: begun.offer, head, view: "view-1", run: "run-1", browser: session.pk, now: T0 + 1000 });
    expect(accepted.ok).toBe(true);
    // Another extension of the account, another view, another run: each refuses it.
    const another = await keyPair();
    expect(extension.acceptView({ offer: begun.offer, head, view: "view-1", browser: another.pk, now: T0 + 1000 }).ok).toBe(false);
    const fresh = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
    expect(fresh.acceptView({ offer: begun.offer, head, view: "view-2", browser: session.pk, now: T0 + 1000 })).toEqual({ ok: false, code: "wrong_context" });
    expect(fresh.acceptView({ offer: begun.offer, head, view: "view-1", run: "run-2", browser: session.pk, now: T0 + 1000 })).toEqual({
      ok: false,
      code: "wrong_run",
    });
  });

  it("makes no view for a host that is none of the grants this device made, and asks nobody", async () => {
    const { crypto, keyholder, account, prompts } = await setup();
    const session = await keyPair();
    const none = sealedViewDevice({ crypto, keyholder, account, computer: () => undefined, forget: () => undefined });
    expect(none.computer("grant-1")).toBeUndefined();
    expect(await none.begin({ view: "view-1", run: "run-1", host: "grant-1", now: T0 })).toBeUndefined();
    // The cloud chooses only among the person's own computers, by the id of the grant: another id gets nothing.
    const device = sealedViewDevice({
      crypto,
      keyholder,
      account,
      computer: (host) => (host === "grant-1" ? { label: "Bison", browser: session.pk } : undefined),
      forget: () => undefined,
    });
    expect(await device.begin({ view: "view-1", run: "run-1", host: "grant-2", now: T0 })).toBeUndefined();
    expect(prompts).toEqual([]);
  });

  it("makes no view when the background key can't sign, and never falls back to asking the person", async () => {
    const { crypto, keyholder, account, prompts } = await setup();
    const session = await keyPair();
    const failing = { ...keyholder, background: () => ({ ok: false, code: "key_unavailable" }) } as unknown as Keyholder;
    const device = sealedViewDevice({
      crypto,
      keyholder: failing,
      account,
      computer: () => ({ label: "Bison", browser: session.pk }),
      forget: () => undefined,
    });
    expect(await device.begin({ view: "view-1", run: "run-1", host: "grant-1", now: T0 })).toBeUndefined();
    expect(prompts).toEqual([]);
  });

  describe("a grant the offer carries (client protocol rule 766)", () => {
    const life = 3_600_000;

    /** A `hands` grant the way an approving device writes one (`#approveHands`): its background key signs it, naming the extension's session key. */
    async function granted(
      who: Awaited<ReturnType<typeof setup>>,
      over: { readonly browser?: Uint8Array; readonly exp?: number; readonly kind?: string } = {},
    ) {
      const session = await keyPair();
      const browser = over.browser ?? session.pk;
      // the bundle a grant names is the id of the head it was signed under, as `#approveHands` writes it (`chain.last().head`)
      const bundle = ok(who.crypto.openChain({ heads: [who.head], pinned: null })).chain.last().head;
      const signed = ok(
        who.keyholder.background("intent", {
          kind: over.kind ?? "hands",
          account: who.account,
          bundle,
          // a web grant names the scopes it opens and its budgets; a hands grant opens nothing
          scopes: over.kind === "web" ? [{ scope: "core", epoch: 1 }] : [],
          ...(over.kind === "web" ? { reads: 1_000_000, releases: 100_000 } : {}),
          nbf: T0,
          exp: over.exp ?? T0 + life,
          browser,
          ext: { label: "Work Mac" },
        }),
      ).signed;
      const id = ok(who.crypto.decodeObject("intent", signed)).id;
      return { hands: encodeBase64url(signed), host: encodeBase64url(id), browser, session };
    }

    /** The viewing device: its own chain and cancel records, and no grant of its own made, so only an offer's grant can name a computer. */
    function viewer(who: Awaited<ReturnType<typeof setup>>, cancelled: readonly CancelRecord[] = [], clock: { now: number } = { now: T0 + 10 }) {
      const chain = ok(who.crypto.openChain({ heads: [who.head], pinned: null })).chain;
      return sealedViewDevice({
        crypto: who.crypto,
        keyholder: who.keyholder,
        account: who.account,
        computer: () => undefined,
        forget: () => undefined,
        verifyHands: (grant, now) => chain.verifyIntent({ intent: grant, now, cancelled, as: "reader" }),
        now: () => clock.now,
      });
    }

    it("takes the extension's key and name from a grant its own chain verifies, which that extension then accepts an offer for", async () => {
      const world = await setup();
      const { hands, host, browser } = await granted(world);
      const device = viewer(world);
      expect(device.computer(host)).toBeUndefined();
      await device.accept?.(host, hands, T0 + 10);
      expect(device.computer(host)).toEqual({ label: "Work Mac", browser });
      const begun = await device.begin({ view: "view-1", run: "run-1", host, now: T0 + 10 });
      if (begun === undefined || "lacks" in begun) {
        throw new Error("no offer");
      }
      expect(world.prompts).toEqual([]);
      expect(world.extension.acceptView({ offer: begun.offer, head: world.head, view: "view-1", run: "run-1", browser, now: T0 + 1000 }).ok).toBe(true);
    });

    it("refuses a grant whose id is not the host the run works on, and keeps the key of the other real Chrome out", async () => {
      const world = await setup();
      const mine = await granted(world);
      const other = await granted(world);
      const device = viewer(world);
      // The cloud offers the grant of a different real Chrome of the same person for this run's host: its key is not used.
      await device.accept?.(mine.host, other.hands, T0 + 10);
      expect(device.computer(mine.host)).toBeUndefined();
      expect(await device.begin({ view: "view-1", run: "run-1", host: mine.host, now: T0 + 10 })).toBeUndefined();
    });

    it("refuses an expired grant, and stops using one that runs out after it was taken", async () => {
      const world = await setup();
      const old = await granted(world, { exp: T0 + 1000 });
      const expired = viewer(world);
      await expired.accept?.(old.host, old.hands, T0 + 2000);
      expect(expired.computer(old.host)).toBeUndefined();
      const lasting = await granted(world, { exp: T0 + 5000 });
      const clock = { now: T0 + 10 };
      const device = viewer(world, [], clock);
      await device.accept?.(lasting.host, lasting.hands, clock.now);
      expect(device.computer(lasting.host)?.browser).toEqual(lasting.browser);
      clock.now = T0 + 5000;
      expect(device.computer(lasting.host)).toBeUndefined();
    });

    it("refuses a grant this device's records cancelled", async () => {
      const world = await setup();
      const { hands, host } = await granted(world);
      const id = ok(world.crypto.decodeObject("intent", decodeBase64url(hands) ?? new Uint8Array())).id;
      const device = viewer(world, [{ intent: id }]);
      await device.accept?.(host, hands, T0 + 10);
      expect(device.computer(host)).toBeUndefined();
    });

    it("refuses a grant signed by a device its chain does not list", async () => {
      const world = await setup();
      const foreign = await setup();
      const { hands, host } = await granted(foreign);
      const device = viewer(world);
      await device.accept?.(host, hands, T0 + 10);
      expect(device.computer(host)).toBeUndefined();
    });

    it("refuses an intent that is not a hands grant, and bytes that are no grant at all", async () => {
      const world = await setup();
      const web = await granted(world, { kind: "web" });
      const device = viewer(world);
      await device.accept?.(web.host, web.hands, T0 + 10);
      expect(device.computer(web.host)).toBeUndefined();
      await device.accept?.(web.host, "AAAA", T0 + 10);
      await device.accept?.(web.host, "not base64url!", T0 + 10);
      expect(device.computer(web.host)).toBeUndefined();
    });

    it("takes no grant when the edge sends none, forgets one an earlier offer left, and keeps to the grants this device made itself", async () => {
      const world = await setup();
      const { hands, host } = await granted(world);
      const device = viewer(world);
      await device.accept?.(host, hands, T0 + 10);
      expect(device.computer(host)).toBeDefined();
      // The next offer decides again: with no grant, nothing carries over.
      await device.accept?.(host, undefined, T0 + 20);
      expect(device.computer(host)).toBeUndefined();
      // A device that made the grant itself still watches an edge that sends none.
      const session = await keyPair();
      const own = sealedViewDevice({
        crypto: world.crypto,
        keyholder: world.keyholder,
        account: world.account,
        computer: (id) => (id === host ? { label: "Bison", browser: session.pk } : undefined),
        forget: () => undefined,
      });
      await own.accept?.(host, undefined, T0 + 10);
      expect(own.computer(host)).toEqual({ label: "Bison", browser: session.pk });
      // and a device with no way to check a grant takes none
      const unchecked = sealedViewDevice({
        crypto: world.crypto,
        keyholder: world.keyholder,
        account: world.account,
        computer: () => undefined,
        forget: () => undefined,
      });
      await unchecked.accept?.(host, hands, T0 + 10);
      expect(unchecked.computer(host)).toBeUndefined();
    });

    it("lets the person's rename of that Chrome win over the name its grant was signed with", async () => {
      const world = await setup();
      const { hands, host } = await granted(world);
      const device = sealedViewDevice({
        crypto: world.crypto,
        keyholder: world.keyholder,
        account: world.account,
        computer: () => undefined,
        forget: () => undefined,
        verifyHands: (grant, now) => ok2(world, grant, now),
        named: () => "Studio Mac",
        now: () => T0 + 10,
      });
      await device.accept?.(host, hands, T0 + 10);
      expect(device.computer(host)?.label).toBe("Studio Mac");
    });
  });
});

function ok2(world: Awaited<ReturnType<typeof setup>>, grant: Uint8Array, now: number) {
  const chain = ok(world.crypto.openChain({ heads: [world.head], pinned: null })).chain;
  return chain.verifyIntent({ intent: grant, now, cancelled: [], as: "reader" });
}
