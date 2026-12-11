// The phone routes in workerd, against the fake Telnyx: webhooks parsed and routed by their tag, forged, tampered and stale ones refused; the
// model route refusing a bad bearer or a bad token before anything is routed; the media stream and listen-in's feed refused without their
// secret, and handed to the call's own object with it; how many calls are up, only with the drain token; and with `CALLS` unset, nothing there
// at all.

import { env } from "cloudflare:workers";
import { mintCallToken } from "@sylo/call/token";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import type { PhoneCall } from "./call-object.ts";
import { listenSecret, streamSecret } from "./client-state.ts";
import type { PhoneDesk, PhoneTurn } from "./desk.ts";
import { FAKE_API_KEY, FAKE_CONNECTION, FAKE_LLM_SECRET, FAKE_ORIGIN, FakeTelnyx, fakeTokenKey } from "./fake-telnyx.ts";
import { phoneRoute } from "./routes.ts";
import { TelnyxLine } from "./telnyx.ts";
import type { PhoneEvent } from "./webhooks.ts";

const CALL = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER_CALL = "BBBBBBBBBBBBBBBBBBBBBB";
const SLOT = "account-slot-1";

/** A desk that keeps what reached it. */
class SpyDesk implements PhoneDesk {
  readonly events: PhoneEvent[] = [];
  readonly turns: PhoneTurn[] = [];
  event(event: PhoneEvent): Promise<void> {
    this.events.push(event);
    return Promise.resolve();
  }
  turn(turn: PhoneTurn): Promise<Response> {
    this.turns.push(turn);
    return Promise.resolve(new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }));
  }
}

let fake: FakeTelnyx;
let desk: SpyDesk;
let phone: (request: Request, now?: number) => Promise<Response>;

beforeEach(async () => {
  fake = await FakeTelnyx.create();
  desk = new SpyDesk();
  const objects = (env as unknown as { readonly PHONE_CALL: DurableObjectNamespace<PhoneCall> }).PHONE_CALL;
  phone = (request, now) => phoneRoute(request, { ...fake.env(), PHONE_CALL: objects }, desk, now);
});

afterEach(() => {
  expect(fake.violations).toEqual([]);
});

function nothingRouted(): void {
  expect([desk.events, desk.turns]).toEqual([[], []]);
}

describe("the line's webhooks", () => {
  it("routes a signed event by its tag, with its id, type and payload", async () => {
    const state = await FakeTelnyx.clientState(CALL, SLOT);
    const envelope = FakeTelnyx.event("call.answered", "v3:fake-call-1", state);
    const answer = await phone(await fake.webhook(envelope));
    expect(answer.status).toBe(200);
    expect(desk.events).toHaveLength(1);
    expect(desk.events[0]).toMatchObject({ type: "call.answered", callControlId: "v3:fake-call-1", target: { call: CALL, slot: SLOT } });
    expect(desk.events[0]?.id).toBe((envelope as { data: { id: string } }).data.id);
  });

  it("refuses a forged signature, a tampered body, a missing signature and another method, routing nothing", async () => {
    const state = await FakeTelnyx.clientState(CALL, SLOT);
    const envelope = FakeTelnyx.event("call.hangup", "v3:fake-call-1", state);
    const forger = await FakeTelnyx.create();
    expect((await phone(await fake.webhook(envelope, { signer: forger }))).status).toBe(401);
    const tampered = JSON.stringify(FakeTelnyx.event("call.hangup", "v3:fake-call-2", state));
    expect((await phone(await fake.webhook(envelope, { body: tampered }))).status).toBe(401);
    const unsigned = new Request(`${FAKE_ORIGIN}/phone/events`, { method: "POST", body: JSON.stringify(envelope) });
    expect((await phone(unsigned)).status).toBe(401);
    const answer = await phone(new Request(`${FAKE_ORIGIN}/phone/events`));
    expect(answer.status).toBe(405);
    nothingRouted();
  });

  it("refuses a webhook more than five minutes old or ahead, even signed", async () => {
    const state = await FakeTelnyx.clientState(CALL, SLOT);
    const now = Date.now();
    const seconds = Math.floor(now / 1000);
    for (const timestamp of [seconds - 301, seconds + 301]) {
      const answer = await phone(await fake.webhook(FakeTelnyx.event("call.answered", "v3:fake-call-1", state), { timestamp }), now);
      expect(answer.status).toBe(401);
      expect(await answer.text()).toBe("Unauthorized\n");
    }
    expect((await phone(await fake.webhook(FakeTelnyx.event("call.answered", "v3:fake-call-1", state), { timestamp: seconds - 299 }), now)).status).toBe(200);
    expect(desk.events).toHaveLength(1);
  });

  it("acknowledges and drops a signed event with no tag, a tag under another key, or a body it can't read", async () => {
    const foreign = btoa(`s1.${CALL}.${SLOT}.${"A".repeat(43)}`);
    for (const state of [undefined, foreign, "not base64!"]) {
      expect((await phone(await fake.webhook(FakeTelnyx.event("call.initiated", "v3:inbound", state)))).status).toBe(200);
    }
    expect((await phone(await fake.webhook({ data: { id: "x" } }))).status).toBe(200);
    nothingRouted();
  });
});

describe("the custom model route", () => {
  async function token(call = CALL, now = Date.now()): Promise<string> {
    return mintCallToken(fakeTokenKey(), call, SLOT, now);
  }

  it("hands a turn with the right bearer and a live token to the desk, marked by its path", async () => {
    const answer = await phone(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, token: await token(), call: CALL }));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    expect(desk.turns).toHaveLength(1);
    expect(desk.turns[0]).toMatchObject({ target: { call: CALL, slot: SLOT }, fallback: false });
    expect(desk.turns[0]?.request.history.at(-1)).toEqual({ role: "user", text: "Thanks for calling, how can I help?" });
    await phone(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, token: await token(), fallback: true }));
    expect(desk.turns[1]?.fallback).toBe(true);
  });

  it("refuses a missing or wrong bearer with a plain 401 before reading the token or routing", async () => {
    for (const bearer of [undefined, "wrong", `${FAKE_LLM_SECRET}x`, FAKE_LLM_SECRET.slice(1)]) {
      for (const fallback of [false, true]) {
        const answer = await phone(FakeTelnyx.turn({ ...(bearer === undefined ? {} : { bearer }), token: await token(), fallback }));
        expect([answer.status, await answer.text()]).toEqual([401, "Unauthorized\n"]);
      }
    }
    const models = await phone(new Request(`${FAKE_ORIGIN}/phone/llm/v1/models`, { headers: { authorization: "Bearer wrong" } }));
    expect(models.status).toBe(401);
    const unknown = await phone(new Request(`${FAKE_ORIGIN}/phone/llm/v1/anything`, { headers: { authorization: "Bearer wrong" } }));
    expect(unknown.status).toBe(401);
    nothingRouted();
  });

  it("refuses, with the right bearer, a missing, malformed, forged, expired or other call's token before routing", async () => {
    const forged = await mintCallToken(new Uint8Array(32).fill(4), CALL, SLOT, Date.now());
    const expired = await token(CALL, Date.now() - 26 * 60 * 1000);
    const cases: { readonly token?: string; readonly call?: string; readonly body?: string }[] = [
      {},
      { token: "v1.not-a-token" },
      { token: forged },
      { token: expired },
      { token: await token(OTHER_CALL), call: CALL },
      { body: "{not json" },
    ];
    for (const options of cases) {
      const answer = await phone(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, ...options }));
      expect([answer.status, await answer.text()], JSON.stringify(Object.keys(options))).toEqual([401, "Unauthorized\n"]);
    }
    nothingRouted();
  });

  it("lists its one model to the right bearer", async () => {
    const answer = await phone(new Request(`${FAKE_ORIGIN}/phone/llm/v1/models`, { headers: { authorization: `Bearer ${FAKE_LLM_SECRET}` } }));
    expect(await answer.json()).toEqual({ object: "list", data: [{ id: "sylo-call", object: "model", created: 0, owned_by: "sylo" }] });
  });

  it("answers a turn it can't read, once authenticated, as a bad request", async () => {
    const body = JSON.stringify({ model: "sylo-call", messages: [], extra_metadata: { sylo_token: await token() } });
    const answer = await phone(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, body }));
    expect(answer.status).toBe(400);
    nothingRouted();
  });
});

describe("the media stream and listen-in's feed", () => {
  const upgrade = { headers: { upgrade: "websocket" } };

  it("take the line's WebSocket only at its call's secret, and hand it to the call's own object", async () => {
    const secret = await streamSecret(fakeTokenKey(), CALL);
    // The call's object takes a stream only for a call it has: this one has none, so it answers that nothing is there.
    expect((await phone(new Request(`${FAKE_ORIGIN}/phone/media/${CALL}/${secret}`, upgrade))).status).toBe(404);
    const wrong = [
      `/phone/media/${OTHER_CALL}/${secret}`,
      `/phone/media/${CALL}/${"A".repeat(43)}`,
      `/phone/media/${CALL}`,
      `/phone/media/${CALL}/${secret}/x`,
    ];
    for (const path of wrong) {
      expect((await phone(new Request(`${FAKE_ORIGIN}${path}`, upgrade))).status, path).toBe(401);
    }
    expect((await phone(new Request(`${FAKE_ORIGIN}/phone/media/${CALL}/${secret}`))).status).toBe(426);
    nothingRouted();
  });

  it("take the SFU's WebSocket only at its call's and feed's secret", async () => {
    const feed = "CCCCCCCCCCCCCCCCCCCCCC";
    const secret = await listenSecret(fakeTokenKey(), CALL, feed);
    expect((await phone(new Request(`${FAKE_ORIGIN}/phone/listen/${CALL}/${feed}/${secret}`, upgrade))).status).toBe(404);
    const wrong = [
      `/phone/listen/${OTHER_CALL}/${feed}/${secret}`,
      `/phone/listen/${CALL}/DDDDDDDDDDDDDDDDDDDDDD/${secret}`,
      `/phone/listen/${CALL}/${feed}`,
      `/phone/listen/${CALL}/${feed}/${await streamSecret(fakeTokenKey(), CALL)}`,
    ];
    for (const path of wrong) {
      expect((await phone(new Request(`${FAKE_ORIGIN}${path}`, upgrade))).status, path).toBe(401);
    }
    expect((await phone(new Request(`${FAKE_ORIGIN}/phone/listen/${CALL}/${feed}/${secret}`, { method: "POST" }))).status).toBe(405);
  });

  it("answer unavailable where no call objects are bound", async () => {
    const secret = await streamSecret(fakeTokenKey(), CALL);
    const unbound = await phoneRoute(new Request(`${FAKE_ORIGIN}/phone/media/${CALL}/${secret}`, upgrade), fake.env(), desk);
    expect(unbound.status).toBe(503);
  });

  it("hand the line's stopped webhook to the desk and to the call's object", async () => {
    const state = await FakeTelnyx.clientState(CALL, SLOT);
    const answer = await phone(await fake.webhook(FakeTelnyx.event("streaming.stopped", "v3:fake-call-1", state, { stream_id: "s-1" })));
    expect(answer.status).toBe(200);
    expect(desk.events.map((event) => event.type)).toEqual(["streaming.stopped"]);
  });
});

describe("how many calls are up, for a deploy that waits for them", () => {
  const drainToken = "drain-token-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy";
  const ask = (bearer: string | undefined, init: RequestInit = {}): Request =>
    new Request(`${FAKE_ORIGIN}/phone/live`, { ...init, headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` } });
  const live = (request: Request, extra: { readonly [name: string]: string | undefined } = {}): Promise<Response> =>
    phoneRoute(request, { ...fake.env(), CALL_DRAIN_TOKEN: drainToken, ...extra } as EdgeEnv, desk, Date.now(), fake.fetch);

  it("counts the calls up whose routing tag is ours, apart from any other call on the app", async () => {
    const line = new TelnyxLine(FAKE_API_KEY, fake.fetch);
    const ours = await FakeTelnyx.clientState(CALL, SLOT);
    const dial = { from: "+15555550100", timeLimitSecs: 945, timeoutSecs: 30 };
    await line.dial(FAKE_CONNECTION, { ...dial, to: "+15555550123", clientState: ours, commandId: "d-1" });
    await line.dial(FAKE_CONNECTION, { ...dial, to: "+15555550124", clientState: await FakeTelnyx.clientState(OTHER_CALL, SLOT), commandId: "d-2" });
    await line.dial(FAKE_CONNECTION, { ...dial, to: "+15555550125", clientState: btoa("s1.not.ours.at-all"), commandId: "d-3" });
    const answer = await live(ask(drainToken));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ live: 2, other: 1 });
    nothingRouted();
  });

  it("answers zero with no call up", async () => {
    expect(await (await live(ask(drainToken))).json()).toEqual({ live: 0, other: 0 });
  });

  it("refuses any other bearer before asking the line, and is not there without its token or with calls off", async () => {
    for (const bearer of [undefined, "wrong", FAKE_LLM_SECRET, `${drainToken}x`]) {
      expect((await live(ask(bearer))).status, String(bearer)).toBe(401);
    }
    expect((await live(ask(drainToken, { method: "POST" }))).status).toBe(405);
    expect(fake.sent).toEqual([]);
    expect((await live(ask(drainToken), { CALL_DRAIN_TOKEN: undefined })).status).toBe(404);
    expect((await live(ask(drainToken), { CALL_DRAIN_TOKEN: "short" })).status).toBe(404);
    expect((await live(ask(drainToken), { CALLS: undefined })).status).toBe(404);
  });

  it("answers 502 when the line can't say, never a count of zero", async () => {
    fake.refuseNext(503, "10011");
    const answer = await live(ask(drainToken));
    expect([answer.status, await answer.json()]).toEqual([502, { error: "line" }]);
  });

  it("fails the health check with a drain token that doesn't read", async () => {
    const edgeEnv = env as unknown as EdgeEnv;
    const health = await worker.fetch(new Request(`${FAKE_ORIGIN}/health`), { ...edgeEnv, CALL_DRAIN_TOKEN: "short" } as EdgeEnv);
    expect([health.status, await health.text()]).toEqual([503, "drain_token_invalid\n"]);
    expect((await worker.fetch(new Request(`${FAKE_ORIGIN}/health`), { ...edgeEnv, CALL_DRAIN_TOKEN: drainToken } as EdgeEnv)).status).toBe(200);
  });
});

describe("with calls off", () => {
  const edgeEnv = env as unknown as EdgeEnv;

  it("answers every phone path as one that was never there, and health stays ok", async () => {
    const turn = FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, token: await mintCallToken(fakeTokenKey(), CALL, SLOT, Date.now()) });
    const paths = [turn, await fake.webhook(FakeTelnyx.event("call.answered", "v3:x", undefined)), new Request(`${FAKE_ORIGIN}/phone/media/${CALL}/x`)];
    for (const request of paths) {
      expect((await worker.fetch(request, edgeEnv)).status).toBe(404);
    }
    for (const calls of [undefined, "off", "true"]) {
      const answer = await worker.fetch(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET }), { ...edgeEnv, ...fake.env(), CALLS: calls } as EdgeEnv);
      expect(answer.status).toBe(404);
    }
    expect((await worker.fetch(new Request(`${FAKE_ORIGIN}/health`), edgeEnv)).status).toBe(200);
  });

  it("stays off, and fails the health check, when switched on with a secret missing", async () => {
    const { TELNYX_LLM_SECRET: _dropped, ...rest } = fake.env();
    const half = { ...edgeEnv, ...rest } as EdgeEnv;
    expect((await worker.fetch(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET }), half)).status).toBe(404);
    const health = await worker.fetch(new Request(`${FAKE_ORIGIN}/health`), half);
    expect([health.status, await health.text()]).toEqual([503, "calls_unconfigured\n"]);
  });

  it("with calls on, hands a checked turn to the Sylo its token names, which refuses a call it doesn't hold", async () => {
    const on = { ...edgeEnv, ...fake.env() } as EdgeEnv;
    expect((await worker.fetch(new Request(`${FAKE_ORIGIN}/health`), on)).status).toBe(200);
    // A slot that is no account's names no Sylo at all; an account's Sylo holding no such call refuses it the same way.
    for (const slot of [SLOT, "A".repeat(43)]) {
      const answer = await worker.fetch(FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, token: await mintCallToken(fakeTokenKey(), CALL, slot, Date.now()) }), on);
      expect([answer.status, await answer.text()]).toEqual([401, "Unauthorized\n"]);
    }
    expect((await worker.fetch(FakeTelnyx.turn({ bearer: "wrong" }), on)).status).toBe(401);
  });
});
