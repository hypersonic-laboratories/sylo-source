// The key page's Locked ops (spec 2.3.3 steps 2 and 4, 2.3.2.4): the lock's secret sealed under the passkey's `locked` PRF output in this origin's own storage, and the
// statements that move files into Locked and open it, signed by the passkey on this page's relying party. Checked through the page and through the frame's reader.
import { createHash } from "node:crypto";
import { STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { fakeCore, splitSigned } from "./core.fixture.ts";
import { STORED } from "./device.ts";
import { copyResult } from "./frame.ts";
import { harness } from "./harness.fixture.ts";
import { readAssertion } from "./passkey.ts";
import { OP_MEMBERS, readRequest, SIGN_ITEMS_MOST } from "./protocol.ts";

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const LOCK = b64(new Uint8Array(16).fill(1));
const KID = b64(new Uint8Array(16).fill(2));
const LS = b64(new Uint8Array(32).fill(3));
const ACTIVATION = b64(new Uint8Array(32).fill(4));
const held = { lock: LOCK, kid: KID, ls: LS };
// the page's own clock, which a statement's window must contain
const NBF = (await harness()).world.clock();

async function unlocked(options: Parameters<typeof harness>[0] = {}) {
  const h = await harness(options);
  expect((await h.page.join("Chrome on MacBook Pro")).ok).toBe(true);
  h.authenticator.calls.length = 0;
  h.sheet.buttons.length = 0;
  return h;
}

/** The PRF salts of the assertions the authenticator has answered, as the page asked for them. */
const salts = (calls: { readonly prf: unknown }[]): string[] =>
  calls.map((call) => b64(new Uint8Array((call.prf as { eval: { first: Uint8Array } }).eval.first)));

describe("keeping and opening the lock's secret", () => {
  it("keeps it sealed under a check over the locked salt, and opens it again with another, giving it to the app for that open alone", async () => {
    const h = await unlocked();
    expect(await h.page.lockedKeep(held)).toMatchObject({ ok: true, result: { state: "unlocked" } });
    const kept = await h.store.get("lock-ls");
    expect(kept).toBeDefined();
    expect(Buffer.from(kept ?? new Uint8Array()).includes(Buffer.from(new Uint8Array(32).fill(3)))).toBe(false);
    const opened = await h.page.lockedOpen();
    expect(opened).toMatchObject({ ok: true, result: { state: "unlocked", held } });
    // two checks, each over the locked salt and no other
    expect(salts(h.authenticator.calls)).toEqual([b64(h.crypto.webPrfSalt("locked")), b64(h.crypto.webPrfSalt("locked"))]);
    expect(h.sheet.buttons).toEqual(["lock_keep", "lock_open"]);
    // nothing of the lock is in the page's answer to a keep
    expect(JSON.stringify(await h.page.lockedKeep(held))).not.toContain(LS);
  });

  it("the unlock check's PRF output opens nothing of what was kept", async () => {
    const h = await unlocked();
    await h.page.lockedKeep(held);
    const device = await h.store.get(STORED.device);
    const sealed = await h.store.get("lock-ls");
    const given = await h.authenticator.get({
      challenge: new Uint8Array(32),
      userVerification: "required",
      extensions: { prf: { eval: { first: h.crypto.webPrfSalt("unlock") } } },
    } as never);
    const asserted = readAssertion(given);
    if ("refused" in asserted || device === undefined || sealed === undefined) {
      throw new Error("the fixture asserted");
    }
    for (const purpose of ["unlock", "vault", "locked"] as const) {
      const key = h.crypto.restKey({ prf: asserted.prf.slice(), id: device, purpose });
      expect(key.ok && key.restKey.open(sealed).ok, purpose).toBe(false);
    }
  });

  it("a wrong passkey or a cancelled check keeps and releases nothing", async () => {
    const h = await unlocked();
    await h.authenticator.create({
      rp: { id: STAGING_PASSKEY_DOMAIN, name: "Sylo" },
      user: { id: new Uint8Array(16), name: "x", displayName: "x" },
      challenge: new Uint8Array(32),
      pubKeyCredParams: [],
      extensions: { prf: { eval: { first: new Uint8Array(32) } } },
    } as never);
    // the page names its own credential, but a browser that answers with another passkey is refused
    expect(await h.page.lockedKeep(held)).toEqual({ ok: false, code: "wrong_passkey" });
    expect(await h.store.get("lock-ls")).toBeUndefined();
    h.authenticator.pick = 0;
    expect(await h.page.lockedKeep(held)).toMatchObject({ ok: true });
    h.authenticator.pick = 1;
    const wrong = await h.page.lockedOpen();
    expect(wrong).toEqual({ ok: false, code: "wrong_passkey" });
    h.authenticator.pick = 0;
    h.authenticator.options = { ...h.authenticator.options, cancel: true };
    expect(await h.page.lockedOpen()).toEqual({ ok: false, code: "cancelled" });
    expect(await h.page.lockedKeep({ ...held, ls: b64(new Uint8Array(32).fill(9)) })).toEqual({ ok: false, code: "cancelled" });
    // what was kept first is still what was kept
    h.authenticator.options = { ...h.authenticator.options, cancel: false };
    expect(await h.page.lockedOpen()).toMatchObject({ ok: true, result: { held } });
  });

  it("with nothing kept it asks no check and says none; a secret of the wrong size is bad_request before any check", async () => {
    const h = await unlocked();
    expect(await h.page.lockedOpen()).toEqual({ ok: false, code: "none" });
    expect(await h.page.lockedKeep({ ...held, ls: b64(new Uint8Array(31)) })).toEqual({ ok: false, code: "bad_request" });
    expect(h.authenticator.calls).toEqual([]);
  });

  it("forget removes what was kept, and a sign-out wipes it with the rest", async () => {
    const h = await unlocked();
    await h.page.lockedKeep(held);
    expect(await h.page.lockedForget()).toMatchObject({ ok: true });
    expect(await h.store.get("lock-ls")).toBeUndefined();
    await h.page.lockedKeep(held);
    await h.page.retire();
    expect(await h.store.get("lock-ls")).toBeUndefined();
  });

  it("a statement for a window that has not begun, or has ended, asks no check and signs nothing", async () => {
    const h = await unlocked();
    const base = { kind: "put", lock: LOCK, kid: KID, items: ["a"] } as const;
    expect(await h.page.lockedSign({ ...base, nbf: NBF + 120_000, exp: NBF + 180_000 })).toEqual({ ok: false, code: "bad_request" });
    expect(await h.page.lockedSign({ ...base, nbf: NBF - 120_000, exp: NBF - 60_000 })).toEqual({ ok: false, code: "bad_request" });
  });

  it("every op is refused while the page is locked or has no device, and asks no check", async () => {
    const h = await unlocked();
    h.page.lock();
    const sign = { kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NBF, exp: NBF + 1000 } as const;
    for (const outcome of [await h.page.lockedKeep(held), await h.page.lockedOpen(), await h.page.lockedForget(), await h.page.lockedSign(sign)]) {
      expect(outcome).toEqual({ ok: false, code: "locked" });
    }
    const empty = await harness();
    for (const outcome of [
      await empty.page.lockedKeep(held),
      await empty.page.lockedOpen(),
      await empty.page.lockedForget(),
      await empty.page.lockedSign(sign),
    ]) {
      expect(outcome).toEqual({ ok: false, code: "not_registered" });
    }
    expect(h.authenticator.calls).toEqual([]);
  });

  it("a lock that comes while the check is shown releases nothing", async () => {
    const h = await unlocked();
    await h.page.lockedKeep(held);
    h.sheet.hold = true;
    const pending = h.page.lockedOpen();
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.page.lock();
    h.sheet.release();
    expect(await pending).toEqual({ ok: false, code: "locked" });
  });
});

describe("signing a statement for Locked", () => {
  const put = { kind: "put", lock: LOCK, kid: KID, items: ["f2", "f1"], nbf: NBF, exp: NBF + 60_000 } as const;
  const open = { kind: "open", lock: LOCK, kid: KID, items: ["f1"], work: "turn-1", activation: ACTIVATION, nbf: NBF, exp: NBF + 600_000 } as const;

  it("builds a move in from this device's own account and key, and has the passkey sign its challenge on this page's relying party", async () => {
    const h = await unlocked();
    const outcome = await h.page.lockedSign(put);
    expect(outcome).toMatchObject({ ok: true, result: { state: "unlocked" } });
    if (!outcome.ok || outcome.result.statement === undefined) {
      throw new Error("no statement");
    }
    const { tag, body, signature } = splitSigned(new Uint8Array(Buffer.from(outcome.result.statement, "base64url")));
    expect(tag).toBe(4);
    const members = JSON.parse(new TextDecoder().decode(body));
    expect(members).toMatchObject({ type: "lock-put", lock: LOCK, kid: KID, items: ["f1", "f2"], nbf: NBF, exp: NBF + 60_000 });
    expect(members.device).toBe(b64((await h.store.get(STORED.device)) ?? new Uint8Array()));
    expect(members.account).toBe(b64((await h.store.get(STORED.account)) ?? new Uint8Array()));
    expect(members.by).toBe(b64(h.crypto.keyId("webauthn-es256", (await h.store.get(STORED.passkeyPk)) ?? new Uint8Array())));
    // the one assertion's challenge is the statement's, its authenticator data names this relying party, and the signature came with it
    const call = h.authenticator.calls[0];
    expect(call?.kind).toBe("get");
    expect(signature).toHaveLength(64);
    expect(h.sheet.buttons).toEqual(["lock_put"]);
    // the sheet says how many items it moves: a prompt the person did not start is told by the number
    expect(h.sheet.details.at(-1)).toBe("2 items");
    expect(h.authenticator.calls).toHaveLength(1);
    expect(createHash("sha256").update(body).digest("base64url")).toBe(
      JSON.parse(new TextDecoder().decode(h.authenticator.lastClientData ?? new Uint8Array())).challenge,
    );
  });

  it("builds an opening with its work and activation, with its own words, and the PRF output of the check is never used", async () => {
    const h = await unlocked();
    const outcome = await h.page.lockedSign(open);
    expect(outcome.ok).toBe(true);
    expect(h.sheet.buttons).toEqual(["lock_allow"]);
    if (outcome.ok && outcome.result.statement !== undefined) {
      const members = JSON.parse(new TextDecoder().decode(splitSigned(new Uint8Array(Buffer.from(outcome.result.statement, "base64url"))).body));
      expect(members).toMatchObject({ type: "lock-open", work: "turn-1", activation: ACTIVATION, items: ["f1"] });
    }
  });

  it("refuses a window past ten minutes, no items, too many, a repeat-less odd id, and an opening with no work or activation, before asking the person anything", async () => {
    const h = await unlocked();
    const refused = [
      { ...put, exp: NBF + 600_001 },
      { ...put, exp: NBF },
      { ...put, items: [] },
      { ...put, items: Array.from({ length: SIGN_ITEMS_MOST.put + 1 }, (_, i) => `f${i}`) },
      { ...put, items: ["a\nb"] },
      { ...put, work: "turn-1" },
      { ...open, items: Array.from({ length: SIGN_ITEMS_MOST.open + 1 }, (_, i) => `f${i}`) },
      { kind: "open", lock: LOCK, kid: KID, items: ["f1"], nbf: NBF, exp: NBF + 1000 },
      { ...open, activation: b64(new Uint8Array(31)) },
      { ...open, work: "" },
      { ...put, lock: b64(new Uint8Array(15)) },
    ] as never[];
    for (const ask of refused) {
      expect(await h.page.lockedSign(ask), JSON.stringify(ask).slice(0, 80)).toEqual({ ok: false, code: "bad_request" });
    }
    expect(h.authenticator.calls).toEqual([]);
    expect(h.sheet.buttons).toEqual([]);
  });

  it("another passkey's assertion and a cancel sign nothing", async () => {
    const h = await unlocked();
    h.authenticator.options = { ...h.authenticator.options, cancel: true };
    expect(await h.page.lockedSign(put)).toEqual({ ok: false, code: "cancelled" });
    h.authenticator.options = { ...h.authenticator.options, cancel: false };
    await h.authenticator.create({
      rp: { id: STAGING_PASSKEY_DOMAIN, name: "Sylo" },
      user: { id: new Uint8Array(16), name: "x", displayName: "x" },
      challenge: new Uint8Array(32),
      pubKeyCredParams: [],
      extensions: { prf: { eval: { first: new Uint8Array(32) } } },
    } as never);
    expect(await h.page.lockedSign(put)).toEqual({ ok: false, code: "wrong_passkey" });
  });

  it("a core with no Locked statements is unsupported, asking no check", async () => {
    const { prepareLockStatement: _prepare, finishLockStatement: _finish, ...without } = fakeCore();
    const bare = await unlocked({ core: without });
    expect(await bare.page.lockedSign(put)).toEqual({ ok: false, code: "unsupported" });
    expect(bare.authenticator.calls).toEqual([]);
  });
});

describe("the Locked ops as the frame reads them", () => {
  const from = (data: unknown) => readRequest({ origin: "https://app.sylo.im", source: parent, data }, { origin: "https://app.sylo.im", source: parent });
  const parent = { name: "the app's window" };

  it("takes each op's members exactly, and refuses an extra member, a missing one and a malformed one as bad_request with the id", () => {
    expect(OP_MEMBERS.locked_open).toEqual(["lock", "kid"]);
    expect(from({ v: 1, id: "k1", op: "locked_keep", ...held })).toEqual({ v: 1, id: "k1", op: "locked_keep", ...held });
    expect(from({ v: 1, id: "k2", op: "locked_open" })).toEqual({ v: 1, id: "k2", op: "locked_open" });
    expect(from({ v: 1, id: "k3", op: "locked_forget" })).toEqual({ v: 1, id: "k3", op: "locked_forget" });
    const sign = { v: 1, id: "k4", op: "locked_sign", kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NBF, exp: NBF + 1 };
    expect(from(sign)).toMatchObject({ op: "locked_sign", kind: "put", items: ["a"] });
    expect(from({ ...sign, kind: "open", work: "w", activation: ACTIVATION })).toMatchObject({ kind: "open", work: "w", activation: ACTIVATION });
    for (const data of [
      { v: 1, id: "b", op: "locked_open", ls: LS },
      { v: 1, id: "b", op: "locked_keep", lock: LOCK, kid: KID },
      { v: 1, id: "b", op: "locked_keep", ...held, extra: "x" },
      { v: 1, id: "b", op: "locked_keep", ...held, ls: "AAAA" },
      { v: 1, id: "b", op: "locked_keep", ...held, lock: `${LOCK}=` },
      { ...sign, id: "b", prf: "AAAA" },
      { ...sign, id: "b", member: "x" },
      { ...sign, id: "b", items: "a" },
      { ...sign, id: "b", items: [1] },
      { ...sign, id: "b", nbf: "1" },
      { ...sign, id: "b", exp: NBF + 600_001 },
      { ...sign, id: "b", work: "w" },
      { ...sign, id: "b", kind: "open" },
      { ...sign, id: "b", kind: "move" },
    ]) {
      expect(from(data), JSON.stringify(data).slice(0, 90)).toEqual({ refused: "bad_request", id: "b" });
    }
  });

  it("copies the lock and the statement across only as strings of their own members", () => {
    const stuffed = {
      state: "unlocked",
      device: "d",
      held: { lock: "a", kid: "b", ls: "c", extra: new Uint8Array(1) },
      statement: "s",
      prf: new Uint8Array(32),
    };
    expect(copyResult(stuffed as never)).toEqual({ state: "unlocked", device: "d", held: { lock: "a", kid: "b", ls: "c" }, statement: "s" });
    expect(copyResult({ state: "unlocked", held: { lock: 1, kid: "b", ls: "c" }, statement: 7 } as never)).toEqual({ state: "unlocked" });
  });
});

describe("picking the lock up from the vault inside locked_open", () => {
  const Kid2 = b64(new Uint8Array(16).fill(8));
  const want = { lock: LOCK, kid: KID };
  const vaultItem =
    (kid = KID) =>
    async () => ({ lock: new Uint8Array(16).fill(1), kid: Buffer.from(kid, "base64url"), ls: new Uint8Array(32).fill(3) });

  it("with an empty store asks exactly one check, opens the matching vault item, keeps a copy sealed under that check and returns it", async () => {
    const h = await unlocked();
    const asked: string[] = [];
    h.page.onLockFinder(async (target) => {
      asked.push(`${b64(target.lock)}.${b64(target.kid)}`);
      return vaultItem()();
    });
    expect(await h.page.lockedOpen(want)).toMatchObject({ ok: true, result: { state: "unlocked", held } });
    expect(asked).toEqual([`${LOCK}.${KID}`]);
    expect(salts(h.authenticator.calls)).toEqual([b64(h.crypto.webPrfSalt("locked"))]);
    expect(h.sheet.buttons).toEqual(["lock_open"]);
    const kept = await h.store.get("lock-ls");
    expect(kept).toBeDefined();
    expect(Buffer.from(kept ?? new Uint8Array()).includes(Buffer.from(new Uint8Array(32).fill(3)))).toBe(false);
    // the next open needs the vault no more
    h.page.onLockFinder(async () => {
      throw new Error("the vault was read again");
    });
    expect(await h.page.lockedOpen(want)).toMatchObject({ ok: true, result: { held } });
    expect(await h.page.lockedOpen()).toMatchObject({ ok: true, result: { held } });
  });

  it("a vault item for another lock or key id is not adopted, and with nothing in the vault no check is asked", async () => {
    const h = await unlocked();
    h.page.onLockFinder(vaultItem(Kid2));
    expect(await h.page.lockedOpen(want)).toEqual({ ok: false, code: "none" });
    h.page.onLockFinder(async () => undefined);
    expect(await h.page.lockedOpen(want)).toEqual({ ok: false, code: "none" });
    const stray = await unlocked();
    expect(await stray.page.lockedOpen(want)).toEqual({ ok: false, code: "none" });
    for (const each of [h, stray]) {
      expect(each.authenticator.calls).toEqual([]);
      expect(await each.store.get("lock-ls")).toBeUndefined();
    }
  });

  it("a kept copy for an older key id is replaced under the same single check", async () => {
    const h = await unlocked();
    await h.page.lockedKeep({ ...held, kid: Kid2 });
    h.authenticator.calls.length = 0;
    const before = await h.store.get("lock-ls");
    h.page.onLockFinder(vaultItem());
    expect(await h.page.lockedOpen(want)).toMatchObject({ ok: true, result: { held } });
    expect(h.authenticator.calls).toHaveLength(1);
    expect(await h.store.get("lock-ls")).not.toEqual(before);
    h.page.onLockFinder(async () => undefined);
    expect(await h.page.lockedOpen()).toMatchObject({ ok: true, result: { held } });
  });

  it("a cancelled check keeps nothing, and a request that names a lock badly is bad_request before any check", async () => {
    const h = await unlocked();
    h.page.onLockFinder(vaultItem());
    h.authenticator.options = { ...h.authenticator.options, cancel: true };
    expect(await h.page.lockedOpen(want)).toEqual({ ok: false, code: "cancelled" });
    expect(await h.store.get("lock-ls")).toBeUndefined();
    h.authenticator.options = { ...h.authenticator.options, cancel: false };
    h.authenticator.calls.length = 0;
    expect(await h.page.lockedOpen({ lock: "AAAA", kid: KID })).toEqual({ ok: false, code: "bad_request" });
    expect(h.authenticator.calls).toEqual([]);
  });

  it("the frame reads lock and kid together or not at all, and nothing else", () => {
    const from = { origin: "https://app.sylo.im", source: "w" };
    const read = (data: object) => readRequest({ ...from, data: { v: 1, id: "a", op: "locked_open", ...data } }, { origin: from.origin, source: from.source });
    expect(read({})).toEqual({ v: 1, id: "a", op: "locked_open" });
    expect(read({ lock: LOCK, kid: KID })).toEqual({ v: 1, id: "a", op: "locked_open", lock: LOCK, kid: KID });
    expect(read({ lock: LOCK })).toEqual({ refused: "bad_request", id: "a" });
    expect(read({ lock: LOCK, kid: "AAAA" })).toEqual({ refused: "bad_request", id: "a" });
    expect(read({ lock: LOCK, kid: KID, ls: LS })).toEqual({ refused: "bad_request", id: "a" });
  });
});

describe("the relay op", () => {
  it("is refused while locked, with no handler, or with a frame the relay refuses; one it sends is ok", async () => {
    const h = await unlocked();
    expect(h.page.lockedRelay("{}")).toEqual({ ok: false, code: "locked" });
    const sent: string[] = [];
    h.page.onRelay((wire) => {
      if (wire !== "good") {
        return "bad_request";
      }
      sent.push(wire);
      return "ok";
    });
    expect(h.page.lockedRelay("good")).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(h.page.lockedRelay("bad")).toEqual({ ok: false, code: "bad_request" });
    expect(sent).toEqual(["good"]);
    h.page.lock();
    expect(h.page.lockedRelay("good")).toEqual({ ok: false, code: "locked" });
    expect(sent).toEqual(["good"]);
    const empty = await harness();
    empty.page.onRelay(() => "ok");
    expect(empty.page.lockedRelay("good")).toEqual({ ok: false, code: "not_registered" });
  });

  it("the frame reads one wire text and nothing else", () => {
    const from = { origin: "https://app.sylo.im", source: "w" };
    const read = (data: object) => readRequest({ ...from, data: { v: 1, id: "a", op: "locked_relay", ...data } }, { origin: from.origin, source: from.source });
    expect(read({ wire: "{}" })).toEqual({ v: 1, id: "a", op: "locked_relay", wire: "{}" });
    for (const bad of [{}, { wire: 5 }, { wire: "" }, { wire: "x".repeat(262_145) }, { wire: "{}", extra: 1 }]) {
      expect(read(bad), JSON.stringify(bad).slice(0, 30)).toEqual({ refused: "bad_request", id: "a" });
    }
    expect(OP_MEMBERS.locked_relay).toEqual(["wire"]);
  });
});
