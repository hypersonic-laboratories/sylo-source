// The pure parts of reaching a Sylo on the person's computer: what a `welcome` leads to by the device's own chain (client protocol, rule 946),
// the mailbox's marks (rules 953 and 954), the newest ticket moved only forward (crypto objects rule 269), which routes go to the computer
// (rule 956), and the words a device shows (rules 951, 954 and 956).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { HomeBackProgressFrame } from "@sylo/protocol/client/home";
import type { Pending } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import type { SocketLike } from "../chat/connection.ts";
import { memoryStore } from "../platform/device-store.ts";
import { diskFullWords, homeStateLine, waitingLine } from "./copy.ts";
import type { HomeDevice } from "./device.ts";
import { Mailbox } from "./mailbox.ts";
import { homeRecordTarget, isDiskFull, isHomeRoute, WRITES_HELD_MS } from "./records.ts";
import { TicketShelf } from "./tickets.ts";
import { HomeReach } from "./transport.ts";
import { judgeWelcome } from "./where.ts";

const MAC = new Uint8Array(16).fill(1);
const OTHER = new Uint8Array(16).fill(2);
const home = (device: Uint8Array) => ({ device: encodeBase64url(device), state: "online" as const, since: 1 });

function pending(id: string, extra: Partial<{ attachments: [] }> = {}): Pending {
  return { frame: { type: "send", clientMessageId: id, text: "hi", ...extra } as Pending["frame"], text: "hi" };
}

describe("where the Sylo lives (rule 946)", () => {
  it("speaks to the cloud's Sylo only while the chain names no home", () => {
    expect(judgeWelcome(null, { activationKey: "AAAA" })).toEqual({ kind: "direct" });
    expect(judgeWelcome(null, { home: home(MAC) })).toEqual({ kind: "refused", reason: "not_pinned" });
  });

  it("refuses a Sylo in the clear, and a relay naming another computer, while the chain names a home", () => {
    expect(judgeWelcome(MAC, { activationKey: "AAAA" })).toEqual({ kind: "refused", reason: "home_only" });
    expect(judgeWelcome(MAC, {})).toEqual({ kind: "refused", reason: "home_only" });
    expect(judgeWelcome(MAC, { home: home(OTHER) })).toEqual({ kind: "refused", reason: "other_home" });
    expect(judgeWelcome(MAC, { home: home(MAC) })).toEqual({ kind: "channel", home: home(MAC) });
  });
});

describe("the mailbox (rules 953 and 954)", () => {
  it("leaves plain messages once: held clears the outbox, delivered the waiting line", () => {
    const mailbox = new Mailbox();
    const queue = [pending("m-1"), pending("m-2", { attachments: [] })];
    // a message with attachments waits in the outbox whole
    expect(mailbox.outbox(queue).map(({ frame }) => frame.clientMessageId)).toEqual(["m-1"]);
    mailbox.put("m-1");
    expect(mailbox.outbox(queue)).toEqual([]);
    mailbox.held("m-1");
    expect(mailbox.waiting).toEqual(["m-1"]);
    mailbox.delivered("m-1");
    expect(mailbox.waiting).toEqual([]);
    // a late held after delivered doesn't bring the waiting line back
    mailbox.held("m-1");
    expect(mailbox.waiting).toEqual([]);
  });

  it("puts again what a connection left unanswered, never what was refused, and forgets what was acknowledged", () => {
    const mailbox = new Mailbox();
    const queue = [pending("m-1"), pending("m-2")];
    mailbox.put("m-1");
    mailbox.refused("m-2", "mailbox_full");
    mailbox.unanswered();
    expect(mailbox.outbox(queue).map(({ frame }) => frame.clientMessageId)).toEqual(["m-1"]);
    expect(mailbox.refusals).toEqual(new Map([["m-2", "mailbox_full"]]));
    mailbox.settle([pending("m-1")]);
    expect(mailbox.refusals).toEqual(new Map());
  });
});

describe("the newest ticket (crypto objects rule 269)", () => {
  it("moves only forward, and outlives the launch in the device's store", async () => {
    const store = memoryStore();
    const shelf = new TicketShelf(store);
    expect(await shelf.load("acct")).toBeUndefined();
    shelf.take("acct", { at: 200, id: new Uint8Array(32).fill(2) });
    shelf.take("acct", { at: 100, id: new Uint8Array(32).fill(1) });
    expect(shelf.held("acct")?.at).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const again = new TicketShelf(store);
    expect(await again.load("acct")).toEqual({ at: 200, id: new Uint8Array(32).fill(2) });
  });
});

describe("records at the computer (rule 956)", () => {
  it("sends rule 956's routes of every scope but the vault to the computer", () => {
    expect(isHomeRoute("GET", "/v1/records/conversation/message/m-1")).toBe(true);
    expect(isHomeRoute("GET", "/v1/records/connectors/connection?limit=100")).toBe(true);
    expect(isHomeRoute("POST", "/v1/changesets")).toBe(true);
    expect(isHomeRoute("PUT", "/v1/blobs/b-1")).toBe(true);
    expect(isHomeRoute("GET", "/v1/epochs")).toBe(true);
    expect(isHomeRoute("GET", "/v1/usage")).toBe(true);
    expect(isHomeRoute("GET", "/v1/records/vault/login")).toBe(false);
    expect(isHomeRoute("GET", "/v1/devices")).toBe(false);
    expect(isHomeRoute("GET", "/v1/bundle")).toBe(false);
  });

  it("knows the computer's disk_full by its status and code", () => {
    const body = new TextEncoder().encode('{"error":"disk_full"}');
    expect(isDiskFull({ status: 507, body })).toBe(true);
    expect(isDiskFull({ status: 507, body: new TextEncoder().encode('{"error":"other"}') })).toBe(false);
    expect(isDiskFull({ status: 500, body })).toBe(false);
  });
});

describe("the words", () => {
  it("say where the Sylo is when the computer isn't online, and nothing when it is", () => {
    expect(homeStateLine("online", "Hamed's Mac")).toBeUndefined();
    expect(homeStateLine("asleep", "the Mac mini")).toBe("the Mac mini is asleep. Your Sylo answers when it wakes.");
    expect(waitingLine("the Mac mini")).toBe("Waiting for the Mac mini");
    expect(diskFullWords("the Mac mini")).toEqual({
      message: "Your Sylo couldn't save this: the Mac mini is almost out of space.",
      hint: "Free up some space on the Mac mini, then try again.",
    });
  });
});

describe("the cloud's steps of a move back (rule 997)", () => {
  it("are kept as the cloud tells them, and change the view only when they change", () => {
    const reach = new HomeReach({ device: () => undefined, tickets: new TicketShelf(), pending: () => [], minor: 273, newId: () => "id" });
    let changes = 0;
    reach.subscribe(() => {
      changes += 1;
    });
    const told: HomeBackProgressFrame = { type: "home_back_progress", stage: "putting_back", at: 1, taken: "move", left: 312, aside: 0, asked: ["files"] };
    reach.tellSteps(told);
    reach.tellSteps({ ...told, asked: ["files"] });
    expect(changes).toBe(1);
    expect(reach.view.steps).toEqual({ stage: "putting_back", at: 1, taken: "move", left: 312, aside: 0, asked: ["files"] });
    reach.tellSteps({ type: "home_back_progress", stage: "done", at: 1, taken: "move", left: 0, aside: 0 });
    expect([changes, reach.view.steps?.stage]).toEqual([2, "done"]);
  });

  it("hold this device's own changesets of the Sylo's scopes while the cloud imports or puts back, and let them go once it is done", async () => {
    const clock = { now: 1_000_000 };
    const reach = new HomeReach({
      device: () => undefined,
      tickets: new TicketShelf(),
      pending: () => [],
      minor: 273,
      newId: () => "id",
      now: () => clock.now,
    });
    const sent: string[] = [];
    const target = homeRecordTarget(
      {
        origin: "https://api.example.com",
        backendToken: async () => "t",
        fetch: async (url, init) => {
          sent.push(`${init?.method ?? "GET"} ${url}`);
          return new Response("{}", { status: 200 });
        },
      },
      reach.records,
    );
    const changeset = (scope: string) => ({
      method: "POST",
      body: JSON.stringify({ id: "AAAAAAAAAAAAAAAAAAAAAA", changes: [{ op: "put", scope, kind: "device" }] }),
    });
    const answers = async () =>
      Promise.all([
        target.fetch?.("https://api.example.com/v1/changesets", changeset("core")),
        target.fetch?.("https://api.example.com/v1/changesets", changeset("vault")),
        target.fetch?.("https://api.example.com/v1/records/core/device", { method: "GET" }),
      ]).then((all) => Promise.all(all.map(async (answer) => `${answer?.status} ${await answer?.text()}`)));
    const held = ['409 {"error":"putting_back"}', "200 {}", "200 {}"];
    const free = ["200 {}", "200 {}", "200 {}"];
    for (const stage of ["importing", "putting_back"] as const) {
      reach.tellSteps({ type: "home_back_progress", stage, at: 1, ...(stage === "importing" ? {} : { taken: "move", left: 3, aside: 0 }) });
      expect(reach.records.writesHeld).toBe(true);
      // Never sent: answered as a refusal the writer keeps its write for. The vault, which no move puts back, and every read go on.
      expect(await answers()).toEqual(held);
      expect(sent.splice(0)).toEqual(["POST https://api.example.com/v1/changesets", "GET https://api.example.com/v1/records/core/device"]);
    }
    reach.tellSteps({ type: "home_back_progress", stage: "done", at: 1, taken: "move", left: 0, aside: 1 });
    expect(await answers()).toEqual(free);
    sent.splice(0);
    // A changeset whose body isn't its JSON text is held unread, on purpose: no stream is spent, and it is kept to send again.
    reach.tellSteps({ type: "home_back_progress", stage: "putting_back", at: 2, taken: "move", left: 1, aside: 0 });
    const routed = target.fetch ?? (() => Promise.reject(new Error("no fetch")));
    const streamed = await routed("https://api.example.com/v1/changesets", { method: "POST", body: new Uint8Array([123, 125]) });
    expect([streamed.status, sent]).toEqual([409, []]);
  });

  it("hold no write while the cloud waits on a device or tries again by itself, nor past two minutes without its word, nor past its connection", async () => {
    const clock = { now: 1_000_000 };
    const reach = new HomeReach({
      device: () => undefined,
      tickets: new TicketShelf(),
      pending: () => [],
      minor: 273,
      newId: () => "id",
      now: () => clock.now,
    });
    const putting = { type: "home_back_progress", stage: "putting_back", at: 1, taken: "move", left: 3, aside: 0 } as const;
    reach.tellSteps({ ...putting, asked: ["files"] });
    expect(reach.records.writesHeld).toBe(false);
    reach.tellSteps({ ...putting, retrying: true });
    expect(reach.records.writesHeld).toBe(false);
    reach.tellSteps({ type: "home_back_progress", stage: "importing", at: 1, retrying: true });
    expect(reach.records.writesHeld).toBe(false);
    // At work: held, each word holding two minutes from when it came.
    reach.tellSteps(putting);
    clock.now += WRITES_HELD_MS - 1;
    expect(reach.records.writesHeld).toBe(true);
    reach.tellSteps({ ...putting, left: 2 });
    clock.now += WRITES_HELD_MS - 1;
    expect(reach.records.writesHeld).toBe(true);
    clock.now += 1;
    expect(reach.records.writesHeld).toBe(false);
    // The connection that told it ends: nothing is held until the next one's sync says so again.
    const socket = new RawSocket();
    reach.wrap(() => socket)("wss://edge.example.com/connect", []);
    socket.says({ type: "welcome", minor: 273, latestSeq: 0, serverMinor: 273 });
    socket.says(putting);
    expect(reach.records.writesHeld).toBe(true);
    socket.onclose?.({ code: 1006 });
    expect(reach.records.writesHeld).toBe(false);
    // A connection's welcome drops a hold an earlier one told: a cloud still putting back says so again in its sync.
    reach.tellSteps(putting);
    reach.welcomed();
    expect(reach.records.writesHeld).toBe(false);
  });
});

/** A socket to the cloud as the reach wraps it, which a test speaks for. */
class RawSocket implements SocketLike {
  readyState = 1;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(): void {}
  close(): void {}
  /** The server says `frame`, as it writes it for this build. */
  says(frame: ServerFrame): void {
    this.onmessage?.({ data: encodeServerFrame(frame, OWN_SPEECH) });
  }
}

describe("a move back's steps and word held from before (rule 997)", () => {
  const Whole: HomeBackProgressFrame = { type: "home_back_progress", stage: "done", at: 1, taken: "move", left: 0, aside: 0 };
  const Welcome: ServerFrame = { type: "welcome", minor: 273, latestSeq: 0, serverMinor: 273 };

  it("are dropped at a new connection's welcome, and only what it tells again stands", () => {
    const reach = new HomeReach({ device: () => undefined, tickets: new TicketShelf(), pending: () => [], minor: 273, newId: () => "id" });
    const first = new RawSocket();
    reach.wrap(() => first)("wss://edge.example.com/connect", []);
    first.says(Welcome);
    first.says(Whole);
    first.says({ type: "home_back", from: 1, at: 2, package: "BQUFBQUFBQUFBQUFBQUFBQ", left: 0, aside: 0 });
    expect([reach.view.steps?.stage, reach.view.back?.at]).toEqual(["done", 2]);
    // Moved home and back again: the new hold's connection says hello, and until it tells its own steps, none of the last move's stand.
    const next = new RawSocket();
    reach.wrap(() => next)("wss://edge.example.com/connect", []);
    next.says(Welcome);
    expect([reach.view.steps, reach.view.back]).toEqual([undefined, undefined]);
    next.says({ type: "home_back_progress", stage: "importing", at: 9 });
    expect(reach.view.steps).toEqual({ stage: "importing", at: 9 });
  });

  it("are dropped while the chain names a home: they were an earlier move's", () => {
    let pinned: Uint8Array | null = null;
    const device = { kind: "full", pinnedHome: () => pinned } as unknown as HomeDevice;
    const reach = new HomeReach({ device: () => device, tickets: new TicketShelf(), pending: () => [], minor: 273, newId: () => "id" });
    reach.tellSteps(Whole);
    reach.tellBack({ from: 1, at: 2, package: "BQUFBQUFBQUFBQUFBQUFBQ", left: 0, aside: 0 });
    expect(reach.view.steps?.stage).toBe("done");
    pinned = MAC;
    reach.told({ state: "online", since: 3 });
    expect([reach.view.where, reach.view.steps, reach.view.back]).toEqual(["home", undefined, undefined]);
  });
});
