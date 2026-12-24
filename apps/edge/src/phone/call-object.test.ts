// A call's own object in workerd, against the fake line and the fake SFU, reached through the edge's routes as the line and the SFU reach it:
// a stream sealed into parts that the person's device opens byte for byte; a restart that makes a second part, with the gap recorded; the
// line's webhook for a stream already replaced changing nothing; listen-in's feed started, kept to its lease and stopped with its listeners,
// and opened again when the SFU's connection drops; a call that keeps no audio, ending, purging and the parts nobody took.

import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  checkHandedPart,
  checkOpenedPart,
  checkParts,
  PART_KEM,
  type PartRecord,
  type PhoneCallEvent,
  type PhoneCallSetup,
  partBytes,
  slotOfSylo,
} from "@sylo/call/contract";
import { PART_SEGMENTS, SEGMENT_BYTES, SEGMENT_MS } from "@sylo/call/recording";
import { decodeSfuPacket, FRAME_BYTES } from "@sylo/call/sfu-packet";
import { type BundleChain, type DevDevice, type Result, SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import { type PhoneCall, STREAM_WAIT_MS, UNCLAIMED_MS } from "./call-object.ts";
import { phoneCallStub } from "./call-stub.ts";
import { streamSecret } from "./client-state.ts";
import { FAKE_SFU_APP, FAKE_SFU_SECRET, FakeSfu } from "./fake-sfu.ts";
import { FAKE_ORIGIN, FakeTelnyx, fakeTokenKey } from "./fake-telnyx.ts";

const DAY = 24 * 60 * 60_000;
/** How long a test waits for the object to act on what reached it, on a machine running much else. */
const WAIT = { timeout: 10_000, interval: 20 };
/** 20 ms of one track at 8 kHz. */
const FRAME = 160;
const CONTROL = "v3:fake-call-1";
const silence = 0xff;

/** The tests' stand-in for the person's Sylo (vitest.main.ts), bound as `PHONE_EVENTS`. */
type Sink = DurableObjectNamespace;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

let device: DevDevice;
let chain: BundleChain;
let conversationKey: string;

beforeAll(() => {
  const crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
  device = crypto.createDevDevice();
  const at = Date.now() - DAY;
  const genesis = ok(device.genesis({ at, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: at })) })).head;
  chain = ok(crypto.openChain({ heads: [genesis], pinned: null })).chain;
  conversationKey = encodeBase64url(ok(chain.currentEpoch("conversation", Date.now())).pk);
});

let fake: FakeTelnyx;
let sfu: FakeSfu;
let edgeEnv: EdgeEnv;

beforeEach(async () => {
  // A day ahead of the runtime's clock, so no alarm this object sets comes due by itself while a test runs it by hand.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + DAY });
  fake = await FakeTelnyx.create();
  fake.calls.set(CONTROL, { clientState: "", alive: true });
  sfu = new FakeSfu();
  const sink = (env as unknown as { readonly PHONE_EVENTS: Sink }).PHONE_EVENTS;
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = {
    ...fake.env(),
    REALTIME_APP_ID: FAKE_SFU_APP,
    REALTIME_APP_SECRET: FAKE_SFU_SECRET,
    SYLO: sink,
    SYLO_ENV: "local",
  };
  edgeEnv = { ...(env as unknown as EdgeEnv), ...fake.env() };
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://api.telnyx.com/")) {
      return fake.fetch(url, init ?? {});
    }
    if (url.startsWith("https://rtc.live.cloudflare.com/")) {
      return sfu.fetch(url, init ?? {});
    }
    return real(input, init);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(fake.violations).toEqual([]);
});

/** A track's audio for frame `n`: different per track and frame, so a byte out of place shows. */
function frameAudio(track: "inbound" | "outbound", n: number): Uint8Array {
  return new Uint8Array(FRAME).map((_, index) => (track === "inbound" ? n * 9 + index : 250 - ((n * 3 + index) % 240)) & 0xff);
}

function media(track: "inbound" | "outbound", n: number, stream: string): string {
  const payload = btoa(String.fromCharCode(...frameAudio(track, n)));
  return JSON.stringify({ event: "media", stream_id: stream, media: { track, chunk: String(n), timestamp: String(n * 20), payload } });
}

/** A new call: its id, and a sink of its own standing in for the person's Sylo. */
function newCall(): { readonly call: string; readonly slot: string; readonly sylo: string } {
  const call = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
  const sylo = `sylo-${call}`;
  return { call, slot: slotOfSylo(sylo), sylo };
}

function stub(call: string) {
  return phoneCallStub((env as unknown as { readonly PHONE_CALL: DurableObjectNamespace<PhoneCall> }).PHONE_CALL, call);
}

function told(sylo: string): Promise<readonly PhoneCallEvent[]> {
  const sink = (env as unknown as { readonly PHONE_EVENTS: Sink }).PHONE_EVENTS;
  const kept = sink.get(sink.idFromName(sylo)) as unknown as { told(): Promise<readonly PhoneCallEvent[]> };
  return kept.told();
}

async function setup(ids: ReturnType<typeof newCall>, extra: Partial<PhoneCallSetup> = {}): Promise<void> {
  await stub(ids.call).setup({
    call: ids.call,
    slot: ids.slot,
    record: true,
    kem: PART_KEM,
    conversationKey,
    callControlId: CONTROL,
    answeredAt: Date.now(),
    ...extra,
  });
}

/** Connects to the edge's route as the line or the SFU would, and keeps what comes back. */
async function connect(path: string): Promise<{ readonly socket: WebSocket; readonly received: Promise<Uint8Array>[] }> {
  const response = await worker.fetch(new Request(`${FAKE_ORIGIN}${path}`, { headers: { upgrade: "websocket" } }), edgeEnv);
  const socket = response.webSocket;
  if (response.status !== 101 || socket === null) {
    throw new Error(`the route answered ${response.status}`);
  }
  socket.accept();
  // A binary message reaches the tests as a Blob.
  const received: Promise<Uint8Array>[] = [];
  socket.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (data instanceof Blob) {
      received.push(data.arrayBuffer().then((buffer) => new Uint8Array(buffer)));
    } else if (data instanceof ArrayBuffer) {
      received.push(Promise.resolve(new Uint8Array(data)));
    }
  });
  return { socket, received };
}

async function line(call: string): Promise<WebSocket> {
  return (await connect(`/phone/media/${call}/${await streamSecret(fakeTokenKey(), call)}`)).socket;
}

/** Plays frames `from` to `to` of both tracks on the line's socket, and the stereo they make, the business on the left. */
function play(socket: WebSocket, from: number, to: number, stream: string): number[] {
  const stereo: number[] = [];
  for (let n = from; n < to; n++) {
    socket.send(media("inbound", n, stream));
    socket.send(media("outbound", n, stream));
    const left = frameAudio("inbound", n);
    const right = frameAudio("outbound", n);
    for (let index = 0; index < FRAME; index++) {
      stereo.push(left[index] ?? silence, right[index] ?? silence);
    }
  }
  return stereo;
}

async function settled(call: string, check: (parts: readonly PartRecord[]) => boolean): Promise<readonly PartRecord[]> {
  let parts: readonly PartRecord[] = [];
  await vi.waitFor(async () => {
    parts = await stub(call).parts();
    expect(check(parts)).toBe(true);
  }, WAIT);
  return parts;
}

/** A part's bytes as the object hands them over, opened on the person's device. */
async function open(call: string, part: PartRecord): Promise<{ readonly part: Uint8Array; readonly audio: Uint8Array; readonly segments: number }> {
  const segments = await stub(call).segments(part.id, 0, 100);
  const bytes = partBytes(
    decodeBase64url(part.header) ?? new Uint8Array(0),
    segments.map((segment) => decodeBase64url(segment.sealed) ?? new Uint8Array(0)),
  );
  return ok(device.openRecordingPart({ chain, scope: "conversation", call, part: bytes }));
}

function streamStarts(): { readonly url: unknown; readonly commandId: unknown; readonly track: unknown }[] {
  return fake.sent
    .filter((request) => request.path.endsWith("/actions/streaming_start"))
    .map((request) => {
      const body = request.body as Record<string, unknown>;
      return { url: body.stream_url, commandId: body.command_id, track: body.stream_track };
    });
}

// Each test plays seconds of audio over WebSockets: generous limits, for a machine running much else.
describe("the call's recording", { timeout: 30_000 }, () => {
  it("asks the line for both tracks and seals the stream into a part the person's device opens byte for byte", async () => {
    const ids = newCall();
    await setup(ids);
    expect(streamStarts()).toEqual([
      {
        url: `wss://edge.example.com/phone/media/${ids.call}/${await streamSecret(fakeTokenKey(), ids.call)}`,
        commandId: `${ids.call}-stream-1`,
        track: "both_tracks",
      },
    ]);
    const socket = await line(ids.call);
    socket.send(JSON.stringify({ event: "start", stream_id: "s-1", start: { media_format: { encoding: "PCMU", sample_rate: 8000, channels: 1 } } }));
    const stereo = play(socket, 0, 325, "s-1");
    socket.send(JSON.stringify({ event: "stop", stream_id: "s-1" }));
    const [part] = await settled(ids.call, (parts) => parts.length === 1 && parts[0]?.open === false);
    if (part === undefined) {
      throw new Error("no part");
    }
    expect(part).toMatchObject({ sequence: 0, lengthMs: 6500, segments: 2, open: false });
    expect(checkParts([part])).toBeUndefined();
    expect(checkHandedPart(part, await stub(ids.call).segments(part.id, 0, 24))).toBeUndefined();
    const opened = await open(ids.call, part);
    expect(opened.audio).toEqual(Uint8Array.from(stereo));
    expect(checkOpenedPart(part, opened)).toBeUndefined();
    await vi.waitFor(async () => expect((await told(ids.sylo)).map((event) => event.type)).toEqual(["part_started", "part_ended"]), WAIT);
    expect((await told(ids.sylo))[1]).toEqual({ type: "part_ended", call: ids.call, part: part.id, sequence: 0, lengthMs: 6500, segments: 2 });
    socket.close();
  });

  it("starts the stream again after a restart into a second part, with the gap between them recorded", async () => {
    const ids = newCall();
    await setup(ids);
    const first = await line(ids.call);
    const before = play(first, 0, 300, "s-1");
    await settled(ids.call, (kept) => kept[0]?.segments === 1);

    // A deploy: the object's memory and the stream go, and the alarm finds no stream once it has waited for one.
    await evictDurableObject(stub(ids.call), { webSockets: "close" });
    vi.setSystemTime(Date.now() + STREAM_WAIT_MS + 3000);
    expect(await runDurableObjectAlarm(stub(ids.call))).toBe(true);
    expect(streamStarts().map((start) => start.commandId)).toEqual([`${ids.call}-stream-1`, `${ids.call}-stream-2`]);

    const second = await line(ids.call);
    const after = play(second, 0, 150, "s-2");
    second.send(JSON.stringify({ event: "stop", stream_id: "s-2" }));
    const parts = await settled(ids.call, (kept) => kept.length === 2 && kept.every((part) => !part.open));
    const [p0, p1] = parts;
    if (p0 === undefined || p1 === undefined) {
      throw new Error("two parts");
    }
    // The first keeps what was sealed before the restart: its first 5 seconds; the second second it held went with the object's memory.
    expect(p0).toMatchObject({ sequence: 0, lengthMs: 5000, segments: 1 });
    expect(p1).toMatchObject({ sequence: 1, lengthMs: 3000, segments: 1 });
    const gap = p1.offsetMs - (p0.offsetMs + p0.lengthMs);
    expect(gap).toBeGreaterThanOrEqual(3000);
    expect(checkParts(parts)).toBeUndefined();
    expect((await open(ids.call, p0)).audio).toEqual(Uint8Array.from(before.slice(0, 80_000)));
    expect((await open(ids.call, p1)).audio).toEqual(Uint8Array.from(after));
    await vi.waitFor(async () => expect((await told(ids.sylo)).length).toBe(4), WAIT);
    expect(await told(ids.sylo)).toEqual([
      expect.objectContaining({ type: "part_started", sequence: 0 }),
      expect.objectContaining({ type: "part_ended", sequence: 0, lengthMs: 5000 }),
      { type: "part_started", call: ids.call, part: p1.id, sequence: 1, offsetMs: p1.offsetMs, gapMs: gap },
      expect.objectContaining({ type: "part_ended", sequence: 1, lengthMs: 3000 }),
    ]);
  });

  it("cuts a long call into full parts that follow each other with no audio lost and no gap", async () => {
    const ids = newCall();
    await setup(ids);
    const socket = await line(ids.call);
    // 100 ms to a message, so two minutes take few of them, each track within the lag the other is waited for.
    const samples = 800;
    const messages = (PART_SEGMENTS * SEGMENT_MS) / 100 + 60;
    const played = new Uint8Array(messages * samples * 2);
    for (let n = 0; n < messages; n++) {
      for (const [side, track] of (["inbound", "outbound"] as const).entries()) {
        const audio = new Uint8Array(samples).map((_, index) => (n * 31 + index * (side + 3)) & 0xff);
        const payload = btoa(String.fromCharCode(...audio));
        socket.send(JSON.stringify({ event: "media", stream_id: "s-1", media: { track, chunk: String(n), timestamp: String(n * 100), payload } }));
        for (const [index, sample] of audio.entries()) {
          played[(n * samples + index) * 2 + side] = sample;
        }
      }
    }
    socket.send(JSON.stringify({ event: "stop", stream_id: "s-1" }));
    const parts = await settled(ids.call, (kept) => kept.length === 2 && kept.every((part) => !part.open));
    const [full, rest] = parts;
    if (full === undefined || rest === undefined) {
      throw new Error("two parts");
    }
    expect(full).toMatchObject({ sequence: 0, lengthMs: PART_SEGMENTS * SEGMENT_MS, segments: PART_SEGMENTS });
    expect(rest).toMatchObject({ sequence: 1, offsetMs: full.offsetMs + full.lengthMs, lengthMs: 6000, segments: 2 });
    expect(checkParts(parts)).toBeUndefined();
    const cut = PART_SEGMENTS * SEGMENT_BYTES;
    // By digest: a matcher that walks two million bytes takes far longer than the call did.
    const digest = async (audio: Uint8Array) => encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", audio)));
    expect(await digest((await open(ids.call, full)).audio)).toBe(await digest(played.slice(0, cut)));
    expect(await digest((await open(ids.call, rest)).audio)).toBe(await digest(played.slice(cut)));
    await vi.waitFor(async () => expect((await told(ids.sylo)).length).toBe(4), WAIT);
    expect((await told(ids.sylo))[2]).toEqual({
      type: "part_started",
      call: ids.call,
      part: rest.id,
      sequence: 1,
      offsetMs: rest.offsetMs,
      gapMs: 0,
    });
  });

  it("takes the line's stopped webhook for the stream it has, and ignores one for a stream already replaced", async () => {
    const ids = newCall();
    await setup(ids);
    const socket = await line(ids.call);
    socket.send(JSON.stringify({ event: "start", stream_id: "s-1" }));
    play(socket, 0, 260, "s-1");
    await settled(ids.call, (parts) => parts[0]?.segments === 1);
    const state = await FakeTelnyx.clientState(ids.call, ids.slot);
    const stopped = (stream: string) => fake.webhook(FakeTelnyx.event("streaming.stopped", CONTROL, state, { stream_id: stream }));

    expect((await worker.fetch(await stopped("s-0"), edgeEnv)).status).toBe(200);
    expect(streamStarts()).toHaveLength(1);
    expect((await stub(ids.call).parts())[0]?.open).toBe(true);

    expect((await worker.fetch(await stopped("s-1"), edgeEnv)).status).toBe(200);
    expect(streamStarts()).toHaveLength(2);
    expect(await stub(ids.call).parts()).toEqual([expect.objectContaining({ open: false, lengthMs: 5200, segments: 2 })]);
    // The same webhook again, while the new stream is on its way, changes nothing.
    expect((await worker.fetch(await stopped("s-1"), edgeEnv)).status).toBe(200);
    expect(streamStarts()).toHaveLength(2);
  });

  it("tries the stream again at the next watch when the line refuses, and stops without a loss once the call is gone", async () => {
    const ids = newCall();
    fake.refuseNext(500, "10001");
    await setup(ids);
    expect(streamStarts()).toHaveLength(1);
    vi.setSystemTime(Date.now() + STREAM_WAIT_MS);
    await runDurableObjectAlarm(stub(ids.call));
    expect(streamStarts()).toHaveLength(2);

    const call = fake.calls.get(CONTROL);
    if (call !== undefined) {
      call.alive = false;
    }
    vi.setSystemTime(Date.now() + STREAM_WAIT_MS);
    await runDurableObjectAlarm(stub(ids.call));
    vi.setSystemTime(Date.now() + STREAM_WAIT_MS);
    await runDurableObjectAlarm(stub(ids.call));
    expect(streamStarts()).toHaveLength(3);
    expect((await told(ids.sylo)).filter((event) => event.type === "stream_lost")).toEqual([]);
  });

  it("leaves the rest of the call unrecorded, and says so once, when the core can't seal to the key it was given", async () => {
    const ids = newCall();
    await setup(ids, { conversationKey: encodeBase64url(new Uint8Array(32)) });
    const socket = await line(ids.call);
    play(socket, 0, 20, "s-1");
    await vi.waitFor(async () => expect(await told(ids.sylo)).toEqual([{ type: "stream_lost", call: ids.call }]), WAIT);
    expect(await stub(ids.call).parts()).toEqual([]);
    vi.setSystemTime(Date.now() + STREAM_WAIT_MS * 3);
    await runDurableObjectAlarm(stub(ids.call));
    expect(streamStarts()).toHaveLength(1);
  });

  it("keeps nothing and starts no stream for a call that isn't recorded", async () => {
    const ids = newCall();
    await setup(ids, { record: false });
    expect(streamStarts()).toEqual([]);
    const secret = await streamSecret(fakeTokenKey(), ids.call);
    const refused = await worker.fetch(new Request(`${FAKE_ORIGIN}/phone/media/${ids.call}/${secret}`, { headers: { upgrade: "websocket" } }), edgeEnv);
    expect(refused.status).toBe(404);
    expect(await stub(ids.call).listen(true)).toBeUndefined();
    expect(await stub(ids.call).parts()).toEqual([]);
  });

  it("sets a call up once, and refuses another call's setup", async () => {
    const ids = newCall();
    await setup(ids);
    await setup(ids);
    expect(streamStarts()).toHaveLength(1);
    await expect(setup(ids, { call: newCall().call })).rejects.toThrow();
    await expect(setup(newCall(), { conversationKey: "short" })).rejects.toThrow();
  });

  it("ends, closing the open part; purges when told; and deletes parts nobody took a day after the end", async () => {
    const ids = newCall();
    await setup(ids);
    const socket = await line(ids.call);
    play(socket, 0, 100, "s-1");
    await vi.waitFor(async () => expect((await stub(ids.call).parts())[0]?.open).toBe(true), WAIT);
    await stub(ids.call).end();
    const [part] = await stub(ids.call).parts();
    expect(part?.open).toBe(false);
    expect(part?.lengthMs).toBeGreaterThan(0);
    await stub(ids.call).end();

    vi.setSystemTime(Date.now() + UNCLAIMED_MS - 1000);
    await runDurableObjectAlarm(stub(ids.call));
    expect(await stub(ids.call).parts()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2000);
    await runDurableObjectAlarm(stub(ids.call));
    expect(await stub(ids.call).parts()).toEqual([]);

    const other = newCall();
    await setup(other);
    await stub(other.call).end();
    await stub(other.call).purge();
    expect(await stub(other.call).parts()).toEqual([]);
    expect(await runDurableObjectAlarm(stub(other.call))).toBe(false);
  });

  it("ends a call nobody ended once it runs past the longest call", async () => {
    const ids = newCall();
    await setup(ids);
    const socket = await line(ids.call);
    play(socket, 0, 50, "s-1");
    await vi.waitFor(async () => expect((await stub(ids.call).parts())[0]?.open).toBe(true), WAIT);
    vi.setSystemTime(Date.now() + 18 * 60_000);
    await runDurableObjectAlarm(stub(ids.call));
    expect((await stub(ids.call).parts())[0]?.open).toBe(false);
    expect(streamStarts()).toHaveLength(1);
  });
});

describe("listen-in's feed", { timeout: 30_000 }, () => {
  async function flowing(ids: ReturnType<typeof newCall>): Promise<WebSocket> {
    await setup(ids);
    const socket = await line(ids.call);
    play(socket, 0, 50, "s-1");
    await vi.waitFor(async () => expect((await stub(ids.call).parts())[0]?.open).toBe(true), WAIT);
    return socket;
  }

  /** Connects as the SFU's adapter does, at the endpoint it was given. */
  function asSfu(endpoint: string) {
    return connect(new URL(endpoint.replace(/^wss:/u, "https:")).pathname);
  }

  it("opens only while audio flows, feeds 48 kHz packets to the SFU's connection, and stops when nobody listens", async () => {
    const ids = newCall();
    const quiet = newCall();
    await setup(quiet);
    expect(await stub(quiet.call).listen(true)).toBeUndefined();
    expect(sfu.adapters.size).toBe(0);

    const socket = await flowing(ids);
    const feed = await stub(ids.call).listen(true);
    const [adapter] = sfu.open();
    if (feed === undefined || adapter === undefined) {
      throw new Error("no feed");
    }
    expect(feed).toEqual({ session: adapter.session, track: adapter.track });
    expect(adapter.endpoint).toMatch(new RegExp(`^wss://edge\\.example\\.com/phone/listen/${ids.call}/[A-Za-z0-9_-]{22}/[A-Za-z0-9_-]{43}$`, "u"));
    expect(await stub(ids.call).listen(true)).toEqual(feed);
    expect(sfu.adapters.size).toBe(1);

    const forged = await worker.fetch(
      new Request(`${FAKE_ORIGIN}${new URL(adapter.endpoint.replace("wss:", "https:")).pathname}x`, { headers: { upgrade: "websocket" } }),
      edgeEnv,
    );
    expect(forged.status).toBe(401);
    const sfuSide = await asSfu(adapter.endpoint);
    play(socket, 50, 100, "s-1");
    await vi.waitFor(() => expect(sfuSide.received.length).toBeGreaterThanOrEqual(50), WAIT);
    const packets = (await Promise.all(sfuSide.received)).map((bytes) => decodeSfuPacket(bytes));
    expect(packets.every((packet) => packet?.payload.length === FRAME_BYTES)).toBe(true);

    expect(await stub(ids.call).listen(false)).toBeUndefined();
    expect(sfu.open()).toEqual([]);
    await vi.waitFor(() => expect(sfuSide.socket.readyState).toBe(WebSocket.CLOSED), WAIT);
    await vi.waitFor(
      async () =>
        expect((await told(ids.sylo)).filter((event) => event.type === "listen_feed")).toEqual([
          { type: "listen_feed", call: ids.call, session: feed.session, track: feed.track },
          { type: "listen_feed", call: ids.call },
        ]),
      WAIT,
    );
  });

  it("stops the feed once its lease lapses, and opens a new one when the SFU's connection drops", async () => {
    const ids = newCall();
    const socket = await flowing(ids);
    const first = await stub(ids.call).listen(true);
    const [adapter] = sfu.open();
    if (first === undefined || adapter === undefined) {
      throw new Error("no feed");
    }
    const sfuSide = await asSfu(adapter.endpoint);
    sfuSide.socket.close(1000, "gone");

    vi.setSystemTime(Date.now() + 11_000);
    play(socket, 50, 260, "s-1");
    await settled(ids.call, (parts) => parts[0]?.segments === 1);
    await runDurableObjectAlarm(stub(ids.call));
    const reopened = sfu.open();
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.session).not.toBe(first.session);
    expect(adapter.closed).toBe(true);

    vi.setSystemTime(Date.now() + 61_000);
    await runDurableObjectAlarm(stub(ids.call));
    expect(sfu.open()).toEqual([]);
  });
});
