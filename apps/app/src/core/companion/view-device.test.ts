// A browser's side of a sealed view of the person's own Chrome, with the real core: the offer is signed by the browser's session key under the web
// grant a full device made with `view`, the extension's key comes from the `hands` grant checked against the chain the browser verified, and that
// extension accepts the offer.
import { type PlatformDevice, type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { keyAlias, platformKeyholder } from "../device/keyholder.ts";
import { fakeKeys } from "../device/test-keys.ts";
import type { CompanionLogin } from "./login.ts";
import type { SessionKey } from "./session-key.ts";
import { companionSealedView } from "./view-device.ts";

const T0 = 1_790_000_000_000;
const life = 3_600_000;
const subtle = globalThis.crypto.subtle;
type Pair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

async function sessionKey(): Promise<SessionKey> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as Pair;
  return {
    publicKey: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)),
    sign: async (message) => new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice())),
  };
}

/** A person's full device with its chain, a Chrome extension's core, and this browser's core: three instances of the one core. */
async function world() {
  const module = await loadModule();
  const full = SyloCrypto.instantiate(module, { environment: "staging" });
  const extension = SyloCrypto.instantiate(module, { environment: "staging" });
  const web = SyloCrypto.instantiate(module, { environment: "staging" });
  const keys = fakeKeys();
  const background = await keys.generate(keyAlias("test", "background"), "background");
  const biometric = await keys.generate(keyAlias("test", "biometric"), "biometric");
  const device = ok(
    full.createDevice({
      keys: [
        { role: "background", pk: background.publicKey },
        { role: "biometric", pk: biometric.publicKey },
      ],
    }),
  ).device as PlatformDevice;
  const head = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const account = ok(full.openChain({ heads: [head], pinned: null })).account;
  const bundle = ok(full.openChain({ heads: [head], pinned: null })).chain.last().head;
  const keyholder = platformKeyholder(device, keys, "test");
  return { full, extension, web, head, account, bundle, keyholder };
}

type World = Awaited<ReturnType<typeof world>>;

/** The grant an approving device writes for a browser (`#approveBrowser`): kind web, the session key, and `ext.view` unless the test says it is an old one. */
function webGrant(w: World, browser: Uint8Array, view: boolean): Uint8Array {
  return ok(
    w.keyholder.background("intent", {
      kind: "web",
      account: w.account,
      bundle: w.bundle,
      scopes: [{ scope: "core", epoch: 1 }],
      nbf: T0,
      exp: T0 + life,
      reads: 1_000_000,
      releases: 100_000,
      browser,
      ...(view ? { ext: { view: true } } : {}),
    }),
  ).signed;
}

/** The grant an approving device writes for an extension (`#approveHands`), and the host id it names. */
function handsGrant(w: World, browser: Uint8Array) {
  const signed = ok(
    w.keyholder.background("intent", {
      kind: "hands",
      account: w.account,
      bundle: w.bundle,
      scopes: [],
      nbf: T0,
      exp: T0 + life,
      browser,
      ext: { label: "Work Mac" },
    }),
  ).signed;
  return { hands: encodeBase64url(signed), host: encodeBase64url(ok(w.full.decodeObject("intent", signed)).id) };
}

async function browserDevice(w: World, view: boolean, verified: "chain" | "never" = "chain") {
  const key = await sessionKey();
  const extensionKey = await sessionKey();
  const grant = webGrant(w, key.publicKey, view);
  const login: CompanionLogin = {
    account: encodeBase64url(w.account),
    grant: encodeBase64url(grant),
    id: encodeBase64url(ok(w.full.decodeObject("intent", grant)).id),
    exp: T0 + life,
    session: encodeBase64url(new Uint8Array(32)),
    user: "someone",
  };
  const chain = ok(w.web.openChain({ heads: [w.head], pinned: null })).chain;
  const device = companionSealedView({
    crypto: async () => w.web,
    login: async () => login,
    key: async () => key,
    verifyHands: async (bytes, now) =>
      verified === "never" ? { ok: false, code: "unavailable" } : chain.verifyIntent({ intent: bytes, now, cancelled: [], as: "reader" }),
    now: () => T0 + 10,
  });
  return { device, grant, extensionKey, hands: handsGrant(w, extensionKey.publicKey) };
}

describe("a browser's side of a sealed view of the person's own Chrome", () => {
  it("signs the offer with its session key under its web grant, for the key of a hands grant it verified, and that extension accepts it", async () => {
    const w = await world();
    const { device, grant, extensionKey, hands } = await browserDevice(w, true);
    expect(device.computer(hands.host)).toBeUndefined();
    await device.accept?.(hands.host, hands.hands, T0 + 10);
    expect(device.computer(hands.host)).toEqual({ label: "Work Mac", browser: extensionKey.publicKey });
    const begun = await device.begin({ view: "view-1", run: "run-1", host: hands.host, now: T0 + 10 });
    if (begun === undefined || "lacks" in begun) {
      throw new Error(`no offer: ${JSON.stringify(begun)}`);
    }
    // The extension is told the web grant by the edge, and takes the offer by rule 287.
    const accepted = w.extension.acceptView({
      offer: begun.offer,
      head: w.head,
      view: "view-1",
      run: "run-1",
      browser: extensionKey.publicKey,
      now: T0 + 1000,
      grant,
    });
    expect(accepted.ok).toBe(true);
    // Without the grant the extension knows no key for this session key, and another view or run is refused too.
    expect(w.extension.acceptView({ offer: begun.offer, head: w.head, view: "view-1", browser: extensionKey.publicKey, now: T0 + 1000 }).ok).toBe(false);
  });

  it("makes no view for a host whose grant it could not check, and none for a grant that names another host", async () => {
    const w = await world();
    const unverified = await browserDevice(w, true, "never");
    await unverified.device.accept?.(unverified.hands.host, unverified.hands.hands, T0 + 10);
    expect(unverified.device.computer(unverified.hands.host)).toBeUndefined();
    expect(await unverified.device.begin({ view: "view-1", run: "run-1", host: unverified.hands.host, now: T0 + 10 })).toBeUndefined();
    const { device, hands } = await browserDevice(w, true);
    const other = handsGrant(w, (await sessionKey()).publicKey);
    // the cloud offers another real Chrome's grant for this run's host: its key is not used
    await device.accept?.(hands.host, other.hands, T0 + 10);
    expect(device.computer(hands.host)).toBeUndefined();
    // and no grant in the offer takes nothing, and drops what an earlier offer left
    await device.accept?.(hands.host, hands.hands, T0 + 10);
    expect(device.computer(hands.host)).toBeDefined();
    await device.accept?.(hands.host, undefined, T0 + 20);
    expect(device.computer(hands.host)).toBeUndefined();
  });

  it("says its login can't watch, rather than that no view is available, when the web grant carries no view", async () => {
    const w = await world();
    const { device, hands } = await browserDevice(w, false);
    await device.accept?.(hands.host, hands.hands, T0 + 10);
    expect(await device.begin({ view: "view-1", run: "run-1", host: hands.host, now: T0 + 10 })).toEqual({ lacks: "view" });
  });

  it("stops using a grant that runs out after it was taken", async () => {
    const w = await world();
    const clock = { now: T0 + 10 };
    const key = await sessionKey();
    const extensionKey = await sessionKey();
    const grant = webGrant(w, key.publicKey, true);
    const short = ok(
      w.keyholder.background("intent", {
        kind: "hands",
        account: w.account,
        bundle: w.bundle,
        scopes: [],
        nbf: T0,
        exp: T0 + 5000,
        browser: extensionKey.publicKey,
        ext: { label: "Work Mac" },
      }),
    ).signed;
    const chain = ok(w.web.openChain({ heads: [w.head], pinned: null })).chain;
    const device = companionSealedView({
      crypto: async () => w.web,
      login: async () => ({
        account: encodeBase64url(w.account),
        grant: encodeBase64url(grant),
        id: encodeBase64url(new Uint8Array(32)),
        exp: T0 + life,
        session: encodeBase64url(new Uint8Array(32)),
        user: "someone",
      }),
      key: async () => key,
      verifyHands: async (bytes, now) => chain.verifyIntent({ intent: bytes, now, cancelled: [], as: "reader" }),
      now: () => clock.now,
    });
    const host = encodeBase64url(ok(w.full.decodeObject("intent", short)).id);
    await device.accept?.(host, encodeBase64url(short), clock.now);
    expect(device.computer(host)).toBeDefined();
    clock.now = T0 + 5000;
    expect(device.computer(host)).toBeUndefined();
  });
});
