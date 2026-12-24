// The cards' client (client protocol, rules 1171 to 1174): the cards told and let go, an act under an id of its own answered by the result with that id and sent again
// under the same id when the server lacked its keys, older cards read from the oldest held, a report's signed items in their order, and every ask answered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANSWER_WAIT_MS } from "./contacts-client.ts";
import { KEYS_WAIT_MS, RequestsClient } from "./requests-client.ts";
import { cardOf, FakeRequests, idOf } from "./test-requests.ts";

let sylo: FakeRequests;
let client: RequestsClient;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  sylo = new FakeRequests();
  client = new RequestsClient(sylo);
});

afterEach(() => {
  client.dispose();
  vi.useRealTimers();
});

const ids = () => [...client.cards.keys()];

describe("the cards told", () => {
  it("holds each as last told, its answer's words with it, and tells its listeners", () => {
    const told = vi.fn();
    client.subscribe(told);
    sylo.say(cardOf(1, { way: "out", state: "answered", answer: { long: true, at: 9 } }), { type: "request_answer", id: idOf(1), text: "Yes" });
    expect(client.cards.get(idOf(1))).toMatchObject({ state: "answered", answerText: "Yes" });
    sylo.say({ type: "request_gone", ids: [idOf(1)] });
    expect(ids()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(3);
  });

  it("keeps them while the connection is away, and after the next sync lets go of one deleted meanwhile", () => {
    sylo.say(cardOf(1), cardOf(2), { type: "requests_end", more: false });
    sylo.speak(false);
    expect(ids()).toEqual([idOf(1), idOf(2)]);
    sylo.speak(true);
    sylo.say(cardOf(2), { type: "requests_end", more: false });
    expect(ids()).toEqual([idOf(2)]);
  });

  it("reads older ones from the oldest held, and knows whether more are kept, a page sent unasked or not", async () => {
    sylo.say(...Array.from({ length: 50 }, (_, i) => cardOf(i + 11)), { type: "requests_end", more: true });
    expect(client.more).toBe(true);
    const reading = client.older();
    expect(sylo.gets).toEqual([{ type: "requests_get", requestId: expect.any(String), limit: 50, before: idOf(11) }]);
    sylo.say(...Array.from({ length: 10 }, (_, i) => cardOf(i + 1)), { type: "requests_end", requestId: sylo.gets[0]?.requestId as string, more: false });
    expect(await reading).toBe(true);
    expect(client.more).toBe(false);
    sylo.speak(false);
    sylo.speak(true);
    sylo.say(...Array.from({ length: 50 }, (_, i) => cardOf(i + 11)), { type: "requests_end", more: true });
    expect(ids()).toHaveLength(60);
    expect(client.more).toBe(false);
  });
});

describe("an act", () => {
  it("goes with what it needs and nothing else, and hears its own result", async () => {
    const [remind, reply] = [client.act(idOf(1), { act: "remind", at: 5, zone: "Europe/Madrid" }), client.act(idOf(2), { act: "reply", text: "Yes" })];
    expect(sylo.acts).toEqual([
      { type: "request_act", opId: expect.any(String), id: idOf(1), act: "remind", at: 5, zone: "Europe/Madrid" },
      { type: "request_act", opId: expect.any(String), id: idOf(2), act: "reply", text: "Yes" },
    ]);
    const [first, second] = sylo.acts.map((act) => act.opId) as [string, string];
    sylo.say({ type: "request_result", opId: second, code: "restricted" }, { type: "request_result", opId: first, ok: true });
    expect(await remind).toEqual({ ok: true });
    expect(await reply).toEqual({ ok: false, code: "restricted" });
  });

  it("says a reply was too long, apart from one that can't be sent as it is", async () => {
    const long = client.act(idOf(1), { act: "reply", text: "x" });
    sylo.say({ type: "request_result", opId: sylo.acts[0]?.opId as string, code: "invalid_text", detail: "too_large" });
    expect(await long).toEqual({ ok: false, code: "too_large" });
  });

  it("is sent again under the same id when the server had no keys, and only so many times", async () => {
    const act = client.act(idOf(1), { act: "todo" });
    const opId = sylo.acts[0]?.opId as string;
    sylo.say({ type: "request_result", opId, code: "no_keys" });
    expect(sylo.acts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(KEYS_WAIT_MS);
    expect(sylo.acts.map((each) => each.opId)).toEqual([opId, opId]);
    for (let i = 0; i < 4; i += 1) {
      sylo.say({ type: "request_result", opId, code: "no_keys" });
      await vi.advanceTimersByTimeAsync(KEYS_WAIT_MS);
    }
    sylo.say({ type: "request_result", opId, code: "no_keys" });
    expect(await act).toEqual({ ok: false, code: "no_keys" });
    expect(sylo.acts).toHaveLength(6);
  });

  it("always ends: not spoken, the connection gone, or nothing in time", async () => {
    const late = client.act(idOf(1), { act: "not_now" });
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    expect(await late).toEqual({ ok: false, code: "no_answer" });
    const cut = client.act(idOf(1), { act: "not_now" });
    sylo.speak(false);
    expect(await cut).toEqual({ ok: false, code: "closed_connection" });
    expect(await client.act(idOf(1), { act: "withdraw" })).toEqual({ ok: false, code: "not_spoken" });
    expect(await client.older()).toBe(false);
    expect(sylo.acts).toHaveLength(2);
  });
});

describe("a report's items", () => {
  const read = (part: "item" | "answer" = "item") => ({ got: client.evidence(idOf(1), part), requestId: sylo.evidence.at(-1)?.requestId as string });

  it("come one a frame, the reported one first, until the last", async () => {
    const { got, requestId } = read("answer");
    expect(sylo.evidence[0]).toMatchObject({ id: idOf(1), part: "answer" });
    sylo.say({ type: "request_evidence", requestId, n: 0, last: false, item: "QUFB" }, { type: "request_evidence", requestId, n: 1, last: true, item: "QkJC" });
    expect(await got).toEqual({ ok: true, items: ["QUFB", "QkJC"] });
  });

  it("are none where the server holds none, and none where one is missing", async () => {
    const none = read();
    sylo.say({ type: "request_evidence", requestId: none.requestId, code: "not_held" });
    expect(await none.got).toEqual({ ok: false, code: "not_held" });
    const gap = read();
    sylo.say({ type: "request_evidence", requestId: gap.requestId, n: 1, last: true, item: "QkJC" });
    expect(await gap.got).toEqual({ ok: false, code: "unexpected" });
  });
});
