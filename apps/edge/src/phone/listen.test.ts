// Listening in on the person's Sylo's side, against the fake SFU and a call's object that opens its feed there: the offer with a relay of the
// listener's own, the answer, the close; each refusal in the order rule 708 gives; one listen-in a connection; and every way one ends, each
// letting go of its pull, its credential and, with the last listener, the call's feed.

import { LISTEN_RENEW_MS, type ListenFeed } from "@sylo/call/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RelayCredential } from "../box/relay.ts";
import { Allowance } from "../notes.ts";
import { FAKE_SFU_APP, FAKE_SFU_SECRET, FakeSfu } from "./fake-sfu.ts";
import { CallListens, type CallListensHost, type ListenFrame } from "./listen.ts";
import type { ListenableCall } from "./live-calls.ts";
import { RealtimeSfu } from "./sfu.ts";

const CALL = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER_CALL = "BBBBBBBBBBBBBBBBBBBBBB";
const RELAY_URL = "turns:relay.example.com:443";
const RELAY_PASS = "relay-pass";

afterEach(() => {
  vi.useRealTimers();
});

/** A call's object as listen-in reaches it: opens one feed at the SFU while listened to, closes it when told. */
class FakeObject {
  readonly calls: boolean[] = [];
  flowing: boolean = true;
  feed: ListenFeed | undefined;
  readonly #sfu: RealtimeSfu;
  #adapter: string | undefined;

  constructor(sfu: RealtimeSfu) {
    this.#sfu = sfu;
  }

  async listen(on: boolean): Promise<ListenFeed | undefined> {
    this.calls.push(on);
    if (!on) {
      if (this.#adapter !== undefined) {
        await this.#sfu.closeFeed(this.#adapter);
      }
      this.feed = undefined;
      return undefined;
    }
    if (!this.flowing) {
      return undefined;
    }
    if (this.feed === undefined) {
      const opened = await this.#sfu.openFeed("wss://edge.example.com/phone/listen/x", `call-${this.calls.length}`);
      this.#adapter = opened.adapter;
      this.feed = { session: opened.session, track: opened.track };
    }
    return this.feed;
  }
}

interface World {
  readonly listens: CallListens;
  readonly sfu: FakeSfu;
  readonly objects: Map<string, FakeObject>;
  readonly sent: { readonly socket: WebSocket; readonly frame: ListenFrame }[];
  readonly revoked: string[];
  readonly calls: Map<string, ListenableCall>;
  readonly host: { locked: boolean; rekeyed: number; relays: boolean };
}

function world(options: { readonly ops?: number; readonly sfu?: boolean } = {}): World {
  const fake = new FakeSfu();
  const sfu = RealtimeSfu.of({ REALTIME_APP_ID: FAKE_SFU_APP, REALTIME_APP_SECRET: FAKE_SFU_SECRET }, fake.fetch);
  if (sfu === undefined) {
    throw new Error("no SFU");
  }
  const objects = new Map([CALL, OTHER_CALL].map((call) => [call, new FakeObject(sfu)]));
  const sent: World["sent"] = [];
  const revoked: string[] = [];
  const calls = new Map<string, ListenableCall>([
    [CALL, { up: true, records: true }],
    [OTHER_CALL, { up: true, records: true }],
  ]);
  const flags: World["host"] = { locked: false, rekeyed: 0, relays: true };
  let relays = 0;
  let ids = 0;
  const host: CallListensHost = {
    calls: () => ({ call: (id) => calls.get(id) }),
    phoneCall: (call) => objects.get(call) ?? new FakeObject(sfu),
    sfu: () => (options.sfu === false ? undefined : sfu),
    relay: () => {
      relays += 1;
      const credential: RelayCredential = { urls: [RELAY_URL], username: `listener-${relays}`, credential: RELAY_PASS };
      return Promise.resolve(flags.relays ? credential : undefined);
    },
    revoke: (username) => {
      revoked.push(username);
      return Promise.resolve();
    },
    locked: () => flags.locked,
    rekey: () => {
      flags.rekeyed += 1;
    },
    ops: new Allowance(options.ops ?? 60),
    send: (socket, frame) => sent.push({ socket, frame }),
    newId: () => `listen-${++ids}`,
    now: () => 1_000_000,
    log: () => undefined,
  };
  return { listens: new CallListens(host), sfu: fake, objects, sent, revoked, calls, host: flags };
}

const connection = (): WebSocket => ({}) as WebSocket;

function framesTo(target: WebSocket, w: World): ListenFrame[] {
  return w.sent.filter((sent) => sent.socket === target).map((sent) => sent.frame);
}

describe("listening in", () => {
  it("offers the SFU's description with a relay of the listener's own, takes the answer, and closes", async () => {
    const w = world();
    const device = connection();
    await w.listens.receive(device, { type: "call_listen", opId: "op-1", callId: CALL });
    const [offer] = framesTo(device, w);
    expect(offer).toEqual({
      type: "call_listen_offer",
      opId: "op-1",
      callId: CALL,
      listen: "listen-1",
      sdp: expect.stringContaining("m=audio"),
      ice: [{ urls: [RELAY_URL], username: "listener-1", credential: RELAY_PASS }],
      iceExpires: 1_000_000 + 2 * 60 * 60_000,
    });
    const [session] = w.sfu.sessions.values();
    expect([...(session?.pulls.values() ?? [])]).toEqual([{ session: w.sfu.open()[0]?.session, track: w.sfu.open()[0]?.track, closed: false }]);

    await w.listens.receive(device, { type: "call_listen_answer", opId: "op-2", listen: "listen-1", sdp: "v=0\r\n" });
    expect(framesTo(device, w).at(-1)).toEqual({ type: "call_result", opId: "op-2", outcome: "done" });
    expect(session?.answer).toBe("v=0\r\n");

    await w.listens.receive(device, { type: "call_listen_close", listen: "listen-1" });
    expect(framesTo(device, w).at(-1)).toEqual({ type: "call_listen_end", listen: "listen-1", reason: "closed" });
    expect([...(session?.pulls.values() ?? [])][0]?.closed).toBe(true);
    expect(w.revoked).toEqual(["listener-1"]);
    expect(w.objects.get(CALL)?.calls).toEqual([true, false]);
    expect(w.sfu.open()).toEqual([]);
    expect(w.listens.count).toBe(0);
    // A close naming no listen-in of this connection's is dropped.
    await w.listens.receive(device, { type: "call_listen_close", listen: "listen-1" });
    expect(framesTo(device, w)).toHaveLength(3);
  });

  it("refuses in rule 708's order: unavailable, no keys, busy, not found, ended, no audio", async () => {
    const refusal = async (w: World, callId = CALL) => {
      const device = connection();
      await w.listens.receive(device, { type: "call_listen", opId: "op", callId });
      return framesTo(device, w);
    };
    expect(await refusal(world({ sfu: false }))).toEqual([{ type: "call_result", opId: "op", outcome: "refused", code: "unavailable" }]);
    const locked = world();
    locked.host.locked = true;
    expect(await refusal(locked)).toEqual([expect.objectContaining({ code: "no_keys" })]);
    expect(locked.host.rekeyed).toBe(1);
    const busy = world({ ops: 1 });
    await refusal(busy);
    expect(await refusal(busy)).toEqual([expect.objectContaining({ code: "busy" })]);
    expect(await refusal(world(), "CCCCCCCCCCCCCCCCCCCCCC")).toEqual([expect.objectContaining({ code: "not_found" })]);
    const ended = world();
    ended.calls.set(CALL, { up: false, records: true });
    expect(await refusal(ended)).toEqual([expect.objectContaining({ code: "ended" })]);
    const unrecorded = world();
    unrecorded.calls.set(CALL, { up: true, records: false });
    expect(await refusal(unrecorded)).toEqual([expect.objectContaining({ code: "no_audio" })]);
    const quiet = world();
    const object = quiet.objects.get(CALL);
    if (object !== undefined) {
      object.flowing = false;
    }
    expect(await refusal(quiet)).toEqual([expect.objectContaining({ code: "no_audio" })]);
    const noRelay = world();
    noRelay.host.relays = false;
    expect(await refusal(noRelay)).toEqual([expect.objectContaining({ code: "unavailable" })]);
    expect([...noRelay.sfu.sessions.values()][0]?.pulls.get("0")?.closed).toBe(true);
    expect(noRelay.sfu.open()).toEqual([]);
  });

  it("refuses when the SFU does, and lets go of what it opened", async () => {
    const w = world();
    const device = connection();
    w.sfu.refuseNext = { status: 500, code: "internal_error" };
    await w.listens.receive(device, { type: "call_listen", opId: "op", callId: CALL });
    expect(framesTo(device, w)).toEqual([{ type: "call_result", opId: "op", outcome: "refused", code: "refused" }]);
    expect(w.listens.count).toBe(0);
  });

  it("holds one listen-in a connection: a second ends the first; and a connection that closes takes its own, unannounced", async () => {
    const w = world();
    const device = connection();
    const other = connection();
    await w.listens.receive(device, { type: "call_listen", opId: "op-1", callId: CALL });
    await w.listens.receive(other, { type: "call_listen", opId: "op-1", callId: CALL });
    await w.listens.receive(device, { type: "call_listen", opId: "op-2", callId: CALL });
    expect(framesTo(device, w).map((frame) => frame.type)).toEqual(["call_listen_offer", "call_listen_end", "call_listen_offer"]);
    expect(framesTo(device, w)[1]).toEqual({ type: "call_listen_end", listen: "listen-1", reason: "closed" });
    expect(w.listens.count).toBe(2);
    expect(w.sfu.open()).toHaveLength(1);
    expect(w.objects.get(CALL)?.calls).toEqual([true, true, true]);

    await w.listens.closed(device);
    expect(framesTo(device, w)).toHaveLength(3);
    expect(w.sfu.open()).toHaveLength(1);
    await w.listens.closed(other);
    expect(w.sfu.open()).toEqual([]);
    expect(w.revoked).toEqual(["listener-1", "listener-3", "listener-2"]);
  });

  it("ends every listen-in on a call when it ends, and those on a feed that went when it is opened again", async () => {
    const w = world();
    const [a, b, c] = [connection(), connection(), connection()];
    await w.listens.receive(a, { type: "call_listen", opId: "op", callId: CALL });
    await w.listens.receive(b, { type: "call_listen", opId: "op", callId: OTHER_CALL });
    await w.listens.receive(c, { type: "call_listen", opId: "op", callId: OTHER_CALL });
    await w.listens.callEnded(CALL);
    expect(framesTo(a, w).at(-1)).toEqual({ type: "call_listen_end", listen: "listen-1", reason: "ended" });
    expect(w.listens.count).toBe(2);

    const feed = w.objects.get(OTHER_CALL)?.feed;
    await w.listens.feedChanged(OTHER_CALL, feed ?? {});
    expect(w.listens.count).toBe(2);
    await w.listens.feedChanged(OTHER_CALL, { session: "another-feed" });
    expect(framesTo(b, w).at(-1)).toEqual({ type: "call_listen_end", listen: "listen-2", reason: "unavailable" });
    expect(framesTo(c, w).at(-1)).toEqual({ type: "call_listen_end", listen: "listen-3", reason: "unavailable" });
    expect(w.listens.count).toBe(0);
  });

  it("refuses an answer for a listen-in it doesn't hold, and ends one whose answer the SFU refuses", async () => {
    const w = world();
    const device = connection();
    await w.listens.receive(device, { type: "call_listen_answer", opId: "op-0", listen: "listen-9", sdp: "v=0\r\n" });
    expect(framesTo(device, w)).toEqual([{ type: "call_result", opId: "op-0", outcome: "refused", code: "ended" }]);
    await w.listens.receive(device, { type: "call_listen", opId: "op-1", callId: CALL });
    w.sfu.refuseNext = { status: 400, code: "invalid_sdp" };
    await w.listens.receive(device, { type: "call_listen_answer", opId: "op-2", listen: "listen-1", sdp: "v=0\r\n" });
    expect(framesTo(device, w).slice(-2)).toEqual([
      { type: "call_result", opId: "op-2", outcome: "refused", code: "refused" },
      { type: "call_listen_end", listen: "listen-1", reason: "unavailable" },
    ]);
  });

  it("renews the feed's lease while anyone listens, and ends the listen-ins when the feed is gone", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const w = world();
    const device = connection();
    await w.listens.receive(device, { type: "call_listen", opId: "op", callId: CALL });
    const object = w.objects.get(CALL);
    await vi.advanceTimersByTimeAsync(LISTEN_RENEW_MS);
    expect(object?.calls).toEqual([true, true]);
    expect(w.listens.count).toBe(1);
    if (object !== undefined) {
      object.flowing = false;
      object.feed = undefined;
    }
    await vi.advanceTimersByTimeAsync(LISTEN_RENEW_MS);
    expect(framesTo(device, w).at(-1)).toEqual({ type: "call_listen_end", listen: "listen-1", reason: "unavailable" });
    expect(w.listens.count).toBe(0);
    await vi.advanceTimersByTimeAsync(LISTEN_RENEW_MS * 2);
    expect(object?.calls).toEqual([true, true, true, false]);
  });
});
