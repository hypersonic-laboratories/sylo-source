import { STAGING_APP_ORIGIN, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { describe, expect, it, vi } from "vitest";
import { sameBytes } from "./bytes.ts";
import { type fakeCore, splitSigned } from "./core.fixture.ts";
import { STORED } from "./device.ts";
import { listen } from "./frame.ts";
import { harness, MemoryStore } from "./harness.fixture.ts";
import { verifyRaw } from "./relay.fixture.ts";
import type { SigninPick, SigninView } from "./signin-sheet.ts";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function joined(options: Parameters<typeof harness>[0] = {}) {
  const h = await harness(options);
  const outcome = await h.page.join("Chrome on MacBook Pro");
  return { ...h, outcome };
}

describe("joining as a web device and unlocking", () => {
  it("join_end_to_end: the code is shown, the phone approves, the device is registered and the page unlocks", async () => {
    const h = await joined();
    expect(h.outcome).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(h.sheet.shown).toHaveLength(1);
    expect(h.sheet.buttons).toEqual(["create", "confirm", "unlock"]);
    expect(h.world.registered).toHaveLength(1);
    expect(h.world.registered[0]).toMatch(/ web$/);
    expect(h.world.heads).toHaveLength(2);
    expect([...h.store.entries.keys()].sort()).toEqual(
      [
        "account",
        "background",
        "background-pk",
        "device",
        "head",
        "passkey-pk",
        "sealed-credential",
        "sealed-recipient",
        "sealed-scopes",
        "sealed-session",
      ].sort(),
    );
    // one transaction wrote the join whole
    expect(h.store.writes).toHaveLength(1);
    expect(h.page.vault).toBeDefined();
  });

  it("one_salt_derives_both: every assertion and the creation ask for eval.first alone", async () => {
    const h = await joined();
    expect(h.authenticator.calls.map((call) => call.kind)).toEqual(["create", "get", "get"]);
    for (const call of h.authenticator.calls) {
      const prf = call.prf as { eval: Record<string, unknown> };
      expect(Object.keys(prf.eval)).toEqual(["first"]);
    }
  });

  it("at_rest_keys_use_entry_id: the passkey's user handle is random and is not the device's id, and the join unlocks under the entry id", async () => {
    const h = await joined();
    const device = await h.store.get(STORED.device);
    const handle = h.authenticator.calls[0]?.user;
    expect(device?.length).toBe(16);
    expect(handle?.length).toBe(16);
    expect(sameBytes(handle ?? new Uint8Array(), device ?? new Uint8Array())).toBe(false);
    // a page that sealed under the handle would not open its own rows
    const again = await h.page.unlock();
    expect(again.ok).toBe(true);
  });

  it("join_writes_nothing_before_transfer: a phone that says no leaves the store empty and no key behind", async () => {
    const h = await harness();
    h.world.auto.decline = true;
    const outcome = await h.page.join("Chrome on MacBook Pro");
    expect(outcome).toEqual({ ok: false, code: "declined" });
    expect(h.store.entries.size).toBe(0);
    expect(h.store.writes).toEqual([]);
    expect(h.world.registered).toEqual([]);
    expect((await h.page.status()).ok && (await h.page.status())).toMatchObject({ result: { state: "empty" } });
  });

  it("a relay that is down ends the join as offline, with nothing written", async () => {
    const h = await harness();
    h.world.down = true;
    const outcome = await h.page.join("Chrome on MacBook Pro");
    expect(outcome).toEqual({ ok: false, code: "offline" });
    expect(h.store.entries.size).toBe(0);
  });

  it("join_refused_unsigned_build: a production or staging build with no pinned release keys makes no passkey", async () => {
    for (const environment of ["production", "staging"] as const) {
      const h = await harness({ environment, signed: false });
      expect(await h.page.join("Chrome on MacBook Pro")).toEqual({ ok: false, code: "unsigned" });
      expect(h.authenticator.calls).toEqual([]);
      expect(h.store.entries.size).toBe(0);
    }
    const signed = await harness({ environment: "staging", signed: true });
    expect((await signed.page.join("Chrome on MacBook Pro")).ok).toBe(true);
  });

  it("a computer with no PRF is offered no device, and a module without the operations is unsupported", async () => {
    const none = await harness({ authenticator: { prf: "none" } });
    expect(await none.page.join("Chrome on MacBook Pro")).toEqual({ ok: false, code: "no_prf" });
    expect(none.store.entries.size).toBe(0);
    const bare = await harness({ core: "none" });
    expect(await bare.page.join("Chrome on MacBook Pro")).toEqual({ ok: false, code: "unsupported" });
  });

  it("a person who cancels the passkey prompt is cancelled, and a second join is already_registered", async () => {
    const cancelled = await harness({ authenticator: { cancel: true } });
    expect(await cancelled.page.join("Chrome on MacBook Pro")).toEqual({ ok: false, code: "cancelled" });
    expect(cancelled.store.entries.size).toBe(0);
    const h = await joined();
    expect(await h.page.join("Chrome on MacBook Pro")).toEqual({ ok: false, code: "already_registered" });
  });

  it("unlock_after_reload_one_assertion: a fresh page over the same storage is locked, and unlocks with exactly one assertion", async () => {
    const first = await joined();
    first.page.lock();
    const second = await harness({ store: first.store, world: first.world });
    expect(await second.page.status()).toMatchObject({ ok: true, result: { state: "locked" } });
    // a page loaded again asks the same authenticator, which holds the passkey
    const third = await harness({ store: first.store, world: first.world });
    third.authenticator.credentials.push(...first.authenticator.credentials);
    expect(await third.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(third.authenticator.calls.map((call) => call.kind)).toEqual(["get"]);
  });

  it("another passkey of this relying party is wrong_passkey, and nothing is held", async () => {
    const h = await joined();
    h.page.lock();
    await h.authenticator.create({
      rp: { id: STAGING_PASSKEY_DOMAIN, name: "Sylo" },
      user: { id: new Uint8Array(16), name: "x", displayName: "x" },
      challenge: new Uint8Array(32),
      pubKeyCredParams: [],
      extensions: { prf: { eval: { first: new Uint8Array(32) } } },
    } as never);
    const outcome = await h.page.unlock();
    expect(outcome).toEqual({ ok: false, code: "wrong_passkey" });
    expect(h.page.vault).toBeUndefined();
  });

  it("vault_secret_opens_only_under_vault_purpose: the sealed rows open with the keys in their slots, and a vault row never under the unlock key", async () => {
    const h = await harness();
    const core = h.core;
    if (core === undefined) {
      throw new Error("the harness has a core");
    }
    const prf = new Uint8Array(32).fill(9);
    const id = new Uint8Array(16).fill(3);
    const unlock = h.crypto.restKey({ prf: prf.slice(), id, purpose: "unlock" });
    const vault = h.crypto.restKey({ prf: prf.slice(), id, purpose: "vault" });
    if (!unlock.ok || !vault.ok) {
      throw new Error("keys");
    }
    const device = {} as never;
    const sealed = core.sealRest(device, { unlock: unlock.restKey, vault: vault.restKey });
    if (!sealed.ok) {
      throw new Error("sealed");
    }
    const rows = { id, account: new Uint8Array(32), recipient: sealed.recipient, scopes: sealed.scopes };
    expect(core.openRest({ ...rows, unlock: unlock.restKey, vault: vault.restKey }).ok).toBe(true);
    expect(core.openRest({ ...rows, unlock: vault.restKey, vault: unlock.restKey })).toEqual({ ok: false, code: "open_failed" });
    // and the page's own rows: its sealed credential opens under the unlock key it derives, not under the vault key
    expect(vault.restKey.open(sealed.recipient).ok).toBe(false);
  });

  it("refresh: a scope wrap the backend serves is opened and the sealed scopes are rewritten; a planted one is skipped", async () => {
    const h = await joined();
    h.page.lock();
    const before = await h.store.get(STORED.scopes);
    h.world.wraps = [
      { scope: "core", epoch: 1, envelope: new Uint8Array([1, 2, 3]) },
      { scope: "files", epoch: 1, envelope: new Uint8Array() },
    ];
    await h.page.unlock();
    const vault = h.page.vault;
    expect(vault).toBeDefined();
    const epochs = h.core?.epochs(vault?.webDevice as never).map((each) => `${each.scope}/${each.epoch}`);
    expect(epochs).toEqual(["vault/1", "core/1"]);
    expect(sameBytes((await h.store.get(STORED.scopes)) ?? new Uint8Array(), before ?? new Uint8Array())).toBe(false);
  });

  it("device_removed: an account head that no longer lists the device wipes the store without sending anything", async () => {
    const h = await joined();
    h.page.lock();
    h.world.removeDevices();
    const outcome = await h.page.unlock();
    expect(outcome).toEqual({ ok: false, code: "not_registered" });
    expect(h.store.entries.size).toBe(0);
    expect(h.world.cancels).toEqual([]);
  });
});

describe("what crosses to the app", () => {
  it("code_never_crosses_to_app: a join through the frame sends the app states and ids alone, never the code, a share, a ticket or a typed array", async () => {
    const h = await harness();
    const sent: unknown[] = [];
    const parent = { postMessage: (message: unknown, origin: string) => sent.push({ message, origin }) };
    const listeners: Record<string, (event: never) => void> = {};
    const win = {
      parent,
      addEventListener: (type: string, listener: (event: never) => void) => {
        listeners[type] = listener;
      },
      document: { addEventListener: () => undefined },
    };
    listen(win as never, h.page, STAGING_APP_ORIGIN);
    (listeners.message as (event: never) => void)({
      origin: STAGING_APP_ORIGIN,
      source: parent,
      data: { v: 1, id: "j", op: "join", label: "Chrome on MacBook Pro" },
    } as never);
    await vi.waitFor(() => expect(sent.some((each) => (each as { message: { id?: string } }).message.id === "j")).toBe(true));
    const shown = h.sheet.shown[0] ?? "";
    expect(shown.length).toBeGreaterThan(0);
    const text = JSON.stringify(sent);
    expect(text).not.toContain(shown);
    expect(text).not.toContain(shown.replace(/[^0-9A-Za-z]/g, ""));
    const typed = (value: unknown): boolean =>
      ArrayBuffer.isView(value) || value instanceof ArrayBuffer || (typeof value === "object" && value !== null && Object.values(value).some(typed));
    for (const { message, origin } of sent as { message: Record<string, unknown>; origin: string }[]) {
      expect(origin).toBe(STAGING_APP_ORIGIN);
      expect(typed(message)).toBe(false);
      const keys = Object.keys(message).sort().join(",");
      expect(["event,state,v", "id,ok,result,v"]).toContain(keys);
      if ("result" in message) {
        expect(
          Object.keys(message.result as object)
            .sort()
            .join(","),
        ).toMatch(/^(device,state|state)$/);
      }
    }
  });
});

describe("locking", () => {
  it("lock drops the device and tells the listeners at once; touch and the idle deadline keep time", async () => {
    const h = await joined();
    const heard: string[] = [];
    h.page.onLocked(() => heard.push("locked"));
    h.page.onState((state) => heard.push(state));
    h.page.lock();
    expect(heard).toEqual(["locked", "locked"]);
    expect(h.page.vault).toBeUndefined();
    expect((h.core as ReturnType<typeof fakeCore>).handles.dropped.size).toBeGreaterThan(0);
    await h.page.unlock();
    h.clock.pass(14 * 60_000);
    h.page.touch();
    h.clock.pass(14 * 60_000);
    expect(h.page.vault).toBeDefined();
    h.clock.pass(2 * 60_000);
    expect(h.page.msUntilLock).toBeUndefined();
    expect(h.page.vault).toBeUndefined();
  });

  it("a lock that comes while the person answers the passkey prompt wins: nothing is held", async () => {
    const h = await joined();
    h.page.lock();
    h.sheet.hold = true;
    const pending = h.page.unlock();
    await settle();
    await settle();
    h.page.lock();
    expect(await pending).toEqual({ ok: false, code: "locked" });
    expect(h.page.vault).toBeUndefined();
  });

  it("the storage going from under the page locks it", async () => {
    const h = await joined();
    h.store.lose();
    expect(h.page.vault).toBeUndefined();
  });
});

describe("retiring on sign-out", () => {
  it("retire_wipes_store: every name but pending-retire is gone at once, the statement is signed by the background key, and it is sent on", async () => {
    const h = await joined();
    const backgroundPk = (await h.store.get(STORED.backgroundPk)) ?? new Uint8Array();
    const account = (await h.store.get(STORED.account)) ?? new Uint8Array();
    h.world.down = true;
    expect(await h.page.retire()).toEqual({ ok: true, result: { state: "empty" } });
    await settle();
    expect([...h.store.entries.keys()]).toEqual([STORED.pendingRetire]);
    expect(h.page.vault).toBeUndefined();
    expect(h.world.cancels).toEqual([]);
    // the next boot sends it
    h.world.down = false;
    await h.page.resendPending();
    expect(h.store.entries.size).toBe(0);
    expect(h.world.cancels).toHaveLength(1);
    const statement = splitSigned(h.world.cancels[0] ?? new Uint8Array());
    expect(verifyRaw(backgroundPk, statement.body, statement.signature)).toBe(true);
    expect(sameBytes(statement.body.slice(0, 32), account)).toBe(true);
    expect(
      sameBytes(
        statement.body.slice(32, 64),
        h.world.heads.at(-1) ? (h.crypto.decodeObject("bundle", h.world.heads.at(-1) ?? new Uint8Array()) as { id: Uint8Array }).id : new Uint8Array(),
      ),
    ).toBe(true);
  });

  it("pending_retire_send_keeps_a_newer_join: a retire sent late clears its own row, never the device joined since", async () => {
    const h = await joined();
    h.world.down = true;
    await h.page.retire();
    await settle();
    expect([...h.store.entries.keys()]).toEqual([STORED.pendingRetire]);
    // The person signs in again and joins this computer before the statement went out; it goes at the next boot.
    h.world.down = false;
    expect((await h.page.join("Chrome on MacBook Pro")).ok).toBe(true);
    const device = await h.store.get(STORED.device);
    await h.page.resendPending();
    expect(h.world.cancels).toHaveLength(1);
    expect(await h.store.get(STORED.pendingRetire)).toBeUndefined();
    expect(sameBytes((await h.store.get(STORED.device)) ?? new Uint8Array(), device ?? new Uint8Array(1))).toBe(true);
    expect(h.store.entries.size).toBeGreaterThan(1);
  });

  it("retire works while locked, and with nothing to retire it only empties the storage", async () => {
    const h = await joined();
    h.page.lock();
    await h.page.retire();
    await settle();
    expect(h.world.cancels).toHaveLength(1);
    const empty = await harness({ store: new MemoryStore() });
    expect(await empty.page.retire()).toEqual({ ok: true, result: { state: "empty" } });
    expect(empty.world.cancels).toEqual([]);
  });
});

describe("the sign-in card", () => {
  const view: SigninView = { host: "login.example.com", where: { kind: "cloud" }, field: "password", offers: [], empty: "saved" };
  const click = { timeStamp: 1000, isTrusted: true };

  /** A joined page whose sheet can draw a card, and whose fill session is a handler the test writes. */
  async function carded(options: Parameters<typeof harness>[0] = {}) {
    const h = await joined(options);
    const asked: SigninView[] = [];
    let choose: (pick: SigninPick) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    Object.assign(h.sheet, {
      askSignin: (shown: SigninView) => {
        asked.push(shown);
        return new Promise<SigninPick>((resolve, no) => {
          choose = resolve;
          reject = no;
        });
      },
    });
    const gets = vi.spyOn(h.authenticator, "get");
    const credential = h.authenticator.credentials[0]?.id ?? new Uint8Array();
    return {
      ...h,
      asked,
      gets,
      credential,
      choose: (pick: SigninPick) => choose(pick),
      cancelCard: () => reject(Object.assign(new Error("x"), { name: "NotAllowedError" })),
    };
  }

  it("answers locked while locked, not_registered with no device, none with no fill session, and unsupported where the sheet draws no card", async () => {
    const h = await carded();
    h.page.onSignin(async () => ({ ok: true }));
    h.page.lock();
    expect(await h.page.signin("run-1")).toEqual({ ok: false, code: "locked" });
    const empty = await harness();
    empty.page.onSignin(async () => ({ ok: true }));
    expect(await empty.page.signin("run-1")).toEqual({ ok: false, code: "not_registered" });

    const bare = await joined();
    expect(await bare.page.signin("run-1")).toEqual({ ok: false, code: "none" });
    bare.page.onSignin(async () => ({ ok: true }));
    expect(await bare.page.signin("run-1")).toEqual({ ok: false, code: "unsupported" });
  });

  it("answers the page's state once the person answered, and the handler's code otherwise; a handler that is taken away leaves none", async () => {
    const h = await carded();
    const stop = h.page.onSignin(async () => ({ ok: true }));
    const outcome = await h.page.signin("run-1");
    expect(outcome).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(Object.keys((outcome as { result: object }).result).sort()).toEqual(["device", "state"]);
    stop();
    expect(await h.page.signin("run-1")).toEqual({ ok: false, code: "none" });
    h.page.onSignin(async () => ({ ok: false, code: "level" }));
    expect(await h.page.signin("run-1")).toEqual({ ok: false, code: "level" });
  });

  it("the check before a sign-in: one assertion, user verification required, this device's credential only, the key page's relying party, a fresh challenge each time", async () => {
    const h = await carded();
    const before = h.gets.mock.calls.length;
    const challenges: string[] = [];
    h.page.onSignin(async (_run, host) => {
      for (let each = 0; each < 2; each += 1) {
        expect(await host.present(click)).toBe(true);
      }
      return { ok: true };
    });
    await h.page.signin("run-1");
    expect(h.gets.mock.calls.length - before).toBe(2);
    for (const [options] of h.gets.mock.calls.slice(before)) {
      expect(options.userVerification).toBe("required");
      expect(options.rpId).toBe(STAGING_PASSKEY_DOMAIN);
      expect(options.allowCredentials).toHaveLength(1);
      expect(sameBytes(new Uint8Array(options.allowCredentials?.[0]?.id as ArrayBuffer), h.credential)).toBe(true);
      expect(new Uint8Array(options.challenge as ArrayBuffer)).toHaveLength(32);
      challenges.push(Buffer.from(options.challenge as ArrayBuffer).toString("hex"));
    }
    expect(new Set(challenges).size).toBe(2);
  });

  it("is not verified without user verification, or for another passkey of this relying party, and a cancelled prompt rejects as cancelled", async () => {
    const h = await carded();
    const results: boolean[] = [];
    h.page.onSignin(async (_run, host) => {
      results.push(await host.present(click));
      return { ok: true };
    });
    // no user verification: user presence alone
    h.authenticator.options.flags = 0x01;
    await h.page.signin("run-1");
    h.authenticator.options.flags = undefined as never;
    // another passkey of the same relying party answers
    await h.authenticator.create({
      rp: { id: STAGING_PASSKEY_DOMAIN, name: "Sylo" },
      user: { id: new Uint8Array(16), name: "x", displayName: "x" },
      challenge: new Uint8Array(32),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      extensions: { prf: { eval: { first: new Uint8Array(32) } } } as never,
    });
    h.authenticator.pick = 1;
    await h.page.signin("run-1");
    h.authenticator.pick = 0;
    await h.page.signin("run-1");
    expect(results).toEqual([false, false, true]);

    const refusing = await carded({ authenticator: {} });
    refusing.page.onSignin(async (_run, host) => {
      await host.present(click);
      return { ok: true };
    });
    refusing.authenticator.options.cancel = true;
    expect(await refusing.page.signin("run-1")).toEqual({ ok: false, code: "cancelled" });
  });

  it("an assertion is never run in the frame for a click that was not seen unobscured or is not the person's: it goes to the page's own window, and a refused window is no check", async () => {
    const unseen = await carded();
    // the frame was not seen unobscured: the gate has nothing visible
    unseen.gate.unwatch();
    unseen.page.onSignin(async (_run, host) => {
      await host.present(click);
      return { ok: true };
    });
    const before = unseen.gets.mock.calls.length;
    expect(await unseen.page.signin("run-1")).toEqual({ ok: false, code: "cancelled" });
    expect(unseen.gets.mock.calls.length).toBe(before);
    expect(unseen.windows).toHaveLength(1);

    const synthetic = await carded();
    synthetic.page.onSignin(async (_run, host) => {
      await host.present({ timeStamp: 1000, isTrusted: false });
      return { ok: true };
    });
    const start = synthetic.gets.mock.calls.length;
    expect(await synthetic.page.signin("run-1")).toEqual({ ok: false, code: "cancelled" });
    expect(synthetic.gets.mock.calls.length).toBe(start);
    expect(synthetic.windows).toHaveLength(1);
  });

  it("the card is one ceremony at a time, ends when the panel closes (cancel) or the page locks, and a check after the lock is none", async () => {
    const h = await carded();
    let host: Parameters<Parameters<typeof h.page.onSignin>[0]>[1] | undefined;
    h.page.onSignin(async (_run, given) => {
      host = given;
      await given.ask(view);
      return { ok: true };
    });
    const first = h.page.signin("run-1");
    await settle();
    expect(h.asked).toEqual([view]);
    expect(await h.page.signin("run-2")).toEqual({ ok: false, code: "busy" });
    await h.page.cancel();
    h.cancelCard();
    expect(await first).toEqual({ ok: false, code: "cancelled" });

    const lockedMid = h.page.signin("run-1");
    await settle();
    h.page.lock();
    h.cancelCard();
    expect(await lockedMid).toEqual({ ok: false, code: "locked" });
    const before = h.gets.mock.calls.length;
    expect(await host?.present(click)).toBe(false);
    expect(h.gets.mock.calls.length).toBe(before);
  });

  it("the page's passkey id is dropped at the lock and found again at the next unlock", async () => {
    const h = await carded();
    const results: boolean[] = [];
    h.page.onSignin(async (_run, host) => {
      results.push(await host.present(click));
      return { ok: true };
    });
    await h.page.signin("run-1");
    h.page.lock();
    expect((await h.page.unlock()).ok).toBe(true);
    await h.page.signin("run-1");
    expect(results).toEqual([true, true]);
  });
});
