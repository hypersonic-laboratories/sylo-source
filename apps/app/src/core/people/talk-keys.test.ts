// The first talk keys of an account, made at a phone's start by itself (./talk-keys.ts), against the real crypto core on both sides: the phone's, and
// the backend's that checks every head, statement, card and proof (./test-talk.ts). A stop is a run of the app that ends at one step, whichever it is,
// with the step not done, done and its answer lost, or a write of the key store's torn; the app then starts again from what the phone and the backend hold.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, test, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { FAR_AHEAD_MS, lookAtTalk, TALK_BOX, type TalkDevice } from "./talk-keys.ts";
import { type Ending, Life, look, newPhone, opensServed, type Phone, secondPhone, start, talkInput } from "./test-talk.ts";

const ENDINGS: readonly Ending[] = ["before", "after", "torn"];
const DAY_MS = 86_400_000;

/** What must hold whenever a run is over: one epoch of the name at most, and no card out whose record isn't there (rules 371 and 374). */
function expectSound(phone: Phone): void {
  expect(phone.backend.epochs(TALK_BOX)).toBeLessThanOrEqual(1);
  if (phone.backend.served !== undefined) {
    expect(opensServed(phone)).toBe(true);
  }
}

describe.skipIf(noPhoneCore)("which devices take part", () => {
  test("a phone whose core is version 5; not one on a version 4 core, a WebAssembly core's device, or a dev device", async () => {
    const phone = await newPhone();
    expect(phone.device.talkDevice()).toBeDefined();
    const older = await phoneCore();
    const says = vi.spyOn(SyloCrypto.prototype, "coreVersion", "get").mockReturnValue(4);
    expect((await start(phone, new Life(), older)).device.talkDevice()).toBeUndefined();
    says.mockRestore();
    const web = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
    const onWeb = await AppDevice.reopen(phone.store, "staging", { now: Date.now, crypto: async () => web, keys: phone.keys });
    expect(onWeb?.talkDevice()).toBeUndefined();
    const dev = await AppDevice.open({ get: async () => undefined, set: async () => undefined, delete: async () => undefined }, "staging", {
      now: Date.now,
      crypto: phoneCore,
      keys: null,
    });
    expect(dev.talkDevice()).toBeUndefined();
  });
});

describe.skipIf(noPhoneCore)("the first keys", () => {
  test("the vault, one epoch, a record and card 1 of this count of rotations, and nobody is asked for anything", async () => {
    const phone = await newPhone();
    const looked = await look(phone);
    expect(looked).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
    expect(phone.backend.epochs(TALK_BOX)).toBe(1);
    expect(phone.backend.live).toHaveLength(1);
    expect(opensServed(phone)).toBe(true);
    expect(phone.keys.prompts).toEqual([]);
    const writes = phone.backend.log.filter((what) => !what.startsWith("GET "));
    // the record goes before its card
    expect(writes).toEqual(["POST /v1/bundle", "POST /v1/changesets", "PUT /v1/people/talk-card"]);
  });

  test("an account from before the vault has the vault added first, in a head of its own (rule 119)", async () => {
    const phone = await newPhone({ beforeVault: true });
    expect(phone.device.talkDevice()?.vault()).toBe("none");
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
    expect(phone.backend.log.filter((what) => what === "POST /v1/bundle")).toHaveLength(2);
    expect(phone.backend.epochs("vault")).toBe(1);
    expectSound(phone);
  });

  test("a later start finds them and writes nothing", async () => {
    const phone = await newPhone();
    const first = await look(phone);
    phone.backend.log.splice(0);
    const again = await start(phone);
    expect(await look(again)).toEqual(first);
    expect(phone.backend.log.filter((what) => !what.startsWith("GET "))).toEqual([]);
  });

  test("an account with no line has none, and nothing is written for it", async () => {
    const phone = await newPhone({ line: false });
    expect(await look(phone)).toEqual({ state: "waiting", why: "no_line" });
    expect(phone.backend.log.filter((what) => !what.startsWith("GET "))).toEqual([]);
  });

  /** Has the backend answer the card itself with `error`, as `refusing(phone, undefined)` has it take cards again. */
  function refusing(phone: Phone, error: string | undefined, detail?: string, status = 400): void {
    phone.backend.answer = (what) =>
      error !== undefined && what === "PUT /v1/people/talk-card"
        ? Response.json({ error, ...(detail === undefined ? {} : { detail }) }, { status })
        : undefined;
  }

  test("a card the backend refuses for good leaves no record behind, however often the app starts", async () => {
    const phone = await newPhone();
    for (const [error, detail] of [["card_refused", "closed"], ["card_refused", "bad_signature"], ["not_found"]] as const) {
      refusing(phone, error, detail);
      for (const each of [phone, await start(phone), await start(phone)]) {
        expect(await look(each)).toMatchObject({ state: "waiting", why: detail ?? error });
        expect(phone.backend.live).toEqual([]);
      }
    }
    refusing(phone, undefined);
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
    expect(phone.backend.live).toHaveLength(1);
    expectSound(phone);
  });

  test("a refusal about time, a limit or no answer keeps the record, and the same card goes again in the run", async () => {
    for (const [error, status] of [
      ["rate_limited", 429],
      ["stale_request", 401],
      ["unauthenticated", 401],
      ["internal", 500],
    ] as const) {
      const phone = await newPhone();
      refusing(phone, error, undefined, status);
      expect(await look(phone), error).toMatchObject({ state: "waiting" });
      const kept = phone.backend.live;
      expect(kept, error).toHaveLength(1);
      expect(await look(phone), error).toMatchObject({ state: "waiting" });
      expect(phone.backend.live, error).toEqual(kept);
      refusing(phone, undefined);
      expect(await look(phone), error).toMatchObject({ state: "ready", record: { id: kept[0] } });
    }
  });

  test("a card that may be out, since no answer to it came, keeps its record though it is refused for good after", async () => {
    const phone = await newPhone();
    refusing(phone, "internal", undefined, 500);
    await look(phone);
    const kept = phone.backend.live;
    refusing(phone, "card_refused", "closed");
    expect(await look(phone)).toMatchObject({ state: "waiting", why: "closed" });
    expect(await look(phone)).toMatchObject({ state: "waiting", why: "closed" });
    expect(kept).toHaveLength(1);
    expect(phone.backend.live).toEqual(kept);
  });

  test("a record that couldn't be deleted then is the one the next look goes on with, and deletes", async () => {
    const phone = await newPhone();
    refusing(phone, "card_refused", "closed");
    const { answer } = phone.backend;
    let changes = 0;
    phone.backend.answer = (what) => {
      changes += what === "POST /v1/changesets" ? 1 : 0;
      // the first stores the record, the second would delete it
      return what === "POST /v1/changesets" && changes === 2 ? Response.json({ error: "internal" }, { status: 500 }) : answer?.(what);
    };
    await look(phone);
    expect(phone.backend.live).toHaveLength(1);
    expect(await look(phone)).toMatchObject({ state: "waiting", why: "closed" });
    expect(phone.backend.live).toEqual([]);
    expect(phone.backend.records.size).toBe(1);
  });

  test("a record deleted while its card had no answer is let go of: a later look of the same run makes the next keys", async () => {
    const phone = await newPhone();
    refusing(phone, "internal", undefined, 500);
    await look(phone);
    const [id = ""] = phone.backend.live;
    phone.backend.records.set(id, { version: 2, envelope: undefined });
    refusing(phone, undefined);
    expect(await look(phone)).toMatchObject({ state: "waiting", why: "version_conflict" });
    expect(await look(phone)).toMatchObject({ state: "ready", number: { rotations: 0, n: 1 } });
    expect(phone.backend.live).not.toContain(id);
    expectSound(phone);
  });

  test("the backend's daily limit is waited for as long as it says", async () => {
    const phone = await newPhone();
    phone.backend.answer = (what) =>
      what === "PUT /v1/people/talk-card" ? Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "7200" } }) : undefined;
    expect(await look(phone)).toEqual({ state: "waiting", why: "rate_limited", again: 7_200_000 });
  });

  test("a stop at any step, however it ends, leaves an account the next start makes ready", async () => {
    const whole = await newPhone({ beforeVault: true });
    const counted = await start(whole);
    expect(await look(counted)).toMatchObject({ state: "ready" });
    expect(counted.life.steps).toBeGreaterThan(8);
    for (const ending of ENDINGS) {
      for (let last = 1; last <= counted.life.steps; last += 1) {
        const phone = await newPhone({ beforeVault: true });
        const stopped = await start(phone, new Life(last, ending));
        const outcome = await look(stopped).catch(() => "ended");
        const where = `${ending} step ${last}`;
        expect(stopped.life.ended, where).toBe(true);
        expect(outcome === "ended" || (typeof outcome === "object" && outcome.state === "waiting"), where).toBe(true);
        const again = await start(phone);
        expect(await look(again), where).toMatchObject({ state: "ready", number: { rotations: 0 } });
        expectSound(again);
        // the card out is the first, or the second where the first's record was let go before its answer came
        expect(phone.backend.served?.n, where).toBe(1);
        expect(phone.keys.prompts, where).toEqual([]);
      }
    }
  }, 120_000);
});

describe.skipIf(noPhoneCore)("two phones at once", () => {
  test("whatever step the second one comes in at, both end on one epoch and one card, and the record not used is deleted", async () => {
    const whole = await newPhone({ beforeVault: true });
    const counted = await start(whole);
    await look(counted);
    const requests = whole.backend.log.length;
    for (let at = 0; at < requests; at += 1) {
      const phone = await newPhone({ beforeVault: true });
      const other = await secondPhone(phone);
      let seen = -1;
      let isOther = false;
      let theirs: unknown;
      const real = phone.target.fetch as FetchFn;
      phone.target = {
        ...phone.target,
        fetch: async (url, init) => {
          seen += 1;
          if (seen === at && !isOther) {
            isOther = true;
            theirs = await look(other);
          }
          return real(url, init);
        },
      };
      const mine = await look(phone);
      const where = `at request ${at}`;
      expect(theirs, where).toMatchObject({ state: "ready" });
      expect(mine, where).toMatchObject({ state: "ready" });
      expectSound(phone);
      expect(phone.backend.live, where).toHaveLength(1);
      expect(await look(other), where).toEqual(mine);
    }
  }, 60_000);

  test("a card taken first: this phone's own record goes, and the other's is used", async () => {
    const phone = await newPhone();
    const other = await secondPhone(phone);
    const real = phone.target.fetch as FetchFn;
    let isTaken = false;
    phone.target = {
      ...phone.target,
      fetch: async (url, init) => {
        if (url.endsWith("/v1/people/talk-card") && !isTaken) {
          isTaken = true;
          expect(await look(other)).toMatchObject({ state: "ready" });
          expect(phone.backend.live).toHaveLength(2);
        }
        return real(url, init);
      },
    };
    const looked = await look(phone);
    expect(looked).toEqual(await look(other));
    expect(phone.backend.live).toHaveLength(1);
    expect(phone.backend.talk).toHaveLength(1);
  });

  test("a record the phone can't open or that isn't there: the next card is made, never a second one under the same number", async () => {
    const phone = await newPhone();
    await look(phone);
    phone.backend.records.clear();
    expect(await look(await start(phone))).toMatchObject({ state: "ready", number: { rotations: 0, n: 2 } });
    expect(phone.backend.talk.map((each) => each.n)).toEqual([1, 2]);
    expect(phone.backend.epochs(TALK_BOX)).toBe(1);
  });

  test("a served card that doesn't pass this phone's own chain is no reason to make one", async () => {
    const phone = await newPhone();
    const stranger = await newPhone();
    await look(stranger);
    const card = stranger.backend.served?.card ?? new Uint8Array();
    phone.backend.talk.push({ rotations: 0, n: 1, card });
    expect(await look(phone)).toMatchObject({ state: "waiting" });
    expect(phone.backend.live).toEqual([]);
  });
});

describe.skipIf(noPhoneCore)("what stops it", () => {
  test("a rotation this phone keeps: nothing is asked for and nothing is written", async () => {
    const phone = await newPhone();
    const input = talkInput(phone);
    const device: TalkDevice = { ...input.device, rotationPending: async () => true };
    expect(await lookAtTalk({ ...input, device })).toEqual({ state: "waiting", why: "rotation" });
    expect(phone.backend.log).toEqual([]);
  });

  test("a phone another device locked out: nothing is made, and nothing is suggested", async () => {
    const phone = await newPhone();
    const input = talkInput(phone);
    const device: TalkDevice = { ...input.device, ownsIdentity: () => false };
    expect(await lookAtTalk({ ...input, device })).toEqual({ state: "removed" });
    expect(phone.backend.live).toEqual([]);
  });

  test("the backend out of reach is waited for", async () => {
    const phone = await newPhone();
    phone.backend.answer = () => new Response(null, { status: 503 });
    expect(await look(phone)).toMatchObject({ state: "waiting", why: "network" });
  });
});

/** The phone's own part, with what the core says of an epoch that isn't the person's put in its place: a head that lists one is only an attacker's. */
function withEpoch(phone: Phone, code: string, stand: ReturnType<TalkDevice["epoch"]>, more: Partial<TalkDevice> = {}): Parameters<typeof lookAtTalk>[0] {
  const input = talkInput(phone);
  const device: TalkDevice = {
    ...input.device,
    epoch: (scope) => (scope === TALK_BOX ? stand : input.device.epoch(scope)),
    make: () => ({ ok: false, code }),
    ...more,
  };
  return { ...input, device };
}

describe.skipIf(noPhoneCore)("an epoch that isn't the person's (rule 371)", () => {
  /** An account with its vault, a line and no talk card yet. */
  async function withVault(): Promise<Phone> {
    const phone = await newPhone();
    phone.backend.answer = (what) => (what === "POST /v1/changesets" ? new Response(null, { status: 503 }) : undefined);
    await look(phone);
    phone.backend.answer = undefined;
    phone.backend.log.splice(0);
    return phone;
  }

  test("is a reason to lock out once the chain and this phone's clock are ruled out, and nothing is added above it", async () => {
    const phone = await withVault();
    const heads = phone.backend.heads.length;
    expect(await lookAtTalk(withEpoch(phone, "key_mismatch", "current"))).toEqual({ state: "lock_out" });
    expect(phone.backend.heads).toHaveLength(heads);
    expect(phone.backend.live).toEqual([]);
    // what it rested on: the chain read again, then a proof made with this clock and taken
    expect(phone.backend.log.slice(-2)[0]).toBe("GET /v1/bundle");
    expect(phone.backend.log.at(-1)).toMatch(/^PUT \/v1\/devices\//);
  });

  test("a wrong clock says so, and suggests no lock-out", async () => {
    const phone = await withVault();
    phone.backend.skew = 10 * 60_000;
    expect(await lookAtTalk(withEpoch(phone, "key_mismatch", "current"))).toEqual({ state: "clock" });
  });

  test("no answer about the clock suggests nothing", async () => {
    const phone = await withVault();
    phone.backend.answer = (what) => (what.startsWith("PUT /v1/devices/") ? new Response(null, { status: 503 }) : undefined);
    expect(await lookAtTalk(withEpoch(phone, "key_mismatch", "current"))).toMatchObject({ state: "waiting", why: "network" });
  });

  test("a phone rotated out meanwhile suggests nothing", async () => {
    const phone = await withVault();
    let asked = 0;
    const ownsIdentity = (): boolean => {
      asked += 1;
      return asked < 2;
    };
    expect(await lookAtTalk(withEpoch(phone, "key_mismatch", "current", { ownsIdentity }))).toEqual({ state: "removed" });
  });

  test("one listed to start soon is waited out; one further ahead than any honest device lists it isn't", async () => {
    const phone = await withVault();
    expect(await lookAtTalk(withEpoch(phone, "no_current_epoch", { ahead: DAY_MS }))).toEqual({ state: "waiting", why: "epoch_ahead", again: DAY_MS });
    expect(await lookAtTalk(withEpoch(phone, "no_current_epoch", { ahead: FAR_AHEAD_MS }))).toMatchObject({ state: "waiting" });
    expect(await lookAtTalk(withEpoch(phone, "no_current_epoch", { ahead: FAR_AHEAD_MS + 1 }))).toEqual({ state: "lock_out" });
    // whoever put it there, no epoch goes above it
    expect(phone.backend.log.filter((what) => what === "POST /v1/bundle")).toEqual([]);
  });

  test("one of a kind this build doesn't know asks for an update, never a lock-out", async () => {
    const phone = await withVault();
    expect(await lookAtTalk(withEpoch(phone, "unknown_kem", "unknown_kem"))).toEqual({ state: "update" });
  });

  test("keys and a card that stand go on working whatever the epoch is: only making new ones meets it", async () => {
    const phone = await newPhone();
    const first = await look(phone);
    expect(await lookAtTalk(withEpoch(phone, "key_mismatch", "current"))).toEqual(first);
  });
});
