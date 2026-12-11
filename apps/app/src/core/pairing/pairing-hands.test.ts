// The Chrome extension pairing through a phone signed in, both cores against a relay of the backend's routes, with the real crypto core on both
// sides: the extension shows its code, the phone types it and reads, in words it wrote itself, that a Chrome with the computer's name asks for
// hands that open no data; the person approves with one tap and is asked for no fingerprint, no deposit is made, and the extension keeps a hands grant naming its session key,
// the account's head and the name; its proof, made through the core with that key, verifies at your Sylo, and a proof for another challenge or by
// another key does not.
import { Pairing, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexedDbShelf, keptSessionKey, makeSessionKey } from "../companion/session-key.ts";
import { browserCrypto, fakeIndexedDb } from "../companion/test-companion.ts";
import { AppDevice } from "../device/app-device.ts";
import { CANCELLED_KEY } from "../device/cancel-keeper.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import { ApproveCore } from "./approver.ts";
import { BrowserJoinCore, type BrowserLogin } from "./browser-join.ts";
import { handOffCode, hasHandedCode, takeHandedCode, typeHandedCode } from "./handoff.ts";
import { type Relay, relay } from "./test-relay.ts";
import { computerName, handsAskingWords } from "./words.ts";

const START = Date.UTC(2026, 9, 15, 12, 0, 0);
const DAYS_7 = 604_800_000;
/** A hands grant marked !lasting (crypto objects rule 264): 180 days. */
const DAYS_180 = 15_552_000_000;
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const NAME = "Work Mac";
const PLACE = { country: "MX", region: "Mexico City", city: "Mexico City" };
const subtle = globalThis.crypto.subtle;

function clock() {
  let at = START;
  return {
    now: () => at,
    wait: async (ms: number) => {
      at += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

async function until(ready: () => boolean, turns = 600): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("never got there");
}

async function world(options: { readonly hands?: boolean } = {}) {
  const time = clock();
  const phoneKeys = fakeKeys();
  const store = memoryStore();
  const phone = await AppDevice.open(store, "staging", { now: time.now, crypto, keys: phoneKeys });
  const checker = await crypto();
  const between: Relay = relay(checker, phone.genesis, time.now);
  const worker = checker.createKeyRelease().keyRelease;
  const logged: Uint8Array[] = [];
  const web = { recipient: worker.recipientPk, log: async (intent: Uint8Array) => void logged.push(intent) };
  const approve = new ApproveCore({ device: async () => phone.approver(web), backend: between.approver, now: time.now, wait: time.wait });
  const indexedDb = fakeIndexedDb();
  const shelf = indexedDbShelf(indexedDb.factory);
  const kept: BrowserLogin[] = [];
  const join = new BrowserJoinCore({
    crypto: browserCrypto,
    companion: {
      newSessionKey: () => makeSessionKey(shelf, subtle),
      forgetKey: () => shelf.delete(),
      keep: async (login) => void kept.push(login),
    },
    backend: between.joiner,
    label: () => NAME,
    ...(options.hands === false ? {} : { hands: true }),
    now: time.now,
    wait: time.wait,
  });
  return { time, store, phone, phoneKeys, checker, relay: between, worker, logged, approve, indexedDb, shelf, kept, join };
}

type World = Awaited<ReturnType<typeof world>>;

async function extensionShows(w: World): Promise<void> {
  w.join.show();
  await until(() => w.join.getSnapshot().step === "showing");
  w.approve.type();
  w.approve.setTyped(w.join.getSnapshot().code ?? "");
  w.approve.submit();
  await until(() => w.approve.getSnapshot().step === "asking" || w.approve.getSnapshot().step === "ended");
}

async function approved(w: World): Promise<void> {
  w.approve.approve();
  await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
}

/** An approved extension's side of a task's fill key: its session key and filler, and the phone's check of what they sign. */
async function hostKeys(w: World) {
  await extensionShows(w);
  await approved(w);
  const [login] = w.kept;
  const grant = decodeBase64url(login?.grant ?? "") ?? new Uint8Array();
  const id = decodeBase64url(login?.id ?? "") ?? new Uint8Array();
  const session = await keptSessionKey(w.shelf, subtle);
  if (session === undefined) {
    throw new Error("no key");
  }
  const core = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const made = core.createFillKey({ run: "run-7", start: encodeBase64url(new Uint8Array(16).fill(9)) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  const sign = async (by: { sign(message: Uint8Array): Promise<Uint8Array> }, ends: number) => {
    const prepared = made.fillKey.prepareHostKey({ account: w.phone.account(), grant: id, browser: session.publicKey, exp: ends });
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    const finished = core.finishHostFillKey({ body: prepared.body, browser: session.publicKey, signature: await by.sign(prepared.message) });
    return finished.ok ? { ok: true as const, signed: finished.signed } : finished;
  };
  const keys = w.phone.vaultKeys();
  const checks = (signed: Uint8Array, run = "run-7", now = w.time.now()) => keys.verifyHostFillKey({ grant, signed, run, now });
  return { grant, id, session, filler: made.fillKey, sign, keys, checks };
}

describe("the Chrome extension pairs through a phone signed in", () => {
  it("shows its code; the phone reads that a Chrome with this computer's name asks for hands that open no data, and approves with one tap, no fingerprint; the extension keeps the grant, the head and the name", async () => {
    const w = await world();
    await extensionShows(w);
    const asking = w.approve.getSnapshot();
    expect(asking.asking).toEqual({
      kind: "browser",
      label: NAME,
      hands: true,
      lasting: true,
      place: expect.objectContaining({ country: expect.any(String) }),
    });
    // The phone picks no length: the grant lasts until the person ends it (180 days, marked !lasting).
    w.approve.choose("shared");
    expect(w.approve.getSnapshot().length).toBe("mine");
    const approvedAt = w.time.now();
    await approved(w);

    // No check of the person: the grant and the approval's proof are signed with the background key. No deposit; the grant is entered in the Unlock Log.
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.phoneKeys.holds).toEqual([]);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.logged).toHaveLength(1);

    const [login] = w.kept;
    expect(w.kept).toHaveLength(1);
    const grantBytes = decodeBase64url(login?.grant ?? "") ?? new Uint8Array();
    const decoded = w.checker.decodeObject("intent", grantBytes);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    const key = await keptSessionKey(w.shelf, subtle);
    expect(decoded.object).toMatchObject({ kind: "hands", account: w.phone.account(), scopes: [], ext: { label: NAME } });
    expect(decoded.object.browser).toEqual(key?.publicKey);
    expect(Number(decoded.object.exp) - Number(decoded.object.nbf)).toBe(DAYS_180);
    expect(decoded.object).toMatchObject({ ext: { label: NAME, "!lasting": true } });
    expect(Number(decoded.object.nbf)).toBeGreaterThanOrEqual(approvedAt);
    expect(decoded.object).not.toHaveProperty("reads");
    expect(decoded.object).not.toHaveProperty("releases");
    // The pinned head is the account's current one, and the name is the grant's.
    expect(login?.hands?.label).toBe(NAME);
    expect(decodeBase64url(login?.hands?.head ?? "")).toEqual(w.relay.heads.at(-1));
    // The extension reads the pin back as a head whose id is the grant's `bundle` (its pinned-head check holds to this).
    const pinned = w.checker.decodeObject("bundle", decodeBase64url(login?.hands?.head ?? "") ?? new Uint8Array());
    expect(pinned.ok && pinned.object.type).toBe("bundle");
    expect(pinned.ok && pinned.id).toEqual(decoded.object.bundle);
    expect(login?.account).toBe(encodeBase64url(w.phone.account()));
    expect(login?.exp).toBe(Number(decoded.object.exp));
    expect(login?.hands?.edgeToken).toEqual(expect.any(String));
    // A browser joins no device: the account's chain is as it was.
    expect(w.relay.heads).toHaveLength(1);
    expect(w.relay.registered).toEqual([]);
    // The grant is the one record a sealed view takes the extension's key from: this device's view is to that key, under the name given, and a
    // run is watched sealed only on a computer the person gave their hands to.
    const sealed = await w.phone.sealedView();
    // The host id the extension is linked under is the grant's id, and names this computer; another host id names none.
    expect(sealed.computer(login?.id ?? "")).toEqual({ label: NAME, browser: key?.publicKey });
    expect(sealed.computer("another-grant")).toBeUndefined();
  });

  it("shows the person's rename of that Chrome in a view's offer, while the grant keeps the name it was signed with", async () => {
    const w = await world();
    await extensionShows(w);
    await approved(w);
    const [login] = w.kept;
    const host = login?.id ?? "";
    const key = await keptSessionKey(w.shelf, subtle);
    // The device list tells the device the names the sealed records carry for its Chrome links; another Chrome's name changes nothing here.
    w.phone.devices().chromeNames?.(
      new Map([
        [host, "Studio Mac"],
        ["another-grant", "Elsewhere"],
      ]),
    );
    expect((await w.phone.sealedView()).computer(host)).toEqual({ label: "Studio Mac", browser: key?.publicKey });
    expect((await w.phone.sealedView()).computer("another-grant")).toBeUndefined();
    // The grant itself is what its approval signed.
    const decoded = w.checker.decodeObject("intent", decodeBase64url(login?.grant ?? "") ?? new Uint8Array());
    expect(decoded.ok && decoded.object).toMatchObject({ ext: { label: NAME } });
    // And with no rename told, the grant's own name is shown.
    w.phone.devices().chromeNames?.(new Map());
    expect((await w.phone.sealedView()).computer(host)?.label).toBe(NAME);
  });

  it("makes a proof at your Sylo that verifies under the grant for its own challenge, and not for another challenge or by another key", async () => {
    const w = await world();
    await extensionShows(w);
    await approved(w);
    const [login] = w.kept;
    const grant = decodeBase64url(login?.grant ?? "") ?? new Uint8Array();
    const id = decodeBase64url(login?.id ?? "") ?? new Uint8Array();
    const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = sylo.openChain({ heads: [...w.relay.heads], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const activation = sylo.createActivation();
    const key = await keptSessionKey(w.shelf, subtle);
    if (key === undefined) {
      throw new Error("no key");
    }
    const challenge = new Uint8Array(32).fill(5);
    const prepared = sylo.prepareHands({ account: w.phone.account(), grant: id, browser: key.publicKey, aud: activation.id, challenge });
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    const finished = sylo.finishHands({ body: prepared.body, browser: key.publicKey, signature: await key.sign(prepared.message) });
    if (!finished.ok) {
      throw new Error(finished.code);
    }
    const proof = finished.proof;
    const verify = (over: { readonly proof?: Uint8Array; readonly challenge?: Uint8Array }) =>
      opened.chain.verifyHands({
        intent: grant,
        now: w.time.now(),
        cancelled: [],
        proof: over.proof ?? proof,
        activation: activation.id,
        challenge: over.challenge ?? challenge,
      });
    expect(verify({})).toMatchObject({ ok: true, kind: "hands", label: NAME, id });
    expect(verify({ challenge: new Uint8Array(32).fill(6) })).toMatchObject({ ok: false, code: "wrong_challenge" });
    // The same bytes never pass as a companion's proof, and a companion's proof never passes as hands.
    expect(opened.chain.verifyCompanion({ intent: grant, now: w.time.now(), cancelled: [], proof, activation: activation.id, challenge })).toMatchObject({
      ok: false,
    });
    // A Chrome left closed for three months still proves itself under it (crypto objects rule 264).
    expect(
      opened.chain.verifyHands({ intent: grant, now: w.time.now() + 90 * 86_400_000, cancelled: [], proof, activation: activation.id, challenge }),
    ).toMatchObject({ ok: true, kind: "hands" });
    // A grant past its end, and one a device cancelled, are refused.
    expect(opened.chain.verifyHands({ intent: grant, now: w.time.now() + DAYS_180, cancelled: [], proof, activation: activation.id, challenge })).toMatchObject(
      {
        ok: false,
        code: "expired",
      },
    );
    expect(
      opened.chain.verifyHands({ intent: grant, now: w.time.now(), cancelled: [{ intent: id }], proof, activation: activation.id, challenge }),
    ).toMatchObject({
      ok: false,
      code: "cancelled",
    });
  });

  it("says Update Sylo in Chrome to connect to an extension built before, whose offer doesn't say it accepts a background key's grant: nothing is signed, no check is asked and no login is made", async () => {
    // An extension 0.1.1 (core 1.29 to 1.34) always offers `lasting` (browser-join.ts) and knows nothing of `background`, and it would refuse a grant
    // the background key signed (its joiner checks the key role), leaving the phone nothing to fall back on but a fingerprint prompt. The core of this
    // version always writes `background`, so the old offer is modelled where the approver reads it: the opened offer says `lasting` and not `background`.
    const original = Pairing.prototype.openOffer;
    const seen: { lasting: boolean; background: boolean }[] = [];
    const opened = vi.spyOn(Pairing.prototype, "openOffer").mockImplementation(function (this: Pairing, input) {
      const real = original.call(this, input);
      if (!real.ok || !real.hands) {
        return real;
      }
      seen.push({ lasting: real.lasting, background: real.background });
      return { ...real, lasting: true, background: false };
    });
    try {
      const w = await world();
      await extensionShows(w);
      // The offer the real core opened was a hands offer that lasts; the test then dropped only its `background`.
      expect(seen).toEqual([{ lasting: true, background: true }]);
      expect(w.approve.getSnapshot().step).toBe("ended");
      expect(w.approve.getSnapshot().asking).toBeUndefined();
      expect(w.approve.getSnapshot().ended).toEqual({ code: "update_chrome", line: "Update Sylo in Chrome to connect. Nothing was added." });
      await until(() => w.join.getSnapshot().step === "ended");
      expect(w.join.getSnapshot().ended?.code).toBe("declined");
      expect(w.phoneKeys.prompts).toEqual([]);
      expect(w.relay.grants).toEqual([]);
      expect(w.relay.deposits.size).toBe(0);
      expect(w.kept).toEqual([]);
    } finally {
      opened.mockRestore();
    }
    // The extension of this version says it accepts a grant that lasts and one a background key signed, and gets the lasting grant.
    const w = await world();
    await extensionShows(w);
    expect(w.approve.getSnapshot().asking).toMatchObject({ hands: true, lasting: true });
    await approved(w);
    const decoded = w.checker.decodeObject("intent", decodeBase64url(w.kept[0]?.grant ?? "") ?? new Uint8Array());
    expect(decoded.ok && Number(decoded.object.exp) - Number(decoded.object.nbf)).toBe(DAYS_180);
    expect(w.phoneKeys.prompts).toEqual([]);
  });

  it("signs the computer's name as the offer said it, cleaned, with no field to change it on the sheet: the person renames it later in Devices", async () => {
    const w = await world();
    await extensionShows(w);
    expect(w.approve.getSnapshot()).not.toHaveProperty("name");
    await approved(w);
    const [login] = w.kept;
    const decoded = w.checker.decodeObject("intent", decodeBase64url(login?.grant ?? "") ?? new Uint8Array());
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    expect(decoded.object).toMatchObject({ kind: "hands", ext: { label: NAME } });
    expect(login?.hands?.label).toBe(NAME);
    // The devices list names the login by the grant's name: the sealed record every device reads says so, and a rename later writes a new version of it.
    const id = encodeBase64url(decoded.id);
    const sealed = w.relay.records.get(`login/${id}`);
    const seam = w.phone.devices();
    const opened = sealed === undefined ? undefined : seam.openRecord("core", { use: "record", scope: "core", kind: "login", id, version: 1 }, sealed);
    expect(opened === undefined ? undefined : seam.decodeValue(opened, 4096)).toMatchObject({ label: NAME });
  });

  it("takes no name for a web login, which is the browser's own word and a web grant", async () => {
    const w = await world({ hands: false });
    await extensionShows(w);
    await approved(w);
    const decoded = w.checker.decodeObject("intent", decodeBase64url(w.kept[0]?.grant ?? "") ?? new Uint8Array());
    expect(decoded.ok && decoded.object.kind).toBe("web");
    expect(w.phoneKeys.prompts).toEqual([]);
  });

  it("signs the extension's fill key for a task, and the phone seals to it only once its signature checks against the grant it signed, to the key inside", async () => {
    const w = await world();
    const { session, filler, sign, keys, checks } = await hostKeys(w);
    const good = await sign(session, w.time.now() + 600_000);
    if (!good.ok) {
      throw new Error(good.code);
    }
    const verified = checks(good.signed);
    if (!verified.ok) {
      throw new Error(verified.code);
    }
    expect(verified).toMatchObject({ ok: true, label: NAME });
    expect(verified.key).toEqual(filler.key);
    // What the phone then seals to that key, the extension's own filler opens.
    const fill = new Uint8Array(16).fill(4);
    const contents = {
      kind: "login" as const,
      origins: ["https://login.example.com"],
      top: "https://www.example.com",
      exp: w.time.now() + 60_000,
      username: "ana@example.com",
      password: "correct horse battery staple",
    };
    const sealed = keys.sealFill({ key: verified.key, run: "run-7", fill, contents, now: w.time.now() });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    const reading = {
      fill,
      field: "password" as const,
      origin: "https://login.example.com",
      top: "https://www.example.com",
      now: w.time.now(),
      sealed: sealed.sealed,
    };
    expect(filler.openFill(reading)).toMatchObject({ ok: true, password: "correct horse battery staple" });
  });

  it("refuses a signed key another session key signed, a plain key, another task's, a late one, one that ends over a day ahead, and another grant's bytes", async () => {
    const w = await world();
    const { grant, session, sign, keys, checks, filler } = await hostKeys(w);
    const good = await sign(session, w.time.now() + 600_000);
    if (!good.ok) {
      throw new Error(good.code);
    }
    // A key signed by another session key, as an edge that put its own key in the extension's place would have to.
    const intruder = await makeSessionKey(indexedDbShelf(fakeIndexedDb().factory), subtle);
    expect(await sign(intruder, w.time.now() + 600_000)).toMatchObject({ ok: false });
    // The fill key as the box made it, unsigned, is no signed key.
    expect(checks(filler.key)).toMatchObject({ ok: false, code: "invalid_object" });
    expect(checks(good.signed, "run-8")).toMatchObject({ ok: false, code: "wrong_run" });
    expect(checks(good.signed, "run-7", w.time.now() + 600_001)).toMatchObject({ ok: false, code: "expired" });
    const long = await sign(session, w.time.now() + DAYS_7 + 1);
    if (!long.ok) {
      throw new Error(long.code);
    }
    expect(checks(long.signed)).toMatchObject({ ok: false, code: "invalid_object" });
    // The grant is the one the phone signed: another grant's bytes check nothing.
    expect(keys.verifyHostFillKey({ grant: new Uint8Array(grant.length), signed: good.signed, run: "run-7", now: w.time.now() })).toMatchObject({ ok: false });
  });

  it("names the Chrome on a sign-in card by the person's rename when this device knows one, and by the signed grant's name otherwise", async () => {
    const w = await world();
    const { id, session, sign, checks } = await hostKeys(w);
    const good = await sign(session, w.time.now() + 600_000);
    if (!good.ok) {
      throw new Error(good.code);
    }
    expect(checks(good.signed)).toMatchObject({ ok: true, label: NAME });
    const grant = encodeBase64url(id);
    w.phone.devices().chromeNames?.(new Map([[grant, "Studio Mac"]]));
    expect(checks(good.signed)).toMatchObject({ ok: true, label: "Studio Mac" });
    // A name told for another Chrome's grant changes nothing here, and no name falls back to the signed one.
    w.phone.devices().chromeNames?.(new Map([["another-grant", "Elsewhere"]]));
    expect(checks(good.signed)).toMatchObject({ ok: true, label: NAME });
    w.phone.devices().chromeNames?.(new Map());
    expect(checks(good.signed)).toMatchObject({ ok: true, label: NAME });
  });

  it("refuses a signed key under a grant this phone cancelled, also after it is opened again, and while its own list is unread", async () => {
    const w = await world();
    const { grant, id, session, sign, checks } = await hostKeys(w);
    const good = await sign(session, w.time.now() + 600_000);
    if (!good.ok) {
      throw new Error(good.code);
    }
    expect(checks(good.signed)).toMatchObject({ ok: true });
    // The person ends it on this phone; a key the extension signs afterwards, or signed before, no longer opens a login.
    expect(w.phone.signCancel({ intent: id })).toBeDefined();
    expect(checks(good.signed)).toMatchObject({ ok: false, code: "cancelled" });
    const later = await sign(session, w.time.now() + 600_000);
    if (!later.ok) {
      throw new Error(later.code);
    }
    expect(checks(later.signed)).toMatchObject({ ok: false, code: "cancelled" });
    // The ids are in the phone's store: the same device opened again keeps them.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await w.store.get(CANCELLED_KEY)).toContain(encodeBase64url(id));
    const reopened = await AppDevice.reopen(w.store, "staging", { now: w.time.now, crypto, keys: w.phoneKeys });
    const again = () => reopened?.vaultKeys().verifyHostFillKey({ grant, signed: good.signed, run: "run-7", now: w.time.now() });
    // Until its list is read it answers no: never a pass on a list it has not read.
    expect(again()).toMatchObject({ ok: false });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(again()).toMatchObject({ ok: false, code: "cancelled" });
  });

  it("says no: the extension keeps nothing, not even the key it made", async () => {
    const w = await world();
    await extensionShows(w);
    w.approve.decline();
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.kept).toEqual([]);
    expect(w.relay.grants).toEqual([]);
    await until(() => w.indexedDb.records().length === 0);
  });

  it("is not taken for a web login: a browser that does not ask for hands gets the web sheet and a web grant, with its deposit", async () => {
    const w = await world({ hands: false });
    await extensionShows(w);
    expect(w.approve.getSnapshot().asking).toEqual({ kind: "browser", label: NAME, place: expect.anything() });
    await approved(w);
    const [login] = w.kept;
    expect(login?.hands).toBeUndefined();
    expect(w.relay.deposits.size).toBe(1);
  });
});

afterEach(() => {
  takeHandedCode();
});

/** The extension shows its code and the app's host hands it to the approving screen, as the app's poll does (core/desktop/join-poll.ts). */
async function handedFromHost(w: World, computer: string | null = NAME): Promise<void> {
  w.join.show();
  await until(() => w.join.getSnapshot().step === "showing");
  handOffCode(w.join.getSnapshot().code ?? "", { fromExtension: true, ...(computer === null ? {} : { computer }) });
  expect(hasHandedCode()).toBe(true);
  expect(typeHandedCode(w.approve)).toBe(true);
  // taken once, with its mark: nothing is left for a second screen
  expect(hasHandedCode()).toBe(false);
  await until(() => w.approve.getSnapshot().step === "asking" || w.approve.getSnapshot().step === "ended");
}

describe("a code the extension handed to the app by itself", () => {
  it("reaches the sheet that asks, and approves nothing on its own: no check, no grant, no deposit, until the person taps", async () => {
    const w = await world();
    await handedFromHost(w);
    expect(w.approve.getSnapshot().step).toBe("asking");
    expect(w.approve.getSnapshot().asking).toEqual({
      kind: "browser",
      label: NAME,
      hands: true,
      lasting: true,
      onThisComputer: true,
      place: expect.anything(),
    });
    // time passes and the polls run: it is still asking, and nothing was signed, kept or deposited
    for (let turn = 0; turn < 40; turn += 1) {
      await w.time.wait(1500);
    }
    expect(w.approve.getSnapshot().step).toBe("asking");
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.phoneKeys.holds).toEqual([]);
    expect(w.relay.grants).toEqual([]);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.kept).toEqual([]);
    expect(w.join.getSnapshot().step).not.toBe("joined");
    // the person's tap is what approves, and it asks for nothing more
    await approved(w);
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.kept).toHaveLength(1);
  });

  it("vouches for the offer's computer name only when it is the one this Mac's host read; another name, or none, is only quoted", async () => {
    // a blank name from the system vouches for nothing, even for an offer whose name cleans to nothing
    for (const computer of ["Another Mac", null, "  "]) {
      const w = await world();
      await handedFromHost(w, computer);
      expect(w.approve.getSnapshot().asking).toEqual({ kind: "browser", label: NAME, hands: true, lasting: true, place: expect.anything() });
    }
  });

  it("is declined at once when what asks is a web login, which is not a Chrome: nothing is added and the person is told", async () => {
    const w = await world({ hands: false });
    await handedFromHost(w);
    expect(w.approve.getSnapshot().step).toBe("ended");
    expect(w.approve.getSnapshot().asking).toBeUndefined();
    expect(w.approve.getSnapshot().ended).toEqual({
      code: "not_chrome",
      line: "That code wasn't from Sylo in Chrome, so it was declined and nothing was added.",
    });
    await until(() => w.join.getSnapshot().step === "ended");
    expect(w.join.getSnapshot().ended?.code).toBe("declined");
    expect(w.phoneKeys.prompts).toEqual([]);
    expect(w.relay.grants).toEqual([]);
    expect(w.relay.deposits.size).toBe(0);
    expect(w.kept).toEqual([]);
  });

  it("shows no error for an extension's code nothing answers any more (stale, used or withdrawn): it ends quietly, with nothing added", async () => {
    const w = await world();
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const code = w.join.getSnapshot().code ?? "";
    // the extension's pairing is gone by the time the app opens for it
    w.join.dispose();
    handOffCode(code, { fromExtension: true, computer: NAME });
    expect(typeHandedCode(w.approve)).toBe(true);
    await until(() => w.approve.getSnapshot().gone === true);
    const quiet = w.approve.getSnapshot();
    expect(quiet.step).toBe("idle");
    expect(quiet.ended).toBeUndefined();
    expect(quiet.asking).toBeUndefined();
    expect(w.kept).toEqual([]);
    expect(w.relay.grants).toEqual([]);
  });

  it("still tells a person who typed a code nothing answers that the request expired", async () => {
    const w = await world();
    w.join.show();
    await until(() => w.join.getSnapshot().step === "showing");
    const code = w.join.getSnapshot().code ?? "";
    w.join.dispose();
    handOffCode(code);
    expect(typeHandedCode(w.approve)).toBe(true);
    await until(() => w.approve.getSnapshot().step === "ended");
    expect(w.approve.getSnapshot().ended?.code).toBe("expired");
    expect(w.approve.getSnapshot().gone).toBeUndefined();
  });

  it("holds a typed code to nothing: after the screen types or shows again, a web login is the sheet it always was", async () => {
    const w = await world({ hands: false });
    await handedFromHost(w);
    expect(w.approve.getSnapshot().step).toBe("ended");
    w.approve.retry();
    expect(w.approve.getSnapshot().step).toBe("typing");
    // a fresh extension-less browser, typed by the person: the sheet asks, as it does for a code typed
    const again = await world({ hands: false });
    await extensionShows(again);
    expect(again.approve.getSnapshot().step).toBe("asking");
  });

  it("is not typed into a core that cannot hold it to a Chrome, such as the new phone's: it is dropped, not acted on", () => {
    handOffCode("K7MPQ9WX4J", { fromExtension: true });
    const calls: string[] = [];
    const joiner = { type: () => calls.push("type"), setTyped: () => calls.push("typed"), submit: () => calls.push("submit") };
    expect(typeHandedCode(joiner)).toBe(false);
    expect(calls).toEqual([]);
    expect(hasHandedCode()).toBe(false);
  });
});

describe("the words the phone writes for the extension", () => {
  it("quote a crafted word as plain text: no direction marks that reorder the line, no line breaks, and cut to 64 characters in the title", () => {
    const crafted = "Work\u202E Mac\u2066 \n Let your Sylo use Chrome on Bank, read only, no clicks and nothing else at all ever";
    const words = handsAskingWords(crafted, PLACE, true);
    expect(words.says).toMatch(/^It calls itself “Work Mac Let your Sylo use Chrome on Bank, read only, no clicks and nothing else at all ever”\.$/);
    expect(`${words.title}${words.says}${words.name}`).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\n]/u);
    expect(words.title).toBe("Let Chrome on Work Mac Let your Sylo use Chrome on Bank, read only, no clicks use your Sylo?");
    expect([...(computerName(crafted) ?? "")].length).toBeLessThanOrEqual(64);
    expect(computerName("Home\u202E Mac\u2067")).toBe("Home Mac");
  });

  it("ask in one line, with no name to fill in, and say what it can do and what waits", () => {
    const words = handsAskingWords(NAME, PLACE, true);
    expect(words.title).toBe("Let Chrome on Work Mac use your Sylo?");
    expect(words.what).toBe(
      "Your Sylo can open the sites you allow in Chrome, read them, click and type. It can't read your passwords or cookies. Payments and sign-ins wait for you.",
    );
    expect(words).not.toHaveProperty("nameLabel");
    expect(words.says).toBe("It calls itself “Work Mac”.");
    expect(words.name).toBe("“Work Mac”");
    expect(words.claim).toBe("It calls itself");
    expect(words.done).toBe("Your Sylo can use Chrome on Work Mac");
    expect(words.where).toBe("Our servers saw it near Mexico City, Mexico.");
    expect(words.ending).toBe("It stays until you end it. Any of your devices can end it. You can rename it in Settings, Devices.");
    expect(handsAskingWords("  ", PLACE, true).title).toBe("Let Chrome on this computer use your Sylo?");
  });

  it("put the offer's word in the question only when this Mac's own name vouches for it; from a phone or a scan it is only quoted", () => {
    const words = handsAskingWords("Bank Mac, approve now", PLACE);
    expect(words.title).toBe("Let a new Chrome use your Sylo?");
    expect(words.done).toBe("Your Sylo can use that Chrome");
    expect(words.says).toBe("It calls itself “Bank Mac, approve now”.");
    expect(words.title).not.toContain("Bank");
  });
});
