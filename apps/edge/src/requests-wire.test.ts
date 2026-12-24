// The cards of requests and questions on the wire (client protocol, rules 1113 and 1171 to 1175), between two real Sylos in workerd: what each connection of a person
// is sent and refused, and that another person's words reach nothing but the sealed record and the card. No `hello` settles `requests` yet, since `CAPS` names it with
// the last of its frames: the one thing stood in for here is that a connection which says it is taken to speak it.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { RequestCardFrame } from "@sylo/protocol/client/requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeersOutbox } from "./peers-outbox.ts";
import { ReminderDesk } from "./reminders.ts";
import { TEST_BACKEND_URL } from "./test-backend.ts";
import { releaseClock } from "./test-clock.ts";
import { connect, type Device } from "./test-device.ts";
import { type PeerPerson, testBuild } from "./test-peers.ts";
import {
  carries,
  Heard,
  modes,
  nextRequest,
  type Online,
  online,
  open,
  person,
  pin,
  puts,
  readsSealed,
  rows,
  sends,
  stored,
  stubOf,
  traceRecipient,
  WAIT,
  world,
} from "./test-two-people.ts";
import { Todos } from "./todos.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("@sylo/protocol/client/caps", async (original) => {
  const real = await original<typeof import("@sylo/protocol/client/caps")>();
  return {
    ...real,
    CAP_NAMES: [...real.CAP_NAMES, "requests"],
    settleCaps: (said?: readonly string[]) => [...real.settleCaps(said), ...(said?.includes("requests") === true ? ["requests"] : [])],
  };
});

afterEach(() => {
  model.streamFn = undefined;
  releaseClock();
  vi.restoreAllMocks();
  Object.assign(globalThis, { debugTeamRecipient: undefined, debugAccounts: undefined });
});

const SPEAKS = ["contacts", "requests"];
const WORDS = "Could you feed the zanzibarquoll on Sunday";
const framesOf = (device: Device): ServerFrame[] => device.arrivals.map((arrival) => arrival.frame);
const cardsOf = (device: Device): RequestCardFrame[] => framesOf(device).filter((frame): frame is RequestCardFrame => frame.type === "request_card");
/** The newest frame of one card. Another card's frame can come after it: an answer that was sent, say. */
const latest = (device: Device, id: string): RequestCardFrame | undefined => cardsOf(device).findLast((card) => card.id === id);

/** Ben's Sylo with Ana as a contact, his phone in sync and speaking `requests`, and one request of hers opened there. */
async function opened(
  heard?: (request: Request) => void,
): Promise<{ readonly ana: PeerPerson; readonly ben: PeerPerson; readonly phone: Online; readonly card: RequestCardFrame }> {
  const made = await world(2, undefined, heard);
  const [ana, ben] = [person(made, 0), person(made, 1)];
  Object.assign(globalThis, { debugAccounts: ben.id });
  const phone = await online(ben, SPEAKS);
  await pin(phone, ben, ana);
  await sends(ana, ben, WORDS);
  await open(phone, ben);
  await vi.waitFor(() => expect(cardsOf(phone.device)).toHaveLength(1), WAIT);
  return { ana, ben, phone, card: cardsOf(phone.device)[0] as RequestCardFrame };
}

describe.skipIf(testBuild() === undefined)("a card that came, on each connection", { timeout: 120_000 }, () => {
  it("goes to a phone that speaks `requests`, live and after a later sync, and an older app is sent nothing of it", async () => {
    const { ben, phone, card } = await opened();
    expect(card).toMatchObject({ way: "in", kind: "request", state: "open", text: WORDS });
    expect(await rows(ben, "SELECT * FROM peer_items")).toEqual([]);
    expect(await stored(ben)).not.toContain("zanzibarquoll");
    const again = await online(ben, SPEAKS);
    expect(cardsOf(again.device)).toEqual([card]);
    expect(framesOf(again.device)).toContainEqual({ type: "requests_end", more: false });
    const older = await online(ben);
    expect(JSON.stringify(framesOf(older.device))).not.toMatch(/zanzibarquoll|request_card|requests_end/u);
    older.device.send({ type: "requests_get", requestId: "rq-1", limit: 10 });
    expect((await older.device.until((frame) => frame.type === "error")).frame).toMatchObject({ code: "unknown_frame" });
    for (const each of [phone, again, older]) {
      each.device.close();
    }
  });

  it("costs a person with no cards nothing: a later session and a to-do's change open neither list for the cards", async () => {
    const ben = person(await world(1), 0);
    const { device, activationKey } = await online(ben, SPEAKS);
    const items = framesOf(device).findLast((frame) => frame.type === "todos");
    const first = items?.type === "todos" ? (items.items[0]?.id ?? "") : "";
    await device.drain();
    const looks: string[] = [];
    for (const [desk, name] of [
      [Todos.prototype, "requests"],
      [Todos.prototype, "dropRequests"],
      [ReminderDesk.prototype, "requests"],
      [ReminderDesk.prototype, "dropRequests"],
    ] as const) {
      const real = (desk as unknown as Record<string, (...args: unknown[]) => unknown>)[name] as (...args: unknown[]) => unknown;
      vi.spyOn(desk as unknown as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(function (this: unknown, ...args) {
        looks.push(name);
        return real.apply(this, args);
      });
    }
    const { id: _id, ...session } = ben.person.session(activationKey);
    device.send(session);
    await device.drain();
    device.send({ type: "todo_op", opId: "op-1", op: "set", id: first, done: true, via: "hand" });
    await device.drain();
    expect(framesOf(device)).toContainEqual(expect.objectContaining({ type: "todo_result", opId: "op-1" }));
    expect(looks).toEqual([]);
    device.close();
  });

  it("is read again by page, and its signed item for a report", async () => {
    const { phone, card } = await opened();
    phone.device.send({ type: "requests_get", requestId: "rq-1", limit: 10 });
    expect((await phone.device.until((frame) => frame.type === "requests_end" && frame.requestId === "rq-1")).frame).toMatchObject({ more: false });
    phone.device.send({ type: "request_evidence_get", requestId: "rq-2", id: card.id, part: "item" });
    expect((await phone.device.until((frame) => frame.type === "request_evidence")).frame).toMatchObject({ requestId: "rq-2", n: 0, last: true });
    phone.device.close();
  });

  it("is answered from any of the person's devices, a web device too: the first closes it, with the to-do, and the other is told closed after the new card", async () => {
    const { ben, phone, card } = await opened();
    const web = await connect(ben.name, modes, "browser");
    await web.open(0, CAPS_MINOR, "test/1.0", SPEAKS);
    expect(cardsOf(web)).toEqual([card]);
    web.send({ type: "request_act", opId: "op-1", id: card.id, act: "todo" });
    phone.device.send({ type: "request_act", opId: "op-2", id: card.id, act: "not_now" });
    expect((await web.until((frame) => frame.type === "request_result")).frame).toEqual({ type: "request_result", opId: "op-1", ok: true });
    expect((await phone.device.until((frame) => frame.type === "request_result")).frame).toMatchObject({ opId: "op-2", code: "closed" });
    for (const device of [web, phone.device]) {
      expect(cardsOf(device).at(-1)).toMatchObject({ id: card.id, state: "answered", linked: "todo", answer: { did: "on_it", state: "sending" } });
      const list = framesOf(device).findLast((frame) => frame.type === "todos");
      expect(list?.type === "todos" ? list.items.filter((item) => item.request === card.id) : []).toMatchObject([{ title: "A contact's request" }]);
    }
    const types = framesOf(phone.device).map((frame) => frame.type);
    expect(types.lastIndexOf("request_card")).toBeLessThan(types.indexOf("request_result"));
    web.close();
    phone.device.close();
  });

  it("holds back no other frame of its connection while the contact is looked up, and takes no second act on the card meanwhile", async () => {
    const { phone, card } = await opened();
    const refusal = PeersOutbox.prototype.refusal;
    let goOn = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    vi.spyOn(PeersOutbox.prototype, "refusal").mockImplementation(async function (this: PeersOutbox, to) {
      await gate;
      return refusal.call(this, to);
    });
    const { device } = phone;
    const resultOf = async (opId: string): Promise<ServerFrame> =>
      (await device.until((frame) => frame.type === "request_result" && frame.opId === opId)).frame;
    device.send({ type: "request_act", opId: "op-1", id: card.id, act: "todo" });
    device.send({ type: "requests_get", requestId: "rq-1", limit: 10 });
    await device.until((frame) => frame.type === "requests_end" && frame.requestId === "rq-1");
    device.send({ type: "request_act", opId: "op-2", id: card.id, act: "not_now" });
    expect(await resultOf("op-2")).toMatchObject({ code: "busy" });
    expect(framesOf(device)).not.toContainEqual(expect.objectContaining({ type: "request_result", opId: "op-1" }));
    goOn();
    expect(await resultOf("op-1")).toMatchObject({ ok: true });
    expect(cardsOf(device).at(-1)).toMatchObject({ state: "answered", linked: "todo" });
    device.close();
  });

  it("makes a reminder with the card's id, and its answer reaches the other person's Sylo", async () => {
    const { ana, ben, phone, card } = await opened();
    const hers = await online(ana, SPEAKS);
    await pin(hers, ana, ben);
    const at = Date.now() + 86_400_000;
    phone.device.send({ type: "request_act", opId: "op-1", id: card.id, act: "remind", at, zone: "Europe/London" });
    expect((await phone.device.until((frame) => frame.type === "request_result")).frame).toMatchObject({ ok: true });
    const list = framesOf(phone.device).findLast((frame) => frame.type === "reminders");
    expect(list).toMatchObject({ reminders: [{ at, zone: "Europe/London", text: "A contact's request", request: card.id }] });
    expect(cardsOf(phone.device).at(-1)).toMatchObject({ linked: "reminder" });
    phone.device.send(ben.peersIntent(phone.activationKey));
    await vi.waitFor(async () => expect(await rows(ana, "SELECT * FROM peer_items")).toHaveLength(1), WAIT);
    await vi.waitFor(() => expect(cardsOf(phone.device).at(-1)).toMatchObject({ answer: { did: "on_it", state: "sent" } }), WAIT);
    hers.device.close();
    phone.device.close();
  });

  it("goes with its record when the contact is forgotten, from a full device alone, and the to-do made from it keeps its words", async () => {
    const { ana, ben, phone, card } = await opened();
    phone.device.send({ type: "request_act", opId: "op-1", id: card.id, act: "todo" });
    await phone.device.until((frame) => frame.type === "request_result");
    const web = await connect(ben.name, modes, "browser");
    await web.open(0, CAPS_MINOR, "test/1.0", SPEAKS);
    const forget = { type: "contacts_set", requestId: "rq-f", list: "contacts", op: "remove", account: ana.id, forget: true } as const;
    web.send(forget);
    expect((await web.until((frame) => frame.type === "error")).frame).toMatchObject({ code: "invalid_frame" });
    expect(await rows(ben, "SELECT id FROM people_items")).toHaveLength(1);
    phone.device.send(forget);
    for (const device of [phone.device, web]) {
      expect((await device.until((frame) => frame.type === "request_gone")).frame).toEqual({ type: "request_gone", ids: [card.id] });
    }
    expect(await rows(ben, "SELECT id FROM people_items")).toEqual([]);
    await vi.waitFor(() => {
      const list = framesOf(web).findLast((frame) => frame.type === "todos");
      const made = list?.type === "todos" ? list.items.filter((item) => item.title === "A contact's request") : [];
      expect(made).toHaveLength(1);
      expect(made[0]).not.toHaveProperty("request");
    }, WAIT);
    web.close();
    phone.device.close();
  });
});

describe.skipIf(testBuild() === undefined)("another person's words", { timeout: 120_000 }, () => {
  it("would be found in a request's body of any kind", async () => {
    const heard = new Heard();
    await world(1, undefined, heard.listen);
    const [url, body] = [`${TEST_BACKEND_URL}/nowhere`, `{"text":"${WORDS}"}`];
    const asBytes = new TextEncoder().encode(body);
    await fetch(url, { method: "POST", body });
    await fetch(url, { method: "POST", body: asBytes });
    await fetch(new Request(url, { method: "POST", body: asBytes }));
    const texts = await heard.texts();
    const own = texts.filter((text) => text.split("\n")[1] === url);
    expect(own.map((text) => carries(text, "zanzibarquoll"))).toEqual([true, true, true]);
    // The Sylos of the tests before may still send an alert here: whatever else goes, wherever it goes, holds none of the words.
    expect(texts.filter((text) => !own.includes(text) && carries(text, "zanzibarquoll"))).toEqual([]);
  });

  it("are in the sealed record and the card alone, through every button and state: in no model input, other record, stored row, log line or request", async () => {
    const marker = "zanzibarquoll";
    const inputs: string[] = [];
    const scripted = scriptedModel([]);
    model.streamFn = (each, context, options) => {
      inputs.push(JSON.stringify(context));
      return scripted.streamFn(each, context, options);
    };
    // Ben's account is one whose turns are traced (`opened`).
    Object.assign(globalThis, { debugTeamRecipient: traceRecipient() });
    const sealed = readsSealed();
    const lines: string[] = [];
    const heard = new Heard();
    // Nothing on the wire has the person's Sylo ask for something yet: its outbox is taken as it runs.
    const tend = PeersOutbox.prototype.tend;
    let outbox: PeersOutbox | undefined;
    vi.spyOn(PeersOutbox.prototype, "tend").mockImplementation(function (this: PeersOutbox, now) {
      outbox ??= this;
      return tend.call(this, now);
    });
    for (const name of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }

    const { ana, ben, phone, card } = await opened(heard.listen);
    let { device } = phone;
    let web = await connect(ben.name, modes, "browser");
    await web.open(0, CAPS_MINOR, "test/1.0", SPEAKS);
    const devices = [device, web];
    const act = async (
      id: string,
      what: { readonly act: "todo" | "remind" | "reply" | "not_now"; readonly at?: number; readonly zone?: string; readonly text?: string },
    ) => {
      const opId = nextRequest();
      device.send({ type: "request_act", opId, id, ...what });
      return (await device.until((frame) => frame.type === "request_result" && frame.opId === opId)).frame;
    };
    const replies = (): number => framesOf(device).filter((frame) => frame.type === "message" && frame.from === "sylo").length;
    const turn = async (text: string, meanwhile?: () => Promise<void>): Promise<void> => {
      const before = replies();
      device.send({ type: "send", clientMessageId: nextRequest(), text });
      await meanwhile?.();
      await vi.waitFor(() => expect(replies()).toBeGreaterThan(before), WAIT);
    };
    const next = async (kind: "request" | "ask", life?: number): Promise<{ readonly id: string; readonly item: Uint8Array }> => {
      const held = new Set(cardsOf(device).map((each) => each.id));
      const item = await sends(ana, ben, `Tell me of the ${marker} again`, kind, life);
      await open(phone, ben);
      const id = await vi.waitFor(() => {
        const found = cardsOf(device).find((each) => !held.has(each.id))?.id;
        expect(found).toBeDefined();
        return found as string;
      }, WAIT);
      return { id, item };
    };

    await turn("What is waiting for me?");
    expect(await act(card.id, { act: "todo" })).toMatchObject({ ok: true });
    const soon = await next("request");
    expect(await act(soon.id, { act: "remind", at: Date.now() + 1500, zone: "UTC" })).toMatchObject({ ok: true });
    expect(await act((await next("ask")).id, { act: "reply", text: "I will look" })).toMatchObject({ ok: true });
    expect(await act((await next("ask")).id, { act: "not_now" })).toMatchObject({ ok: true });
    const back = await next("request");
    await puts(ana, ben, { kind: "withdraw", members: { re: back.item } });
    await open(phone, ben);
    await vi.waitFor(() => expect(latest(device, back.id)).toMatchObject({ state: "withdrawn" }), WAIT);
    // An ask of the person's own, and the words that answer it.
    const kept = await runInDurableObject(stubOf(ben.name), () => outbox?.keep({ kind: "ask", to: ana.account, text: "What did you see?", after: 0 }));
    const own = kept?.ok === true ? kept.record : "";
    const [row] = await rows(ben, `SELECT item FROM peer_cards WHERE record = '${own}'`);
    await puts(ana, ben, { kind: "answer", members: { re: new Uint8Array(row?.item as ArrayBuffer), text: `It was the ${marker}` } });
    await open(phone, ben);
    await vi.waitFor(() => expect(framesOf(device)).toContainEqual({ type: "request_answer", id: own, text: `It was the ${marker}` }), WAIT);
    const brief = await next("ask", 6000);
    await vi.waitFor(() => {
      device.send({ type: "requests_get", requestId: nextRequest(), limit: 10 });
      expect(latest(device, brief.id)).toMatchObject({ state: "expired" });
    }, 2 * WAIT);
    const last = await next("ask");
    // The reminder fires, and Sylo speaks after it.
    await vi.waitFor(
      () => expect(framesOf(device).some((frame) => frame.type === "message" && frame.text === "Reminder: A contact's request")).toBe(true),
      15_000,
    );
    await turn("What did I miss?");
    // Blocked: what is open closes, with its words still on the card.
    device.send({ type: "contacts_set", requestId: nextRequest(), list: "blocked", op: "add", account: ana.id });
    await vi.waitFor(() => expect(latest(device, last.id)).toMatchObject({ state: "closed" }), WAIT);
    await turn("And now?");
    expect(carries(await stored(ben), marker)).toBe(false);
    // The Sylo starts again: what the person says before it holds a key waits sealed, and is answered once it does.
    await abortAllDurableObjects();
    device = await connect(ben.name, modes);
    web = await connect(ben.name, modes, "browser");
    devices.push(device, web);
    await web.open(0, CAPS_MINOR, "test/1.0", SPEAKS);
    const welcome = (await device.open(0, CAPS_MINOR, "test/1.0", SPEAKS)).find((frame) => frame.type === "welcome");
    await turn("Are you there?", async () => {
      await vi.waitFor(() => expect(sealed.some((each) => each.as === "to wait" && each.text.includes("Are you there?"))).toBe(true), WAIT);
      const { id: _id, ...session } = ben.person.session((welcome?.type === "welcome" ? welcome.activationKey : undefined) ?? "");
      device.send(session);
    });
    for (const each of [device, web]) {
      await vi.waitFor(() => expect(cardsOf(each).map((one) => one.id)).toContain(card.id), WAIT);
    }
    // Forgotten: every record goes, and the devices are told by its id alone.
    device.send({ type: "contacts_set", requestId: nextRequest(), list: "contacts", op: "remove", account: ana.id, forget: true });
    for (const each of [device, web]) {
      await vi.waitFor(() => expect(framesOf(each).filter((frame) => frame.type === "request_gone")).not.toEqual([]), WAIT);
    }
    expect(await rows(ben, "SELECT id FROM people_items")).toEqual([]);
    await turn("Is anything left?");

    expect(inputs.length).toBeGreaterThanOrEqual(4);
    expect(inputs.filter((input) => carries(input, marker))).toEqual([]);
    expect([...new Set(sealed.filter(({ text }) => carries(text, marker)).map((each) => each.as))]).toEqual(["peer-item"]);
    const ways = new Set(sealed.map((each) => each.as));
    expect(["message", "to wait", "trace"].filter((each) => !ways.has(each))).toEqual([]);
    expect(carries(await stored(ben), marker)).toBe(false);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter((line) => carries(line, marker) || line.includes(card.id) || line.includes(ana.id))).toEqual([]);
    const asked = await heard.texts(true);
    expect(asked.some((request) => !request.startsWith("GET"))).toBe(true);
    expect(asked.filter((request) => carries(request, marker))).toEqual([]);
    for (const each of devices) {
      const [shown, elsewhere] = [true, false].map((words) =>
        framesOf(each).filter((frame) => (frame.type === "request_card" || frame.type === "request_answer") === words),
      );
      expect(new Set(shown?.filter((frame) => carries(JSON.stringify(frame), marker)).map((frame) => frame.type))).toEqual(
        new Set(["request_card", "request_answer"]),
      );
      expect(elsewhere?.filter((frame) => carries(JSON.stringify(frame), marker))).toEqual([]);
      each.close();
    }
  });
});
