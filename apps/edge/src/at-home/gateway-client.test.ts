// The runtime's side of the gateway (the home spec, rules 25 to 30), in workerd: every way a call ends settles what waits on it, so no turn at home waits
// for good on a call that is gone. An aborted call's body errors as an aborted fetch's does, a reader that stops frees the call's place, a call aborted
// while it waits for one leaves the line, and a body of any size crosses the tunnel's pacing whole to a relay that answers it.
import { describe, expect, it } from "vitest";
import {
  checkDataMessage,
  checkRelayFrame,
  DATA_CHANNEL,
  DATA_GATEWAY,
  DATA_HEADER_BYTES,
  dataMessage,
  encodeRelayFrame,
  HOME_SPEC_MINOR,
  MAX_DATA_MESSAGE_BYTES,
  type ToHomeFrame,
  type ToRelayFrame,
} from "../home/frames.ts";
import { HomeGatewayRefused } from "../model/home-gateway.ts";
import { type GatewayCall, GatewayClient, IN_FLIGHT } from "./gateway-client.ts";
import { HomeTunnel } from "./tunnel.ts";
import { RUNTIME_PACE } from "./tunnel-pace.ts";

type GatewayFrame = Extract<ToHomeFrame, { type: "gateway_head" | "gateway_end" | "gateway_error" }>;

/** A client over a tunnel that only records what it is sent. */
interface Bench {
  readonly client: GatewayClient;
  readonly frames: ToRelayFrame[];
  /** Whether the tunnel takes what is sent, and whether the next frame can't be encoded at all. */
  readonly tunnel: { open: boolean; unsendable: boolean };
  /** The ids of the `gateway_cancel`s sent, in order. */
  readonly cancels: () => number[];
  /** The ids of the `gateway_request`s sent, in order. */
  readonly asked: () => number[];
}

function bench(): Bench {
  const frames: ToRelayFrame[] = [];
  const tunnel: Bench["tunnel"] = { open: true, unsendable: false };
  const client = new GatewayClient({
    log: () => undefined,
    send: (frame) => {
      if (tunnel.unsendable) {
        tunnel.unsendable = false;
        throw new Error("not a relay frame of its direction: gateway_request");
      }
      if (tunnel.open) {
        frames.push(frame);
      }
      return tunnel.open;
    },
    sendData: () => tunnel.open,
    authority: () => ({ channel: 1 }),
  });
  const idsOf = (type: string) => frames.flatMap((frame) => (frame.type === type && "id" in frame && typeof frame.id === "number" ? [frame.id] : []));
  return { client, frames, tunnel, cancels: () => idsOf("gateway_cancel"), asked: () => idsOf("gateway_request") };
}

const BODY = new TextEncoder().encode(JSON.stringify({ messages: [{ role: "user", content: "hi" }] }));

function call(signal?: AbortSignal, feature = "test"): GatewayCall {
  return { role: "turn", category: "chat", feature, body: BODY, ...(signal === undefined ? {} : { signal }) };
}

const head = (id: number): GatewayFrame => ({ type: "gateway_head", id, status: 200 });
const end = (id: number, ok = true): GatewayFrame => ({ type: "gateway_end", id, sparks: 0, ok });
const refused = (id: number, code = "provider_failed"): GatewayFrame => ({ type: "gateway_error", id, code });

type Settled = { readonly resolved: unknown } | { readonly rejected: unknown } | "pending";

/** How `promise` settled within `ms`, or `pending`: a call that never settles fails its test rather than hanging it. */
async function within(promise: Promise<unknown>, ms = 1000): Promise<Settled> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"pending">((resolve) => {
    timer = setTimeout(() => resolve("pending"), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        (resolved) => ({ resolved }),
        (rejected: unknown) => ({ rejected }),
      ),
      late,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function rejection(settled: Settled): unknown {
  if (settled === "pending" || !("rejected" in settled)) {
    throw new Error(`expected a rejection, got ${settled === "pending" ? "nothing in time" : "a value"}`);
  }
  return settled.rejected;
}

/** A moment for what the client does on its own (a place handed on, a call that goes on to ask). */
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** `count` calls at once, and the ids of those the relay was asked for. */
async function inFlight(on: Bench, count: number, signal?: AbortSignal): Promise<{ readonly calls: Promise<Response>[]; readonly ids: number[] }> {
  const before = on.asked().length;
  const calls = Array.from({ length: count }, () => on.client.call(call(signal)));
  for (const each of calls) {
    each.catch(() => undefined);
  }
  await turn();
  return { calls, ids: on.asked().slice(before) };
}

/** One call, headed: its answer, and its id. */
async function headed(on: Bench, signal?: AbortSignal): Promise<{ readonly response: Response; readonly id: number }> {
  const asked = on.client.call(call(signal));
  await turn();
  const id = on.asked().at(-1) ?? 0;
  on.client.frame(head(id));
  return { response: await asked, id };
}

describe("a call aborted after its head", () => {
  it("errors its body with the signal's reason, as an aborted fetch's does, so a reader waiting on it rejects", async () => {
    const on = bench();
    const stop = new AbortController();
    const { response, id } = await headed(on, stop.signal);
    on.client.data(id, new TextEncoder().encode("part of a reply"));
    const reader = response.body?.getReader();
    expect(await reader?.read()).toMatchObject({ done: false });
    const reading = reader?.read() ?? Promise.resolve();
    const steered = new Error("steered");
    stop.abort(steered);
    expect(rejection(await within(reading))).toBe(steered);
    expect(on.cancels()).toEqual([id]);
    // The relay's late parts and end find nothing, and no second cancel goes.
    on.client.data(id, new TextEncoder().encode("more"));
    on.client.frame(end(id));
    expect(on.cancels()).toEqual([id]);
  });

  it("rejects a whole read of the body begun before the abort or after it", async () => {
    const on = bench();
    const stop = new AbortController();
    const [one, two] = [await headed(on, stop.signal), await headed(on, stop.signal)];
    const before = one.response.text();
    stop.abort();
    expect(await within(before)).toMatchObject({ rejected: expect.anything() });
    expect(await within(two.response.json())).toMatchObject({ rejected: expect.anything() });
    expect(on.cancels()).toEqual([one.id, two.id]);
  });

  it("gives its place back once: the relay's end for it frees no second place", async () => {
    const on = bench();
    const stop = new AbortController();
    const { id } = await headed(on, stop.signal);
    stop.abort();
    on.client.frame(end(id, false));
    expect((await inFlight(on, IN_FLIGHT + 1)).ids).toHaveLength(IN_FLIGHT);
  });

  it("before its head rejects as cancelled, and the relay is told", async () => {
    const on = bench();
    const stop = new AbortController();
    const asked = on.client.call(call(stop.signal));
    await turn();
    stop.abort();
    expect(rejection(await within(asked))).toMatchObject({ code: "provider_failed", detail: "cancelled" });
    expect(on.cancels()).toEqual(on.asked());
  });
});

describe("a reader that cancels the body", () => {
  it("frees the call's place at once, so sixteen readers that stop leave room for the seventeenth call", async () => {
    const on = bench();
    const { calls, ids } = await inFlight(on, IN_FLIGHT);
    expect(ids).toHaveLength(IN_FLIGHT);
    for (const id of ids) {
      on.client.frame(head(id));
    }
    for (const response of await Promise.all(calls)) {
      await response.body?.cancel();
    }
    expect(on.cancels()).toEqual(ids);
    expect((await inFlight(on, 1)).ids).toHaveLength(1);
    // The relay's ends for the cancelled calls come after and free nothing more: sixteen in flight is still the most.
    for (const id of ids) {
      on.client.frame(end(id, false));
    }
    expect((await inFlight(on, IN_FLIGHT)).ids).toHaveLength(IN_FLIGHT - 1);
  });

  it("after reading it all stops nothing", async () => {
    const on = bench();
    const { response, id } = await headed(on);
    on.client.data(id, new TextEncoder().encode("whole"));
    on.client.frame(end(id));
    const reader = response.body?.getReader();
    expect(await reader?.read()).toMatchObject({ done: false });
    expect(await reader?.read()).toMatchObject({ done: true });
    await reader?.cancel();
    expect(on.cancels()).toEqual([]);
  });
});

describe("the places in flight", () => {
  it("are sixteen however many calls start at once: the seventeenth waits for one", async () => {
    const on = bench();
    const { calls, ids } = await inFlight(on, IN_FLIGHT + 1);
    expect(ids).toHaveLength(IN_FLIGHT);
    on.client.frame(refused(ids[0] ?? 0));
    await turn();
    expect(on.asked()).toHaveLength(IN_FLIGHT + 1);
    on.client.frame(head(on.asked().at(-1) ?? 0));
    expect(await within(calls.at(-1) ?? Promise.resolve())).toMatchObject({ resolved: expect.any(Response) });
  });

  it("go in turn: one given back goes to the call that waited longest", async () => {
    const on = bench();
    const { ids } = await inFlight(on, IN_FLIGHT);
    on.client.call(call(undefined, "first")).catch(() => undefined);
    on.client.call(call(undefined, "second")).catch(() => undefined);
    await turn();
    on.client.frame(refused(ids[0] ?? 0));
    await turn();
    const features = on.frames.flatMap((frame) => (frame.type === "gateway_request" ? [frame.feature] : []));
    expect(features.slice(IN_FLIGHT)).toEqual(["first"]);
  });

  it("are not taken by a call aborted while it waits: it rejects at once with the signal's reason and leaves the line", async () => {
    const on = bench();
    const { ids } = await inFlight(on, IN_FLIGHT);
    const stop = new AbortController();
    const waiting = on.client.call(call(stop.signal));
    await turn();
    expect(on.asked()).toHaveLength(IN_FLIGHT);
    const gaveUp = new Error("gave up");
    stop.abort(gaveUp);
    expect(rejection(await within(waiting))).toBe(gaveUp);
    // The place given back goes to a call that still wants it; the aborted one never asks.
    const later = on.client.call(call(undefined, "later"));
    on.client.frame(refused(ids[0] ?? 0));
    await turn();
    expect(on.asked()).toHaveLength(IN_FLIGHT + 1);
    expect(on.frames.at(-1)).toMatchObject({ type: "gateway_request", feature: "later" });
    on.client.frame(head(on.asked().at(-1) ?? 0));
    expect(await within(later)).toMatchObject({ resolved: expect.any(Response) });
    expect(on.cancels()).toEqual([]);
  });

  it("come back from a request the tunnel can't encode, so sixteen more still go", async () => {
    const on = bench();
    on.tunnel.unsendable = true;
    await expect(on.client.call(call())).rejects.toThrow("not a relay frame");
    expect((await inFlight(on, IN_FLIGHT + 1)).ids).toHaveLength(IN_FLIGHT);
  });

  it("come back from a call with no tunnel to go on", async () => {
    const on = bench();
    on.tunnel.open = false;
    await expect(on.client.call(call())).rejects.toMatchObject({ code: "provider_failed", detail: "no_tunnel" });
    on.tunnel.open = true;
    expect((await inFlight(on, IN_FLIGHT + 1)).ids).toHaveLength(IN_FLIGHT);
  });
});

describe("the call's abort listener", () => {
  it("comes off once the call ended whole: a later abort tells the relay nothing", async () => {
    const on = bench();
    const stop = new AbortController();
    const { response, id } = await headed(on, stop.signal);
    on.client.frame(end(id));
    expect(await response.text()).toBe("");
    stop.abort();
    expect(on.cancels()).toEqual([]);
  });

  it("comes off once the call was refused or its tunnel closed", async () => {
    const on = bench();
    const stop = new AbortController();
    const asked = on.client.call(call(stop.signal));
    await turn();
    on.client.frame(refused(on.asked()[0] ?? 0, "limit_reached"));
    expect(rejection(await within(asked))).toMatchObject({ code: "limit_reached" });
    const { response } = await headed(on, stop.signal);
    on.client.closed();
    await expect(response.text()).rejects.toMatchObject({ detail: "tunnel_closed" });
    stop.abort();
    expect(on.cancels()).toEqual([]);
  });
});

describe("an answer's body", () => {
  it("closed whole with its parts still unread keeps every part", async () => {
    const on = bench();
    const { response, id } = await headed(on);
    on.client.data(id, new TextEncoder().encode("one "));
    on.client.data(id, new TextEncoder().encode("two"));
    on.client.frame(end(id));
    expect(await response.text()).toBe("one two");
  });

  it("cut by the relay errors, and the call's place comes back", async () => {
    const on = bench();
    const { response, id } = await headed(on);
    on.client.data(id, new TextEncoder().encode("half"));
    on.client.frame(end(id, false));
    await expect(response.text()).rejects.toMatchObject({ code: "provider_failed", detail: "cut" });
    expect((await inFlight(on, IN_FLIGHT + 1)).ids).toHaveLength(IN_FLIGHT);
  });

  it("refused before its head is a HomeGatewayRefused by the gateway's code", async () => {
    const on = bench();
    const asked = on.client.call(call());
    await turn();
    on.client.frame(refused(on.asked()[0] ?? 0, "gateway_busy"));
    const error = rejection(await within(asked));
    expect(error).toBeInstanceOf(HomeGatewayRefused);
    expect(error).toMatchObject({ code: "gateway_busy" });
  });
});

/**
 * A relay as far as a tunnel's hello and the gateway go, on the other end of a `WebSocketPair`: it takes the hello, welcomes the tunnel, gathers each
 * gateway request's body and, once it is whole, answers with a head, the body's length and digest, and the end.
 */
class FakeRelay {
  readonly bodies = new Map<number, Uint8Array>();
  readonly #asked = new Map<number, { readonly size: number; readonly parts: Uint8Array[]; received: number }>();
  #socket: WebSocket | undefined;
  #phase: "hello" | "open" = "hello";
  /** What came, taken in order: a test's socket reads a binary message as a blob, read before the next is taken. */
  #reading: Promise<void> = Promise.resolve();

  fetch(): Response {
    const pair = new WebSocketPair();
    const [home, relay] = [pair[0], pair[1]];
    relay.accept();
    this.#socket = relay;
    relay.addEventListener("message", (event) => {
      const data: unknown = event.data;
      const read = data instanceof Blob ? data.arrayBuffer() : Promise.resolve(data as string | ArrayBuffer);
      this.#reading = this.#reading.then(async () => this.#message(await read));
    });
    this.#send({ type: "relay_hello", minor: HOME_SPEC_MINOR, challenge: "A".repeat(43), time: Date.now() });
    return new Response(null, { status: 101, webSocket: home, headers: { "Sec-WebSocket-Protocol": "sylo.home" } });
  }

  #send(frame: ToHomeFrame): void {
    this.#socket?.send(encodeRelayFrame("to_home", frame, HOME_SPEC_MINOR));
  }

  async #message(data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== "string") {
      const checked = checkDataMessage(new Uint8Array(data));
      if (checked.ok && checked.kind === DATA_GATEWAY) {
        await this.#part(checked.number, checked.payload);
      }
      return;
    }
    const checked = checkRelayFrame("to_relay", HOME_SPEC_MINOR, data, this.#phase);
    if (!checked.ok) {
      throw new Error(`the relay refused a frame: ${checked.code}`);
    }
    const { frame } = checked;
    if (frame.type === "home_hello") {
      this.#phase = "open";
      this.#send({ type: "relay_welcome", minor: HOME_SPEC_MINOR, state: "online", mailbox: 0, route: "route", time: Date.now() });
    } else if (frame.type === "gateway_request") {
      this.#asked.set(frame.id, { size: frame.size, parts: [], received: 0 });
    }
  }

  async #part(id: number, payload: Uint8Array): Promise<void> {
    const asked = this.#asked.get(id);
    if (asked === undefined) {
      throw new Error("a part of no request");
    }
    asked.parts.push(payload.slice());
    asked.received += payload.length;
    if (asked.received < asked.size) {
      return;
    }
    const body = joined(asked.parts, asked.received);
    this.bodies.set(id, body);
    const answer = JSON.stringify({ bytes: body.length, digest: await digestOf(body) });
    this.#send({ type: "gateway_head", id, status: 200 });
    this.#socket?.send(dataMessage(DATA_GATEWAY, id, new TextEncoder().encode(answer)));
    this.#send({ type: "gateway_end", id, sparks: 0, ok: true });
  }
}

function joined(parts: readonly Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function digestOf(body: Uint8Array): Promise<number[]> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))];
}

/** A runtime's tunnel, paced as at home, and its gateway client, wired as the runtime wires them, open to `relay`. */
async function overTunnel(relay: FakeRelay): Promise<{ readonly client: GatewayClient; readonly tunnel: HomeTunnel }> {
  let client: GatewayClient | undefined;
  let opened = () => {};
  const welcomed = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const tunnel = new HomeTunnel({
    edge: { fetch: async () => relay.fetch() } as unknown as Fetcher,
    origin: "https://edge.example.invalid",
    account: "A".repeat(43),
    now: () => Date.now(),
    log: () => undefined,
    hello: async () => ({ proof: "AAAA", ticket: "AAAA", runtime: "1.0.0", storage: 1, state: "ready" }),
    pong: () => undefined,
    opened: () => opened(),
    frame: (frame) => {
      if (frame.type === "gateway_head" || frame.type === "gateway_end" || frame.type === "gateway_error") {
        client?.frame(frame);
      }
    },
    data: (kind, number, payload) => {
      if (kind === DATA_GATEWAY) {
        client?.data(number, payload);
      }
    },
    closed: () => client?.closed(),
    halted: () => undefined,
  });
  client = new GatewayClient({
    log: () => undefined,
    send: (frame) => tunnel.send(frame),
    sendData: (bytes) => tunnel.sendData(bytes),
    authority: () => ({ channel: 1 }),
  });
  tunnel.start();
  await welcomed;
  return { client, tunnel };
}

/** A body of `size` bytes of JSON text, as a turn's growing context is. */
function bodyOf(size: number): Uint8Array {
  const body = new Uint8Array(size).fill(0x61);
  body.set(new TextEncoder().encode('{"m":"'));
  body.set(new TextEncoder().encode('"}'), size - 2);
  return body;
}

async function answered(client: GatewayClient, body: Uint8Array): Promise<Settled> {
  return within(
    client.call({ role: "turn", category: "chat", feature: "test", body }).then((response) => response.json()),
    10_000,
  );
}

describe("a request's body over the paced tunnel", { timeout: 30_000 }, () => {
  it("of a turn's size and past a channel's second of bytes crosses whole in one part or many, and each call settles", async () => {
    const relay = new FakeRelay();
    const { client, tunnel } = await overTunnel(relay);
    try {
      const sizes = [100 * 1024, RUNTIME_PACE.channelBytesPerSecond * 2, 3 * MAX_DATA_MESSAGE_BYTES + 17];
      for (const size of sizes) {
        const body = bodyOf(size);
        expect(await answered(client, body)).toEqual({ resolved: { bytes: size, digest: await digestOf(body) } });
      }
      expect([...relay.bodies.values()].map((body) => body.length)).toEqual(sizes);
    } finally {
      tunnel.stop();
    }
  });

  it("queued behind a burst that spent the pace's messages still leaves in its turn, long before the burst's end, and settles", async () => {
    const relay = new FakeRelay();
    const { client, tunnel } = await overTunnel(relay);
    try {
      // Four seconds of a device's sync on one channel, queued first: the call's messages take turns with it.
      for (let sent = 0; sent < RUNTIME_PACE.messagesPerSecond * 4; sent++) {
        tunnel.sendData(dataMessage(DATA_CHANNEL, 7, new Uint8Array(64)));
      }
      const began = Date.now();
      const body = bodyOf(2 * (MAX_DATA_MESSAGE_BYTES - DATA_HEADER_BYTES) + 1);
      expect(await answered(client, body)).toEqual({ resolved: { bytes: body.length, digest: await digestOf(body) } });
      expect(Date.now() - began).toBeLessThan(2000);
    } finally {
      tunnel.stop();
    }
  });
});
