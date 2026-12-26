// The look at the account's line and card, as the app runs it from launch (current-device.ts): only in a build that publishes them, once
// for a device while its account has both, again only after a while when something wasn't ready, never in the way of anything else. The
// look itself is core/people/own-line.ts; here it is stood in for, and what is checked is when it is asked and what is told.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { Published } from "../people/own-line.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { AppDevice } from "./app-device.ts";
import { CurrentDevice } from "./current-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const TARGET: BackendTarget = {
  origin: "https://api.example.com",
  backendToken: async () => "token",
  fetch: async () => {
    throw new TypeError("nothing here is fetched");
  },
};

/** A phone held as the app holds it, with the look stood in for by `answers` in turn (published once they run out). */
function held(answers: (Published | Error)[] | undefined, options: { peers?: boolean; slow?: boolean; stuck?: boolean } = {}) {
  const clock = { now: NOW };
  const looks: AppDevice[] = [];
  const told: string[] = [];
  let answer = (): void => undefined;
  const answered = options.slow === true ? new Promise<void>((resolve) => (answer = resolve)) : Promise.resolve();
  const store = memoryStore();
  const keys = fakeKeys();
  /** What the talk keys' keeper (core/people/talk-keeper.ts) was asked, beside how many looks at the line were over by then. */
  const talk: string[] = [];
  let over = 0;
  const current = new CurrentDevice({
    talk: { look: () => void talk.push(`look after ${over}`), again: () => void talk.push("again") },
    open: async () => {
      const device = await AppDevice.open(store, "staging", { now: () => clock.now, crypto, keys });
      if (options.stuck === true && device !== undefined) {
        Object.defineProperty(device, "movable", { value: true });
      }
      return device;
    },
    move: async (device) => (options.stuck === true ? { ok: false, failure: "network" } : { ok: true, device }),
    now: () => clock.now,
    ...(options.peers === true ? { peers: true } : {}),
    ...(answers === undefined
      ? {}
      : {
          publish: async (device: AppDevice) => {
            looks.push(device);
            await answered;
            over += 1;
            const next = answers.shift() ?? { state: "published" as const };
            if (next instanceof Error) {
              throw next;
            }
            return next;
          },
          reportRecord: (failure: string) => told.push(failure),
        }),
    reportScopes: (failure) => told.push(failure),
  });
  /** One call of the app's, and whatever it set going seen through. */
  const ready = async () => {
    const device = await current.ready(TARGET);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return device;
  };
  return { current, clock, looks, told, talk, ready, answer: () => answer() };
}

describe("the look at the account's line and card", () => {
  it("never runs in a build that doesn't publish them", async () => {
    const h = held(undefined);
    await h.ready();
    await h.ready();
    expect(h.looks).toEqual([]);
    expect(h.told).toEqual([]);
  });

  it("has the talk keys looked at once it is over, at once when it published the line their card needs", async () => {
    const h = held([{ state: "waiting", why: "cores" }]);
    await h.ready();
    expect(h.talk).toEqual(["look after 1"]);
    // a connection that sets no look at the line going asks for theirs all the same: the keeper has its own pace
    await h.ready();
    expect(h.talk).toEqual(["look after 1", "look after 1"]);
    // a person who asks for the line now
    expect(await h.current.publishNow(TARGET)).toEqual({ state: "published" });
    expect(h.talk.slice(2)).toEqual(["look after 1", "again", "look after 2"]);
  });

  it("runs once for a device whose account has both, however often the app asks for the device", async () => {
    const h = held([]);
    const device = await h.ready();
    await h.ready();
    h.clock.now += 86_400_000;
    await h.ready();
    expect(h.looks).toEqual([device]);
  });

  it("looks again after five minutes when something wasn't ready, and not before", async () => {
    const h = held([{ state: "waiting", why: "cores" }]);
    await h.ready();
    h.clock.now += 299_999;
    await h.ready();
    expect(h.looks).toHaveLength(1);
    h.clock.now += 1;
    await h.ready();
    expect(h.looks).toHaveLength(2);
    // nothing of a wait is reported: a device that has yet to update is no fault
    expect(h.told).toEqual([]);
  });

  it("a check the person dismissed isn't asked again for a day", async () => {
    const h = held([{ state: "waiting", why: "cancelled", again: 86_400_000 }]);
    await h.ready();
    h.clock.now += 86_399_999;
    await h.ready();
    expect(h.looks).toHaveLength(1);
    h.clock.now += 1;
    await h.ready();
    expect(h.looks).toHaveLength(2);
  });

  it("waits as long as the look asks: an hour after a refusal, what the backend said, never less than five minutes", async () => {
    const h = held([
      { state: "waiting", why: "rate_limited", again: 7_200_000 },
      { state: "waiting", why: "unexpected", again: 1000 },
    ]);
    await h.ready();
    h.clock.now += 7_199_999;
    await h.ready();
    expect(h.looks).toHaveLength(1);
    h.clock.now += 1;
    await h.ready();
    expect(h.looks).toHaveLength(2);
    h.clock.now += 299_999;
    await h.ready();
    expect(h.looks).toHaveLength(2);
    h.clock.now += 1;
    await h.ready();
    expect(h.looks).toHaveLength(3);
  });

  it("looks again mid-run when the device's chain lists a new peers epoch: its card is to publish", async () => {
    const h = held([]);
    const device = await h.ready();
    await h.ready();
    expect(h.looks).toHaveLength(1);
    await device?.headAddingEpoch("peers")?.keep();
    await h.ready();
    expect(h.looks).toHaveLength(2);
    await h.ready();
    expect(h.looks).toHaveLength(2);
  });

  it("looks again when told a card that went with a head wasn't stored", async () => {
    const h = held([]);
    await h.ready();
    h.current.lookAgain();
    await h.ready();
    await h.ready();
    expect(h.looks).toHaveLength(2);
  });

  it("a line that doesn't pass is told once, by its code, and left for an hour: it is never started over by itself", async () => {
    const h = held([
      { state: "broken", why: "line_mismatch" },
      { state: "broken", why: "line_mismatch" },
    ]);
    await h.ready();
    await h.ready();
    h.clock.now += 3_600_000;
    await h.ready();
    expect(h.looks).toHaveLength(2);
    expect(h.told).toEqual(["record:line_mismatch"]);
  });

  it("a look that throws is told by its class and stops nothing: the device is given all the same", async () => {
    const h = held([new TypeError("boom")]);
    expect(await h.ready()).toBeDefined();
    expect(h.told).toEqual(["record:threw:TypeError"]);
  });

  it("looks now for a person who asks, whatever wait is on, and gives what it came to", async () => {
    const h = held([
      { state: "waiting", why: "cancelled", again: 86_400_000 },
      { state: "waiting", why: "cores" },
    ]);
    await h.ready();
    expect(await h.current.publishNow(TARGET)).toEqual({ state: "waiting", why: "cores" });
    expect(h.looks).toHaveLength(2);
    expect(await h.current.publishNow(TARGET)).toEqual({ state: "published" });
    expect(h.looks).toHaveLength(3);
  });

  it("asked before any look ran, or while one runs, gives that look's outcome and starts no second one", async () => {
    const h = held([{ state: "waiting", why: "cancelled", again: 86_400_000 }]);
    expect(await h.current.publishNow(TARGET)).toMatchObject({ why: "cancelled" });
    expect(h.looks).toHaveLength(1);
    // one under way: the check is on screen when the person taps
    const again = held([{ state: "waiting", why: "cancelled", again: 86_400_000 }], { slow: true });
    await again.ready();
    expect(again.looks).toHaveLength(1);
    const asked = again.current.publishNow(TARGET);
    again.answer();
    expect(await asked).toMatchObject({ why: "cancelled" });
    expect(again.looks).toHaveLength(1);
  });

  it("two asks at once share one look", async () => {
    const h = held([{ state: "waiting", why: "network" }]);
    const both = await Promise.all([h.current.publishNow(TARGET), h.current.publishNow(TARGET)]);
    expect(both).toEqual([
      { state: "waiting", why: "network" },
      { state: "waiting", why: "network" },
    ]);
    expect(h.looks).toHaveLength(1);
  });

  it("two asks at once share one look and its answer while a wait holds the background's back", async () => {
    const h = held([
      { state: "waiting", why: "cancelled", again: 86_400_000 },
      { state: "waiting", why: "cores" },
    ]);
    await h.ready();
    const both = await Promise.all([h.current.publishNow(TARGET), h.current.publishNow(TARGET)]);
    expect(both).toEqual([
      { state: "waiting", why: "cores" },
      { state: "waiting", why: "cores" },
    ]);
    expect(h.looks).toHaveLength(2);
  });

  it("a call of the app's meanwhile starts no look beside the one asked for", async () => {
    const h = held([{ state: "waiting", why: "cores" }], { slow: true });
    const asked = h.current.publishNow(TARGET);
    await h.ready();
    h.clock.now += 86_400_000;
    await h.ready();
    expect(h.looks).toHaveLength(1);
    h.answer();
    expect(await asked).toEqual({ state: "waiting", why: "cores" });
  });

  it("signs nothing with keys that are still to move", async () => {
    const h = held([], { stuck: true });
    expect(await h.current.publishNow(TARGET)).toEqual({ state: "waiting", why: "moving" });
    expect(h.looks).toEqual([]);
  });

  it("asked in a build that publishes nothing, does nothing; one that throws gives nothing", async () => {
    expect(await held(undefined).current.publishNow(TARGET)).toBeUndefined();
    expect(await held([new Error("gone")]).current.publishNow(TARGET)).toBeUndefined();
  });
});

describe("the scope peers in what the app's signer signs", () => {
  /** Your Sylo's activation, on the chain the phone holds once it lists a `peers` epoch. */
  async function asked(peers: boolean) {
    const h = held(undefined, { peers });
    const device = await h.ready();
    if (device === undefined) {
      throw new Error("no device");
    }
    await device.headAddingEpoch("peers")?.keep();
    const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const key = encodeBase64url(sylo.createActivation().keyObject);
    const signer = await h.current.signer(TARGET, undefined);
    return { frame: await signer?.subIntent?.(key, "peers", undefined, "open"), other: await signer?.subIntent?.(key, "profile") };
  }

  it("is named only in a build with the switch on", async () => {
    expect((await asked(true)).frame).toBeDefined();
    const off = await asked(false);
    expect(off.frame).toBeUndefined();
    // and the scopes it signed before are signed as before
    expect(off.other).toBeDefined();
  });
});
