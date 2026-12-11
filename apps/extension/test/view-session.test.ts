// The extension's end of the sealed view, with the real crypto core: the offer it takes, the ones it refuses, its own end of a view's life, and
// the keys it wipes. The phone here is a device with WebCrypto keys, as the end-to-end test's is.
import { readFileSync } from "node:fs";
import { type KeyRole, type PlatformDevice, type Result, type SealedView, SyloCrypto, type TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { encodeViewMsg, Reassembly, readViewMsg, slices } from "@sylo/protocol/box/view";
import { describe, expect, it, vi } from "vitest";
import { edgeHeadSource, type HeadSource, HeadWatch, MAX_PAGE_BYTES, PinnedHeads, WATCH_MS } from "../src/head-refresh.ts";
import type { LinkStore } from "../src/link.ts";
import { chromeViewKeys } from "../src/view-keys.ts";
import { AHEAD_HEAD_MS, RECHECK_MS, TAKE_HEAD_MS, VIEW_LIFE_MS, type ViewKeys, ViewSessions } from "../src/view-session.ts";

const subtle = globalThis.crypto.subtle;
type Pair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };
const wasm = await WebAssembly.compile(readFileSync(new URL("../../../crypto/wasm/dist/wasm/sylo_crypto.wasm", import.meta.url)));
const NOW = 1_790_000_000_000;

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
async function sign(key: Pair, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, message.slice()));
}
function der(raw: Uint8Array): Uint8Array {
  const integer = (value: Uint8Array): number[] => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) {
      start += 1;
    }
    const digits = [...value.subarray(start)];
    return [0x02, ((digits[0] ?? 0) & 0x80 ? 1 : 0) + digits.length, ...((digits[0] ?? 0) & 0x80 ? [0] : []), ...digits];
  };
  const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
  return Uint8Array.of(0x30, body.length, ...body);
}

/** An account whose pinned head is its second, a phone with a presence key, and an extension with a session key. */
async function world(second?: Awaited<ReturnType<typeof another>>) {
  const phone = SyloCrypto.instantiate(wasm, { environment: "production" });
  const keys = { background: await keyPair(), biometric: await keyPair() };
  const device = ok(
    phone.createDevice({
      keys: [
        { role: "background", pk: keys.background.pk },
        { role: "biometric", pk: keys.biometric.pk },
      ],
    }),
  ).device;
  const epochs = ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: NOW }));
  const genesis = ok(device.genesis({ at: NOW, epochs })).head;
  const opened = ok(phone.openChain({ heads: [genesis], pinned: null }));
  const head = ok(
    device.signHead({
      seq: 1,
      account: opened.account,
      prev: opened.chain.last().head,
      at: NOW,
      devices: listing(second === undefined ? [device.deviceEntry()] : [device.deviceEntry(), second.device.deviceEntry()]),
      scopes: epochs.map((epoch) => device.epochEntry(epoch)),
      ext: { vault: 1 },
    }),
  ).head;
  return { phone, device, keys, account: opened.account, genesis, head, session: await keyPair() };
}
type World = Awaited<ReturnType<typeof world>>;

/** A device of the account besides the first, with its own presence keys. */
async function another() {
  const phone = SyloCrypto.instantiate(wasm, { environment: "production" });
  const keys = { background: await keyPair(), biometric: await keyPair() };
  const device = ok(
    phone.createDevice({
      keys: [
        { role: "background", pk: keys.background.pk },
        { role: "biometric", pk: keys.biometric.pk },
      ],
    }),
  ).device;
  return { phone, device, keys };
}
type Other = Awaited<ReturnType<typeof another>>;

/** Device entries in the order a head lists them: by device id. */
function listing(entries: readonly TapeMap[]): TapeMap[] {
  const id = (entry: TapeMap): string => Buffer.from(entry.id as Uint8Array).toString("hex");
  return [...entries].sort((left, right) => id(left).localeCompare(id(right)));
}

/** The head after `w`'s pinned one, signed by the account's identity (the first device holds it), listing exactly `devices`. */
function later(w: World, devices: readonly TapeMap[], seq = 2, prevHeads: readonly Uint8Array[] = [w.genesis, w.head]): Uint8Array {
  const chain = ok(w.phone.openChain({ heads: prevHeads, pinned: null }));
  const epochs = ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: NOW }));
  return ok(
    w.device.signHead({
      seq,
      account: chain.account,
      prev: chain.chain.last().head,
      at: NOW,
      devices: listing(devices) as never,
      scopes: epochs.map((epoch) => w.device.epochEntry(epoch)),
      ext: { vault: 1 },
    }),
  ).head;
}

async function offerFor(
  w: World,
  over: { run?: string; browser?: Uint8Array; view?: string; by?: Other; role?: KeyRole } = {},
): Promise<{ viewer: SealedView; signed: Uint8Array }> {
  const signer = over.by ?? w;
  const begun = ok(w.phone.beginView({ browser: over.browser ?? w.session.pk }));
  // The phone signs with its background key, asking nobody; an app of an earlier version signed with its biometric key.
  const role: KeyRole = over.role ?? "background";
  const prepared = ok(
    (signer.device as PlatformDevice).prepare(
      "view-offer",
      { account: w.account, view: over.view ?? "v1", run: over.run ?? "run-1", browser: begun.browser, pk: begun.pk, at: NOW, exp: NOW + 60_000 },
      role,
    ),
  );
  const signed = ok(
    signer.device.finish({
      type: "view-offer",
      role,
      body: prepared.body,
      signature: der(await sign((role === "biometric" ? signer.keys.biometric : signer.keys.background).pair, prepared.message)),
    }),
  ).signed;
  ok(begun.sealedView.offered(signed));
  return { viewer: begun.sealedView, signed };
}

/** What the extension keeps and reads of the account: its storage, and the heads the edge serves, which a test may change as the account does. */
function stored(w: World, served: { heads: Uint8Array[] }) {
  const items: Record<string, unknown> = { "pairing.head": encodeBase64url(w.head), "pairing.account": encodeBase64url(w.account) };
  const store: LinkStore = {
    get: async (names) => Object.fromEntries(names.filter((name) => name in items).map((name) => [name, items[name]])),
    set: async (more) => void Object.assign(items, more),
    remove: async (names) => {
      for (const name of names) {
        delete items[name];
      }
    },
  };
  const source: HeadSource = { page: async (_, from) => (served.heads.length === 0 ? undefined : { heads: served.heads.slice(from) }) };
  return { items, store, source };
}

function harness(w: World, gate?: Promise<void>, served: { heads: Uint8Array[] } = { heads: [w.genesis, w.head] }, record?: ViewKeys["seen"]) {
  const extension = SyloCrypto.instantiate(wasm, { environment: "production" });
  const sent: string[] = [];
  const events: string[] = [];
  const taken = new Set<string>();
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const pin = { head: w.head };
  const keys: ViewKeys = {
    head: async () => pin.head,
    session: async () => ({
      pk: w.session.pk,
      sign: async (message) => {
        await gate;
        return sign(w.session.pair, message);
      },
    }),
    seen:
      record ??
      (async (offer) => {
        const id = Buffer.from(offer).toString("base64");
        const had = taken.has(id);
        taken.add(id);
        return had;
      }),
  };
  const kept = stored(w, served);
  // The clock the verified heads are aged by; a test moves it to say how long ago a head was read.
  const clock = { at: NOW };
  // The time the sessions read, which a test moves to say how long a view has been open; and what the popup was told of a web login watching.
  const time = { at: NOW + 1000 };
  const watching: (number | undefined)[] = [];
  const heads = new PinnedHeads({ store: kept.store, crypto: extension, source: kept.source, now: () => clock.at });
  const sessions = new ViewSessions({
    crypto: extension,
    keys,
    heads,
    send: (text) => {
      sent.push(text);
      return true;
    },
    opened: (view) => events.push(`opened ${view}`),
    input: (view, input) => events.push(`input ${view} ${input.kind}`),
    failed: (view, code) => events.push(`failed ${view} ${code}`),
    timers: {
      set: (run, ms) => {
        const timer = { run, ms, live: true };
        timers.push(timer);
        return timer;
      },
      clear: (timer) => {
        (timer as { live: boolean }).live = false;
      },
    },
    watching: (until) => watching.push(until),
    now: () => time.at,
    log: () => undefined,
  });
  return { sessions, sent, events, timers, kept, clock, heads, time, watching, pin };
}
const deliver = (sessions: ViewSessions, view: string, message: Uint8Array): void => {
  const parts = slices(message);
  for (const [at, data] of parts.entries()) {
    sessions.receive(encodeViewMsg({ view, more: at < parts.length - 1, data }));
  }
};
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));
/** The reply the extension wrote, whole. */
function replyOf(sent: string[], view: string): Uint8Array | undefined {
  const parts = new Reassembly();
  for (const text of sent) {
    const chunk = readViewMsg(text);
    const whole = chunk?.view === view ? parts.push(chunk.data, chunk.more) : undefined;
    if (whole instanceof Uint8Array) {
      return whole;
    }
  }
  return undefined;
}

describe("the extension's sealed views", () => {
  it("opens an offer against a pinned head that is not the account's first, and answers with a reply the phone opens", async () => {
    const w = await world();
    const { sessions, sent, events } = harness(w);
    const { viewer, signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    const reply = replyOf(sent, "v1");
    expect(reply).toBeDefined();
    ok(viewer.establish({ reply: reply as Uint8Array }));
    expect(sessions.isOpen("v1")).toBe(true);
  });

  it("opens an offer an app of an earlier version signed with its biometric key", async () => {
    const w = await world();
    const { sessions, sent, events } = harness(w);
    const { viewer, signed } = await offerFor(w, { role: "biometric" });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    ok(viewer.establish({ reply: replyOf(sent, "v1") as Uint8Array }));
    expect(sessions.isOpen("v1")).toBe(true);
  });

  it("refuses an offer for another run, another key of the browser, or one used before, and leaves no view", async () => {
    const w = await world();
    for (const [name, make, run, code] of [
      ["another run", () => offerFor(w, { run: "run-1" }), "run-2", "wrong_run"],
      ["another key", async () => offerFor(w, { browser: (await keyPair()).pk }), "run-1", "unknown_key"],
    ] as const) {
      const { sessions, sent, events } = harness(w);
      sessions.expect("v1", run);
      deliver(sessions, "v1", (await make()).signed);
      await settle();
      expect(events, name).toEqual([`failed v1 ${code}`]);
      expect(sent, name).toEqual([]);
      expect(sessions.isOpen("v1"), name).toBe(false);
    }
    // The same offer a second time, as after the worker restarted: the record of taken offers outlives the sessions.
    const { sessions, events } = harness(w);
    const again = harness(w);
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    sessions.forget("v1");
    // (a fresh harness has its own record; the first one's is the one a restarted worker would read back.)
    again.sessions.expect("v1", "run-1");
    deliver(again.sessions, "v1", signed);
    await settle();
    expect(again.events).toEqual(["opened v1"]);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events.at(-1)).toBe("failed v1 replayed_request");
  });

  it("ends a view on its own after its lifetime, and wipes the keys when it ends, whatever the edge does", async () => {
    const w = await world();
    const { sessions, sent, events, timers } = harness(w);
    const { viewer, signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    ok(viewer.establish({ reply: replyOf(sent, "v1") as Uint8Array }));
    expect(timers.map((timer) => timer.ms)).toEqual([VIEW_LIFE_MS, RECHECK_MS]);
    // The extension's own timer fires: the view is gone from the extension, and a message of the phone's opens as nothing.
    timers[0]?.run();
    expect(events.at(-1)).toBe("failed v1 lifetime");
    expect(sessions.isOpen("v1")).toBe(false);
    expect(timers[0]?.live).toBe(false);
    // With no view left sealed, the check of the devices has nothing to do and its timer is gone.
    expect(timers[1]?.live).toBe(false);
    const message = ok(viewer.seal(new Uint8Array([1]))).message;
    deliver(sessions, "v1", message);
    await settle();
    expect(events.filter((event) => event.startsWith("input"))).toEqual([]);
    // A view the edge forgets has its timer cleared too.
    const second = harness(w);
    const next = await offerFor(w, { view: "v2" });
    second.sessions.expect("v2", "run-1");
    deliver(second.sessions, "v2", next.signed);
    await settle();
    second.sessions.forget("v2");
    expect(second.timers[0]?.live).toBe(false);
    expect(second.timers[1]?.live).toBe(false);
    expect(second.sessions.isOpen("v2")).toBe(false);
  });

  it("answers nothing, arms no timer and keeps no keys for a view that was forgotten while its offer was being answered", async () => {
    const w = await world();
    let release: () => void = () => undefined;
    const { sessions, sent, events, timers } = harness(
      w,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    // The edge closes the view while the reply is being signed.
    sessions.forget("v1");
    release();
    await settle();
    expect(sent).toEqual([]);
    expect(events).toEqual([]);
    expect(timers).toEqual([]);
    expect(sessions.isOpen("v1")).toBe(false);
    // And a new view under the same id is not ended by a timer of the old one.
    sessions.expect("v1", "run-1");
    expect(sessions.isOpen("v1")).toBe(false);
  });
});

describe("a view kept through a pause of the link", () => {
  it("makes its channel again from the same device's next offer, with no new view and nothing else asked", async () => {
    const w = await world();
    const { sessions, sent, events } = harness(w);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    sessions.suspend();
    // the channel is gone, the view is not: nothing is sent into it, and it is waited for
    expect(sessions.isOpen("v1")).toBe(false);
    expect(sessions.send("v1", { kind: "closed" })).toBe(false);
    sent.length = 0;
    const second = await offerFor(w);
    deliver(sessions, "v1", second.signed);
    await settle();
    expect(events).toEqual(["opened v1", "opened v1"]);
    ok(second.viewer.establish({ reply: replyOf(sent, "v1") as Uint8Array }));
    expect(sessions.isOpen("v1")).toBe(true);
    expect(sessions.send("v1", { kind: "closed" })).toBe(true);
  });

  it("lets go of a message of the old channel that was still on its way, and still takes the device's next offer", async () => {
    const w = await world();
    const { sessions, events } = harness(w);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    sessions.suspend();
    deliver(sessions, "v1", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    await settle();
    expect(events).toEqual(["opened v1"]);
    const second = await offerFor(w);
    deliver(sessions, "v1", second.signed);
    await settle();
    expect(events).toEqual(["opened v1", "opened v1"]);
  });

  it("refuses the offer of another device of the account for a view that is not its own, and ends the view", async () => {
    const other = await another();
    const w = await world(other);
    const { sessions, events } = harness(w);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    sessions.suspend();
    const second = await offerFor(w, { by: other });
    deliver(sessions, "v1", second.signed);
    await settle();
    expect(events).toEqual(["opened v1", "failed v1 device_changed"]);
  });

  it("keeps the view's two hours from its first offer, not from the offer that made its channel again", async () => {
    const w = await world();
    const { sessions, events, timers, time } = harness(w);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    sessions.suspend();
    time.at += 30_000;
    const second = await offerFor(w);
    deliver(sessions, "v1", second.signed);
    await settle();
    expect(events).toEqual(["opened v1", "opened v1"]);
    const lives = timers.filter((timer) => timer.ms > 60 * 60_000);
    expect(lives.filter((timer) => timer.live).map((timer) => timer.ms)).toEqual([VIEW_LIFE_MS - 30_000]);
  });
});

// viewer-build-9 (N6): the phone put away closes its connection to the edge while the extension's link to the edge stays up, so the extension never paused the view's
// channel. The phone's fresh offer on its next connection reached a channel that was still open and was read as one of its messages (`out_of_order`): the view ended.
describe("a view whose device came back while the link stayed up", () => {
  it("makes its channel again from the same device's next offer, with the channel it had open", async () => {
    const w = await world();
    const { sessions, sent, events } = harness(w);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    expect(sessions.isOpen("v1")).toBe(true);
    sent.length = 0;
    const second = await offerFor(w);
    deliver(sessions, "v1", second.signed);
    await settle();
    expect(events).toEqual(["opened v1", "opened v1"]);
    ok(second.viewer.establish({ reply: replyOf(sent, "v1") as Uint8Array }));
    expect(sessions.isOpen("v1")).toBe(true);
    expect(sessions.send("v1", { kind: "closed" })).toBe(true);
  });

  it("lets go of an offer another device of the account made for it, and an offer already taken, and keeps the channel it had", async () => {
    const other = await another();
    const w = await world(other);
    const { sessions, events } = harness(w);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    const stranger = await offerFor(w, { by: other });
    deliver(sessions, "v1", stranger.signed);
    await settle();
    deliver(sessions, "v1", first.signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    expect(sessions.isOpen("v1")).toBe(true);
    expect(sessions.send("v1", { kind: "closed" })).toBe(true);
  });
});

describe("the extension holds an offer to the newest head it can verify", () => {
  it("reads the newest head when the view is opened, so the offer that follows is held to it without a read of its own", async () => {
    const w = await world();
    const { sessions, events, heads } = harness(w);
    const reads = vi.spyOn(heads, "newest");
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    expect(reads).toHaveBeenCalledTimes(1);
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("reads the head again for an offer that comes long after the open, and refuses a device removed meanwhile", async () => {
    const lost = await another();
    const w = await world(lost);
    const served = { heads: [w.genesis, w.head] };
    const { sessions, events, heads, time } = harness(w, undefined, served);
    const reads = vi.spyOn(heads, "newest");
    const { signed } = await offerFor(w, { by: lost });
    sessions.expect("v1", "run-1");
    await settle();
    served.heads = [w.genesis, w.head, later(w, [w.device.deviceEntry()])];
    time.at += AHEAD_HEAD_MS + 1;
    deliver(sessions, "v1", signed);
    await settle();
    expect(reads).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["failed v1 unknown_key"]);
  });

  it("reads the head again for an offer when the clock has been set back since the open", async () => {
    const w = await world();
    const { sessions, events, heads, time } = harness(w);
    const reads = vi.spyOn(heads, "newest");
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    await settle();
    time.at -= 5000;
    deliver(sessions, "v1", signed);
    await settle();
    expect(reads).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["opened v1"]);
  });

  it("reads the head again for an offer when the pairing pinned another head since the open", async () => {
    const w = await world();
    const { sessions, heads, pin } = harness(w);
    const reads = vi.spyOn(heads, "newest");
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    await settle();
    pin.head = new Uint8Array([...w.head, 0]);
    deliver(sessions, "v1", signed);
    await settle();
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("reads the head again for the offer when the read at the open could not be had", async () => {
    const w = await world();
    const served: { heads: Uint8Array[] } = { heads: [] };
    const { sessions, events, heads } = harness(w, undefined, served);
    const reads = vi.spyOn(heads, "newest");
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    await settle();
    served.heads = [w.genesis, w.head];
    deliver(sessions, "v1", signed);
    await settle();
    expect(reads).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["opened v1"]);
  });

  it("refuses the offer of a device the account has removed since the pairing, and takes the device that stays", async () => {
    const lost = await another();
    const w = await world(lost);
    // The edge serves the chain as it is now: the second device is not in its newest head, though it is in the one the pairing pinned.
    const { sessions, sent, events } = harness(w, undefined, { heads: [w.genesis, w.head, later(w, [w.device.deviceEntry()])] });
    const gone = await offerFor(w, { by: lost });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", gone.signed);
    await settle();
    expect(events).toEqual(["failed v1 unknown_key"]);
    expect(sent).toEqual([]);
    expect(sessions.isOpen("v1")).toBe(false);
    const stays = await offerFor(w, { view: "v2" });
    sessions.expect("v2", "run-1");
    deliver(sessions, "v2", stays.signed);
    await settle();
    expect(events.at(-1)).toBe("opened v2");
  });

  it("refuses a take of a device removed while its view was open, and ends the view", async () => {
    const lost = await another();
    const w = await world(lost);
    const served = { heads: [w.genesis, w.head] };
    const { sessions, events, clock } = harness(w, undefined, served);
    const { signed } = await offerFor(w, { by: lost });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    expect(await sessions.listed("v1")).toBe(true);
    // The account removes the device: the next take is refused and the view ends.
    served.heads = [w.genesis, w.head, later(w, [w.device.deviceEntry()])];
    clock.at += TAKE_HEAD_MS + 1;
    expect(await sessions.listed("v1")).toBe(false);
    expect(events.at(-1)).toBe("failed v1 unknown_key");
    expect(sessions.isOpen("v1")).toBe(false);
  });

  it("refuses a take while the newest head can't be had, without ending the view", async () => {
    const w = await world();
    const served = { heads: [w.genesis, w.head] };
    const { sessions, events, clock } = harness(w, undefined, served);
    const { signed } = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    served.heads = [];
    clock.at += TAKE_HEAD_MS + 1;
    expect(await sessions.listed("v1")).toBe(false);
    expect(events).toEqual(["opened v1"]);
    expect(sessions.isOpen("v1")).toBe(true);
  });

  it("refuses a head chain that stops short of one already verified, and one that forks from the pairing's head", async () => {
    const lost = await another();
    const w = await world(lost);
    const removed = later(w, [w.device.deviceEntry()]);
    const served = { heads: [w.genesis, w.head, removed] };
    const { sessions, events, kept } = harness(w, undefined, served);
    const first = await offerFor(w);
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", first.signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    // The pairing's head stays as it was; the newer one is kept beside it.
    expect(kept.items["pairing.head"]).toBe(encodeBase64url(w.head));
    expect(kept.items["pairing.newest"]).toBe(encodeBase64url(removed));
    // The edge now serves the chain as it was at the pairing, with the removal gone: the extension has seen further and refuses.
    served.heads = [w.genesis, w.head];
    const second = await offerFor(w, { view: "v2", by: lost });
    sessions.expect("v2", "run-1");
    deliver(sessions, "v2", second.signed);
    await settle();
    expect(events.at(-1)).toBe("failed v2 stale_bundle");
    expect(kept.items["pairing.newest"]).toBe(encodeBase64url(removed));
    // A chain that forks at the pairing's head is not this account's history.
    served.heads = [w.genesis, later(w, [w.device.deviceEntry()], 1, [w.genesis])];
    const third = await offerFor(w, { view: "v3" });
    sessions.expect("v3", "run-1");
    deliver(sessions, "v3", third.signed);
    await settle();
    expect(events.at(-1)?.startsWith("failed v3 ")).toBe(true);
    expect(events.at(-1)).not.toBe("failed v3 stale_bundle");
  });

  it("takes a device added after the pairing once a newer head lists it", async () => {
    const w = await world();
    const added = await another();
    const { sessions, sent, events } = harness(w, undefined, { heads: [w.genesis, w.head, later(w, [w.device.deviceEntry(), added.device.deviceEntry()])] });
    const { viewer, signed } = await offerFor(w, { by: added });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    ok(viewer.establish({ reply: replyOf(sent, "v1") as Uint8Array }));
    expect(await sessions.listed("v1")).toBe(true);
  });

  it("opens nothing for heads the edge does not serve or that do not check", async () => {
    const w = await world();
    for (const [name, heads, code] of [
      ["nothing served", [], "heads_unavailable"],
      ["a head out of order", [w.genesis, w.genesis], "chain_broken"],
    ] as const) {
      const { sessions, sent, events } = harness(w, undefined, { heads: [...heads] });
      const { signed } = await offerFor(w);
      sessions.expect("v1", "run-1");
      deliver(sessions, "v1", signed);
      await settle();
      expect(events, name).toEqual([`failed v1 ${code}`]);
      expect(sent, name).toEqual([]);
    }
  });
});

/** The timer of the next check of the open views' devices: the latest one set that is still live. */
const recheckOf = (timers: { run: () => void; ms: number; live: boolean }[]) => timers.filter((timer) => timer.ms === RECHECK_MS && timer.live).at(-1);

describe("the offers the extension keeps across a restart of its worker", () => {
  it("refuses an offer a fresh core instance has not seen when the extension's own record has", async () => {
    // The record the shipped keys read and write: `chrome.storage.session`, which outlives the worker; the core's own list of offers does not.
    const memory: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async (names: string[]) => Object.fromEntries(names.filter((name) => name in memory).map((name) => [name, memory[name]])),
          set: async (more: Record<string, unknown>) => void Object.assign(memory, more),
        },
      },
    });
    try {
      const w = await world();
      const { signed } = await offerFor(w);
      const before = harness(w, undefined, undefined, chromeViewKeys.seen);
      before.sessions.expect("v1", "run-1");
      deliver(before.sessions, "v1", signed);
      await settle();
      expect(before.events).toEqual(["opened v1"]);
      // The worker restarted: a new core instance and new sessions, over the same record. The offer is not taken a second time.
      const after = harness(w, undefined, undefined, chromeViewKeys.seen);
      after.sessions.expect("v1", "run-1");
      deliver(after.sessions, "v1", signed);
      await settle();
      expect(after.events).toEqual(["failed v1 replayed_request"]);
      expect(after.sent).toEqual([]);
      expect(after.sessions.isOpen("v1")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a web entry's keys open no view through the extension", () => {
  it("refuses an offer signed by a web entry's background key, and still takes the full device's", async () => {
    const w = await world();
    const web = await another();
    const passkey = await keyPair();
    const recipient = new Uint8Array(await subtle.exportKey("raw", ((await subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair).publicKey));
    // The newest head lists the web entry beside the phone; the web entry's background key is the web device's own, never the phone's.
    const entry: TapeMap = {
      id: new Uint8Array(16).fill(0xff),
      keys: [
        { role: "background", alg: "es256", pk: web.keys.background.pk },
        { role: "passkey", alg: "webauthn-es256", pk: passkey.pk },
      ],
      web: true,
      until: NOW + 3_600_000,
      recipient: { kem: 32, pk: recipient },
    };
    const { sessions, sent, events } = harness(w, undefined, { heads: [w.genesis, w.head, later(w, [w.device.deviceEntry(), entry])] });
    // The web device's own signature, made with its background key as a full device's offer would be: the key is listed, but only in a web entry.
    const refused = await offerFor(w, { by: web });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", refused.signed);
    await settle();
    expect(events).toEqual(["failed v1 wrong_key_role"]);
    expect(sent).toEqual([]);
    expect(sessions.isOpen("v1")).toBe(false);
    const phone = await offerFor(w, { view: "v2" });
    sessions.expect("v2", "run-1");
    deliver(sessions, "v2", phone.signed);
    await settle();
    expect(events.at(-1)).toBe("opened v2");
  });
});

describe("the extension checks the devices of its open views again while they are open", () => {
  it("ends the view of a device the account removed within one tick, and leaves the views of the devices that stay", async () => {
    const lost = await another();
    const w = await world(lost);
    const served = { heads: [w.genesis, w.head] };
    const { sessions, events, timers } = harness(w, undefined, served);
    for (const [view, by] of [
      ["v1", lost],
      ["v2", undefined],
    ] as const) {
      const { signed } = await offerFor(w, { view, ...(by === undefined ? {} : { by }) });
      sessions.expect(view, "run-1");
      deliver(sessions, view, signed);
      await settle();
    }
    expect(events).toEqual(["opened v1", "opened v2"]);
    // Only one check is ever due, however many views are open.
    expect(timers.filter((timer) => timer.ms === RECHECK_MS)).toHaveLength(1);
    // The person removes the lost phone from another device; nothing asks the extension, and no take is made.
    served.heads = [w.genesis, w.head, later(w, [w.device.deviceEntry()])];
    recheckOf(timers)?.run();
    await settle();
    expect(events.slice(2)).toEqual(["failed v1 unknown_key"]);
    expect(sessions.isOpen("v1")).toBe(false);
    expect(sessions.isOpen("v2")).toBe(true);
    // The view that stays keeps being checked.
    expect(recheckOf(timers)).toBeDefined();
  });

  it("leaves the views as they are when the heads can't be had, and tries again at the next tick", async () => {
    const lost = await another();
    const w = await world(lost);
    const served = { heads: [w.genesis, w.head] };
    const { sessions, events, timers } = harness(w, undefined, served);
    const { signed } = await offerFor(w, { by: lost });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    served.heads = [];
    recheckOf(timers)?.run();
    await settle();
    expect(events).toEqual(["opened v1"]);
    expect(sessions.isOpen("v1")).toBe(true);
    served.heads = [w.genesis, w.head, later(w, [w.device.deviceEntry()])];
    recheckOf(timers)?.run();
    await settle();
    expect(events.at(-1)).toBe("failed v1 unknown_key");
  });

  it("checks nothing, and arms nothing, while no view is sealed", async () => {
    const w = await world();
    const { timers } = harness(w);
    expect(timers).toEqual([]);
  });
});

describe("a take uses a head read in the last minute, an offer and a hand-over read fresh", () => {
  it("reads the chain once for takes within the minute, and again after it", async () => {
    const w = await world();
    const served = { heads: [w.genesis, w.head] };
    let reads = 0;
    const counted: HeadSource = {
      page: async (_, from) => {
        reads += 1;
        return { heads: served.heads.slice(from) };
      },
    };
    const { clock } = harness(w, undefined, served);
    // The harness reads through a source of its own; this one serves the same chain and counts.
    const extension = SyloCrypto.instantiate(wasm, { environment: "production" });
    const kept = stored(w, served);
    const heads = new PinnedHeads({ store: kept.store, crypto: extension, source: counted, now: () => clock.at });
    const counting = new ViewSessions({
      crypto: extension,
      keys: {
        head: async () => w.head,
        session: async () => ({ pk: w.session.pk, sign: (message) => sign(w.session.pair, message) }),
        seen: async () => false,
      },
      heads,
      send: () => true,
      opened: () => undefined,
      input: () => undefined,
      failed: () => undefined,
      now: () => NOW + 1000,
      log: () => undefined,
    });
    const { signed } = await offerFor(w);
    counting.expect("v1", "run-1");
    deliver(counting, "v1", signed);
    await settle();
    expect(reads).toBe(1);
    expect(await counting.listed("v1")).toBe(true);
    clock.at += TAKE_HEAD_MS;
    expect(await counting.listed("v1")).toBe(true);
    expect(reads).toBe(1);
    // A hand-over of control reads fresh, whatever is at hand.
    expect(await counting.listed("v1", true)).toBe(true);
    expect(reads).toBe(2);
    // Older than the minute: the chain is read again.
    clock.at += TAKE_HEAD_MS + 1;
    expect(await counting.listed("v1")).toBe(true);
    expect(reads).toBe(3);
    // An offer reads fresh too.
    const next = await offerFor(w, { view: "v2" });
    counting.expect("v2", "run-1");
    deliver(counting, "v2", next.signed);
    await settle();
    expect(reads).toBe(4);
  });

  it("does not use a head read for an earlier pairing", async () => {
    const w = await world();
    const served = { heads: [w.genesis, w.head] };
    const { heads, kept } = harness(w, undefined, served);
    expect((await heads.recent(TAKE_HEAD_MS)).ok).toBe(true);
    kept.items["pairing.account"] = encodeBase64url(new Uint8Array(32).fill(9));
    expect((await heads.recent(TAKE_HEAD_MS)).ok).toBe(false);
  });
});

describe("the newest head is read ahead of any view", () => {
  it("latches a removal at admission, so a chain frozen before it is refused and the removed device's offer with it", async () => {
    const lost = await another();
    const w = await world(lost);
    const served = { heads: [w.genesis, w.head, later(w, [w.device.deviceEntry()])] };
    const { sessions, events, heads, kept } = harness(w, undefined, served);
    const watch = new HeadWatch(heads, { every: () => undefined, clear: () => undefined });
    // An honest edge serves the removal while the link is admitted, with no view open.
    watch.admitted();
    await settle();
    expect(kept.items["pairing.newest"]).toBeDefined();
    // The edge now freezes the chain as it stood before the removal, and the lost phone offers a view.
    served.heads = [w.genesis, w.head];
    const { signed } = await offerFor(w, { by: lost });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["failed v1 stale_bundle"]);
    expect(sessions.isOpen("v1")).toBe(false);
  });

  it("accepts the removed device's offer on a chain frozen before any read (the gap the read closes)", async () => {
    const lost = await another();
    const w = await world(lost);
    const { sessions, events } = harness(w, undefined, { heads: [w.genesis, w.head] });
    const { signed } = await offerFor(w, { by: lost });
    sessions.expect("v1", "run-1");
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
  });

  it("reads on a timer while the link is up, and not after it", async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const heads = {
        newest: async () => {
          reads += 1;
          return { ok: false as const, code: "heads_unavailable" };
        },
      };
      const watch = new HeadWatch(heads);
      watch.admitted();
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(reads).toBe(3);
      // Admitted again after a reconnect: one timer, not two.
      watch.admitted();
      expect(reads).toBe(4);
      await vi.advanceTimersByTimeAsync(WATCH_MS);
      expect(reads).toBe(5);
      watch.stop();
      await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
      expect(reads).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the heads read", () => {
  const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers });
  const account = new Uint8Array(32).fill(1);
  const head = encodeBase64url(new Uint8Array([1, 2, 3]));

  it("reads a page within the size cap", async () => {
    const source = edgeHeadSource("https://edge.example.com", async () => json({ heads: [head] }));
    expect(await source.page(account, 0)).toEqual({ heads: [new Uint8Array([1, 2, 3])] });
  });

  it("refuses an answer that says it is bigger than the cap, and one that is bigger without saying so", async () => {
    const big = { heads: [head], pad: "x".repeat(MAX_PAGE_BYTES) };
    const declared = edgeHeadSource("https://edge.example.com", async () => json({ heads: [head] }, { "content-length": String(MAX_PAGE_BYTES + 1) }));
    expect(await declared.page(account, 0)).toBeUndefined();
    const silent = edgeHeadSource("https://edge.example.com", async () => json(big));
    expect(await silent.page(account, 0)).toBeUndefined();
    // Streamed with no end, it is cut off at the cap and not buffered whole.
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536).fill(32));
      },
    });
    const flood = edgeHeadSource("https://edge.example.com", async () => new Response(endless, { status: 200 }));
    expect(await flood.page(account, 0)).toBeUndefined();
    expect(sent).toBeLessThan(MAX_PAGE_BYTES * 2);
  });
});

describe("what the extension keeps of the newest head", () => {
  it("refuses, as for an unreadable pairing head, a kept newest head that doesn't read", async () => {
    const w = await world();
    for (const kept of ["not base64url!!", encodeBase64url(new Uint8Array([9, 9, 9])), 42]) {
      const { heads, kept: store } = harness(w);
      store.items["pairing.newest"] = kept;
      expect(await heads.newest(), String(kept)).toEqual({ ok: false, code: "bad_pin" });
    }
    // Absent is not unreadable.
    const { heads } = harness(w);
    expect((await heads.newest()).ok).toBe(true);
  });

  it("writes nothing, and trusts nothing, when the pairing was made anew while the heads were being read", async () => {
    const lost = await another();
    const w = await world(lost);
    const removed = later(w, [w.device.deviceEntry()]);
    const served = { heads: [w.genesis, w.head, removed] };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const extension = SyloCrypto.instantiate(wasm, { environment: "production" });
    const kept = stored(w, served);
    const slow: HeadSource = {
      page: async (account, from) => {
        await gate;
        return kept.source.page(account, from);
      },
    };
    const heads = new PinnedHeads({ store: kept.store, crypto: extension, source: slow });
    const reading = heads.newest();
    await settle();
    // The person pairs again meanwhile: a new pairing head, and the old newest cleared.
    kept.items["pairing.head"] = encodeBase64url(w.genesis);
    release();
    expect(await reading).toEqual({ ok: false, code: "pairing_changed" });
    expect(kept.items["pairing.newest"]).toBeUndefined();
  });
});

const SPAN = 43_200_000;

/** A web login's key and the grant a phone of the account signed for it: `view` says whether the person let it watch. */
async function webGrant(w: World, ext?: Record<string, unknown>, over: { by?: Other } = {}) {
  const web = await keyPair();
  const signer = over.by ?? w;
  const prepared = ok(
    (signer.device as PlatformDevice).prepare(
      "intent",
      {
        kind: "web",
        account: w.account,
        bundle: w.account,
        scopes: [{ scope: "core", epoch: 1 }],
        nbf: NOW,
        exp: NOW + SPAN,
        reads: 1_000_000,
        releases: 100_000,
        browser: web.pk,
        ...(ext === undefined ? {} : { ext }),
      },
      "background",
    ),
  );
  const grant = ok(
    signer.device.finish({
      type: "intent",
      role: "background",
      body: prepared.body,
      signature: der(await sign(signer.keys.background.pair, prepared.message)),
    }),
  ).signed;
  return { web, grant };
}

/** The offer the web login's session key signs for the extension's key. */
async function webOffer(w: World, made: Awaited<ReturnType<typeof webGrant>>, over: { view?: string } = {}) {
  const begun = ok(w.phone.beginView({ browser: w.session.pk }));
  const prepared = ok(
    begun.sealedView.offerPrepare({
      grant: made.grant,
      session: made.web.pk,
      account: w.account,
      view: over.view ?? "v1",
      run: "run-1",
      at: NOW,
      exp: NOW + 60_000,
    }),
  );
  const offer = ok(begun.sealedView.offerFinish(await sign(made.web.pair, prepared.message))).offer;
  return { viewer: begun.sealedView, signed: offer };
}

describe("the extension takes the offer of a web login that may watch", () => {
  it("opens the view, ends it at the grant's end and tells the popup who is watching, then that nobody is", async () => {
    const w = await world();
    const { sessions, sent, events, timers, watching } = harness(w);
    const made = await webGrant(w, { view: true });
    const { viewer, signed } = await webOffer(w, made);
    sessions.expect("v1", "run-1", made.grant);
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    ok(viewer.establish({ reply: replyOf(sent, "v1") as Uint8Array }));
    // The popup is told when the view ends (two hours after it opened), not when the grant does.
    expect(watching).toEqual([NOW + 1000 + VIEW_LIFE_MS]);
    // The view's own end is the grant's end (here sooner than the two hours the view is allowed), and it is checked as ever.
    expect(timers.map((timer) => timer.ms)).toEqual([Math.min(VIEW_LIFE_MS, SPAN - 1000), RECHECK_MS]);
    timers[0]?.run();
    expect(events.at(-1)).toBe("failed v1 expired");
    expect(sessions.isOpen("v1")).toBe(false);
    expect(watching.at(-1)).toBeUndefined();
  });

  it("ends the view when the grant has ended by the next check, even before the view's own timer", async () => {
    const w = await world();
    const { sessions, events, timers, time, watching } = harness(w);
    const made = await webGrant(w, { view: true });
    const { signed } = await webOffer(w, made);
    sessions.expect("v1", "run-1", made.grant);
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    time.at = NOW + SPAN;
    recheckOf(timers)?.run();
    await settle();
    expect(events.at(-1)).toBe("failed v1 expired");
    expect(sessions.isOpen("v1")).toBe(false);
    expect(watching.at(-1)).toBeUndefined();
  });

  it("ends the view when the device that signed the grant has been removed from the account", async () => {
    const lost = await another();
    const w = await world(lost);
    const served = { heads: [w.genesis, w.head] };
    const { sessions, events, timers } = harness(w, undefined, served);
    const made = await webGrant(w, { view: true }, { by: lost });
    const { signed } = await webOffer(w, made);
    sessions.expect("v1", "run-1", made.grant);
    deliver(sessions, "v1", signed);
    await settle();
    expect(events).toEqual(["opened v1"]);
    served.heads = [w.genesis, w.head, later(w, [w.device.deviceEntry()])];
    recheckOf(timers)?.run();
    await settle();
    expect(events.at(-1)).toBe("failed v1 unknown_key");
    expect(sessions.isOpen("v1")).toBe(false);
  });

  it("refuses a grant that does not let the login watch, an offer with no grant beside it, and a grant of a device the account has removed", async () => {
    const lost = await another();
    const w = await world(lost);
    const plain = await webGrant(w);
    // A grant without `view`: the session key can sign nothing to watch with (the core refuses to build the offer), and an offer built under a grant
    // that said `view` is no offer under another.
    const begun = ok(w.phone.beginView({ browser: w.session.pk }));
    expect(
      begun.sealedView.offerPrepare({ grant: plain.grant, session: plain.web.pk, account: w.account, view: "v1", run: "run-1", at: NOW, exp: NOW + 60_000 }),
    ).toEqual({
      ok: false,
      code: "wrong_audience",
    });
    const allowed = await webGrant(w, { view: true });
    const { signed } = await webOffer(w, allowed);
    // The extension is given no grant: the session key of a web login is nobody's key it knows.
    const bare = harness(w);
    bare.sessions.expect("v1", "run-1");
    deliver(bare.sessions, "v1", signed);
    await settle();
    expect(bare.events).toEqual(["failed v1 unknown_key"]);
    expect(bare.sent).toEqual([]);
    // A grant that was signed by a device the newest head no longer lists opens nothing.
    const removed = harness(w, undefined, { heads: [w.genesis, w.head, later(w, [w.device.deviceEntry()])] });
    const stray = await webGrant(w, { view: true }, { by: lost });
    const strayOffer = await webOffer(w, stray);
    removed.sessions.expect("v1", "run-1", stray.grant);
    deliver(removed.sessions, "v1", strayOffer.signed);
    await settle();
    expect(removed.events).toEqual(["failed v1 unknown_key"]);
    expect(removed.sent).toEqual([]);
    expect(removed.watching.filter((until) => until !== undefined)).toEqual([]);
  });
});
