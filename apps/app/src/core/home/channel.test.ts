// The app's home channel client end to end against the real crypto core: where the Sylo lives read from the phone's own chain, the relay's
// welcome and its ticket checked, a channel opened as the initiator and proved with the phone's background key, the client protocol inside
// it, the mailbox while the computer is away, records through the channel, and the refusals: a Sylo in the clear where the chain names a
// home, a ticket of another device, of another account or past its time, and a relay that says this app must be updated.
import type { TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { HOME_COMPANION_MINOR } from "@sylo/protocol/client/home";
import { ChatSession } from "@sylo/protocol/client/session";
import { encodeDataPart } from "@sylo/protocol/data-plane";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, type ConnectionStatus } from "../chat/connection.ts";
import { ChatStore, CLIENT_NAME } from "../chat/store.ts";
import { devicesRoutes } from "../devices/backend.ts";
import { approverBackend } from "../pairing/backend.ts";
import type { HomeDevice } from "./device.ts";
import { homeRecordTarget, routeRecordsThrough } from "./records.ts";
import { chat, connections, stopChats } from "./test-chat.ts";
import { companionOf, FakeRelay, HomeWorld, ok } from "./test-home.ts";
import { TicketShelf } from "./tickets.ts";
import { HomeReach } from "./transport.ts";

const HOUR = 3_600_000;

afterEach(stopChats);

/** Sends `text` as the person does: the session's step applied through the connection. */
function send(opened: ReturnType<typeof chat>, text: string): string {
  const step = opened.session.send(text);
  const pending = opened.session.pending.at(-1);
  if (pending === undefined) {
    throw new Error("nothing pending");
  }
  opened.connection.apply(step);
  return pending.frame.clientMessageId;
}

/** Byte for byte: `toEqual` walks a large array an element at a time, about four seconds for 2.5 MB, which put the test past its limit on slower runners. */
function sameBytes(got: Uint8Array | undefined, want: Uint8Array): boolean {
  return got !== undefined && got.length === want.length && got.every((byte, index) => byte === want[index]);
}

describe("where the Sylo lives", { timeout: 20_000 }, () => {
  it("refuses a Sylo answering in the clear while the phone's head names a home, and sends it nothing but its hello", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.plain = encodeBase64url(world.checker.createActivation().keyObject);
    const opened = chat(world, relay);
    send(opened, "are you there?");
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "home_only" }));
    await vi.waitFor(() => expect(opened.statuses.at(-1)?.kind).toBe("retrying"));
    // no session, no message: the cloud that offers its own activation is not the person's Sylo (rule 946)
    expect(relay.last.sent.map((frame) => frame.type)).toEqual(["hello"]);
    expect(relay.last.closedWith).toBe(1000);
    expect(opened.session.isOpen).toBe(false);
    expect(opened.session.pending.map(({ text }) => text)).toEqual(["are you there?"]);
  });

  it("refuses a relay that names another computer than the head's", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.homeDevice = world.other.info().id;
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "other_home" }));
    expect(relay.last.sent.map((frame) => frame.type)).toEqual(["hello"]);
  });

  it("follows the chain, not the server: a relay where the phone's head names no home reads newer heads first, then opens a channel", async () => {
    const world = await HomeWorld.make({ home: false });
    const relay = new FakeRelay(world);
    // the computer took the Sylo in after the phone last read the chain: the backend serves the head that says so
    world.served = [world.homeOn(world.mac)];
    world.heads.pop();
    relay.ticket = world.ticket();
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(relay.sockets.length).toBe(2), { timeout: 5000 });
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    expect(opened.reach.view.where).toBe("home");
    expect(relay.proven).toEqual([encodeBase64url(world.phone.id)]);
    // a full device's inner hello carries no grant
    expect(relay.helloGrants).toEqual([undefined]);
  });
});

describe("a cloud socket open when the Sylo moves to the computer (rule 946; F10)", { timeout: 20_000 }, () => {
  /** The phone connected to its Sylo in the cloud, its session sent; the frames that socket carried so far. */
  async function inTheCloud(device?: (world: HomeWorld) => HomeDevice) {
    const world = await HomeWorld.make({ home: false });
    const relay = new FakeRelay(world);
    relay.plain = encodeBase64url(world.checker.createActivation().keyObject);
    const opened = chat(world, relay, device === undefined ? {} : { device: device(world) });
    opened.connection.start();
    await vi.waitFor(() => expect(relay.last.sent.map((frame) => frame.type).slice(0, 2)).toEqual(["hello", "session"]));
    const cloud = relay.last;
    return { world, relay, opened, cloud };
  }

  /** The computer took the Sylo in, and the phone pinned the head that says so, read anywhere in the app; the relay answers from now on. */
  async function movedHome(world: HomeWorld, relay: FakeRelay): Promise<void> {
    relay.plain = undefined;
    world.homeOn(world.mac);
    relay.ticket = world.ticket();
    expect(await world.phone.adoptChain(world.heads)).toBe(true);
  }

  it("closes the moment the phone's chain names a home, and the next socket opens a channel to the computer", async () => {
    const { world, relay, opened, cloud } = await inTheCloud();
    await movedHome(world, relay);
    // At once, before anything else is sent: a server that kept the socket open gets nothing more of the person's.
    expect(cloud.closedWith).toBe(1000);
    const carried = cloud.sent.length;
    send(opened, "now at home");
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true), { timeout: 5000 });
    expect(relay.sockets.length).toBe(2);
    expect(cloud.sent.length).toBe(carried);
    expect(opened.reach.view.where).toBe("home");
    expect(relay.proven).toEqual([encodeBase64url(world.phone.id)]);
    await vi.waitFor(() => expect(relay.inner).toContain("send"));
  });

  it("sends nothing more over it once the chain names a home, even where nothing told the socket the chain moved", async () => {
    // A device that can't tell when it pins other heads: the socket finds out at its next frame either way.
    const { world, relay, opened, cloud } = await inTheCloud((each) => {
      const { onPinned: _, ...untold } = each.homeDevice();
      return untold;
    });
    await movedHome(world, relay);
    expect(cloud.closedWith).toBeUndefined();
    const carried = cloud.sent.length;
    send(opened, "not for the cloud");
    expect(cloud.sent.length).toBe(carried);
    expect(cloud.closedWith).toBe(1000);
    // The message waited in the outbox and goes to the computer through the next socket's channel.
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true), { timeout: 5000 });
    expect(relay.sockets.length).toBe(2);
    await vi.waitFor(() => expect(relay.inner).toContain("send"));
    await vi.waitFor(() => expect(opened.session.pending).toEqual([]));
  });
});

describe("the ticket", { timeout: 20_000 }, () => {
  it.each([
    ["another device's", (world: HomeWorld) => world.ticket({ by: world.other }), "wrong_device"],
    ["one past its time", (world: HomeWorld) => world.ticket({ at: world.now - 13 * HOUR, exp: world.now - HOUR }), "expired"],
    ["another account's", (world: HomeWorld) => world.ticket({ account: new Uint8Array(32).fill(7) }), "wrong_account"],
  ])("refuses %s, and opens no channel under it", async (_name, make, code) => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.ticket = make(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "ticket", code }));
    expect(relay.last.sent.map((frame) => frame.type)).toEqual(["hello"]);
  });

  it("takes no ticket older than one it took before", async () => {
    const world = await HomeWorld.make();
    const tickets = new TicketShelf();
    const newer = world.ticket();
    tickets.take(encodeBase64url(world.account), { at: world.now - 1000, id: world.ticketId(newer) });
    const relay = new FakeRelay(world);
    relay.ticket = world.ticket({ at: world.now - 2 * HOUR });
    const opened = chat(world, relay, { tickets });
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "ticket", code: "old_ticket" }));
  });
});

describe("the channel", { timeout: 20_000 }, () => {
  it("opens through the relay, proves the phone first, and carries the client protocol unchanged", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    expect(opened.reach.view).toMatchObject({ where: "home", device: encodeBase64url(world.mac.info().id), state: "online", channel: "open" });
    // the runtime verified the proof against the chain: this phone opened the channel
    expect(relay.proven).toEqual([encodeBase64url(world.phone.id)]);
    const id = send(opened, "hello from the phone");
    await vi.waitFor(() => expect(opened.session.pending).toEqual([]));
    expect(relay.inner).toEqual(expect.arrayContaining(["hello", "session", "send"]));
    expect(id).toBe("msg-1");
    // the relay carried only the channel's frames: the session and the message went inside it
    expect(new Set(relay.last.sent.map((frame) => frame.type))).toEqual(new Set(["hello", "channel_open", "channel_data"]));
  });

  it("keeps a large write to the relay's share of a channel, whole and in order, rather than have the channel closed (home spec, rule 33)", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    const carried = () => relay.last.sent.reduce((bytes, frame) => bytes + (frame.type === "channel_data" ? (decodeBase64url(frame.data)?.length ?? 0) : 0), 0);
    const before = carried();
    const blob = new Uint8Array(2_500_000).map((_, index) => index % 251);
    const started = Date.now();
    const writing = opened.reach.records.request({ method: "PUT", target: "/v1/blobs/part-2", body: blob, proof: new Uint8Array(64).fill(5) });
    // Two and a half megabytes asked for at once: what has gone is what the relay's bucket holds by now, a megabyte and what the time since has refilled it with.
    expect(carried() - before).toBeLessThan(1024 * 1024 * (1 + (Date.now() - started) / 1000));
    const written = await writing;
    expect(written.ok && written.status).toBe(200);
    expect(sameBytes(relay.records.get("/v1/blobs/part-2")?.body, blob)).toBe(true);
    expect(opened.reach.view).toMatchObject({ channel: "open" });
  });

  it("opens a new channel before the old one's 24 hours are up", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay, { channelLifetimeMs: 300 });
    opened.connection.start();
    await vi.waitFor(() => expect(relay.proven).toHaveLength(2), { timeout: 5000 });
    expect(relay.sockets[0]?.sent.at(-1)).toEqual({ type: "channel_close" });
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
  });

  it("closes the channel when the computer's Sylo names another activation than the ticket's (rule 950)", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.innerActivation = encodeBase64url(world.checker.createActivation().keyObject);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(relay.inner).toContain("hello"));
    await vi.waitFor(() => expect(opened.statuses.at(-1)?.kind).toBe("retrying"));
    expect(opened.session.isOpen).toBe(false);
    expect(relay.inner).not.toContain("session");
  });

  it("asks the relay to update when it says this app can't reach the computer (rule 957), and stops", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.updateNeeded = true;
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOutdated).toBe(true));
    await vi.waitFor(() => expect(opened.statuses.at(-1)?.kind).toBe("stopped"));
  });

  it("takes home_update_needed on a phone whose chain says the cloud only after newer heads didn't change that", async () => {
    const world = await HomeWorld.make({ home: false });
    const relay = new FakeRelay(world);
    relay.updateNeeded = true;
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOutdated).toBe(true));
  });
});

describe("while the computer is away", { timeout: 20_000 }, () => {
  it("leaves each message once at the relay, clears it from the outbox on mailbox_held and the waiting line on delivered", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.state = "asleep";
    const opened = chat(world, relay);
    const id = send(opened, "see you in the morning");
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.waiting).toEqual([id]));
    expect(relay.mailbox.map((put) => put.clientMessageId)).toEqual([id]);
    // held: no longer in the outbox of messages to leave at the relay, and not left again
    expect(opened.reach.mailbox.outbox(opened.session.pending)).toEqual([]);
    opened.reach.outboxChanged();
    expect(relay.mailbox).toHaveLength(1);
    // the relay connection waits for the computer: the connection doesn't give up on it
    expect(opened.reach.view).toMatchObject({ state: "asleep", channel: "none" });
    relay.deliver(id);
    await vi.waitFor(() => expect(opened.reach.view.waiting).toEqual([]));
    // the message stays in the session's queue until its ack comes through the next channel, which the computer deduplicates (rule 18)
    relay.setState("online");
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    await vi.waitFor(() => expect(opened.session.pending).toEqual([]));
  });

  it("leaves a message written while the computer is away at once", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.state = "offline";
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(relay.last.sent.map((frame) => frame.type)).toEqual(["hello"]));
    const id = send(opened, "later is fine");
    await vi.waitFor(() => expect(opened.reach.view.waiting).toEqual([id]));
  });

  it("leaves a reply to the words selected in a message as a reply to the message: a computer on an earlier build refuses the whole item for the rest", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.state = "asleep";
    const device = world.homeDevice();
    const left: string[] = [];
    const opened = chat(world, relay, {
      device: {
        ...device,
        mailboxPut: (id, frame, ticket) => {
          left.push(frame);
          return device.mailboxPut(id, frame, ticket);
        },
      },
    });
    const replyTo = { messageId: "m-1", quote: "for 8" };
    const clientMessageId = opened.newId();
    opened.session.send("> for 8\n\nmake it 9", { clientMessageId, replyTo: { ...replyTo, selected: "for 8" } });
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.waiting).toEqual([clientMessageId]));
    expect(left.map((frame) => (JSON.parse(frame) as { replyTo?: unknown }).replyTo)).toEqual([replyTo]);
    // the outbox keeps them, for a channel whose computer takes them
    expect(opened.session.pending.map(({ frame }) => frame)).toMatchObject([{ replyTo: { ...replyTo, selected: "for 8" } }]);
  });

  it("signs a one-turn intent for the ticket's activation: one turn, 12 hours, the least budget, naming its item, its keys sealed to that activation", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.state = "asleep";
    const opened = chat(world, relay);
    send(opened, "remind me about the dentist");
    opened.connection.start();
    await vi.waitFor(() => expect(relay.mailbox).toHaveLength(1));
    const [put] = relay.mailbox;
    const intent = ok(world.checker.decodeObject("intent", decodeBase64url(put?.intent ?? "") ?? new Uint8Array())).object;
    const activation = ok(world.checker.decodeObject("activation-key", world.runtime.keyObject)).id;
    expect(intent).toMatchObject({ kind: "session", ext: { "!one-turn": true }, reads: 1, nbf: world.now, exp: world.now + 12 * HOUR });
    expect(encodeBase64url(intent.aud as Uint8Array)).toBe(encodeBase64url(activation));
    // it names the item it came with, so the computer takes no other under it (crypto objects rule 289)
    const item = decodeBase64url(put?.item ?? "") ?? new Uint8Array();
    expect((intent.ext as TapeMap)["!item"]).toEqual(ok(world.checker.itemBinding({ item, id: put?.clientMessageId ?? "" })).binding);
    // a ticket that expired since leaves nothing at the relay: the message waits in the outbox
    const late = await HomeWorld.make();
    const lateRelay = new FakeRelay(late);
    lateRelay.state = "asleep";
    lateRelay.ticket = late.ticket({ at: late.now - 1000, exp: late.now + 1000 });
    const lateChat = chat(late, lateRelay);
    lateChat.connection.start();
    await vi.waitFor(() => expect(lateRelay.last.sent.map((frame) => frame.type)).toEqual(["hello"]));
    late.now += 2000;
    send(lateChat, "too late");
    expect(lateRelay.mailbox).toEqual([]);
    expect(lateChat.session.pending.map(({ text }) => text)).toEqual(["too late"]);
  });

  it("keeps a message the relay refused in the outbox, with the code, for the next channel", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.state = "asleep";
    relay.mailboxAnswer = { refused: "mailbox_full" };
    const opened = chat(world, relay);
    const id = send(opened, "one more");
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.refused.get(id)).toBe("mailbox_full"));
    expect(opened.session.pending.map(({ frame }) => frame.clientMessageId)).toEqual([id]);
    relay.setState("online");
    await vi.waitFor(() => expect(opened.session.pending).toEqual([]));
  });

  /** A chat whose first channel the computer ends `refused` once `when` holds of what the phone sent. */
  function chatRefusedOnce(world: HomeWorld, when: (frame: Parameters<FakeRelay["heard"]>[1]) => boolean) {
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    const original = relay.heard.bind(relay);
    const state = { refused: false, opens: 0 };
    relay.heard = (socket, frame) => {
      state.opens += frame.type === "channel_open" ? 1 : 0;
      if (when(frame) && !state.refused) {
        state.refused = true;
        relay.closeChannel(socket, "refused");
        return;
      }
      original(socket, frame);
    };
    return { relay, opened, state };
  }

  it("takes a handshake the computer couldn't open for a ticket it has started again since, and opens again with the newer one", async () => {
    const world = await HomeWorld.make();
    const { relay, opened, state } = chatRefusedOnce(world, (frame) => frame.type === "channel_open");
    opened.connection.start();
    await vi.waitFor(() => expect(state.refused).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.opens, "and not again on that ticket").toBe(1);
    expect(opened.reach.view.problem, "this device wasn't refused").toBeUndefined();
    expect(relay.headsAsked, "and nothing about its chain is in doubt").toBe(0);
    const newer = world.ticket({ at: world.now - 1 });
    relay.ticket = newer;
    relay.last.hear({ type: "home_ticket", ticket: encodeBase64url(newer) });
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    expect(state.opens).toBe(2);
  });

  it("opens no new channel after a refused proof, newer ticket or not, until its chain changes (rule 949)", async () => {
    const world = await HomeWorld.make();
    const { relay, opened, state } = chatRefusedOnce(world, (frame) => frame.type === "channel_data");
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "refused" }));
    const newer = world.ticket({ at: world.now - 1 });
    relay.ticket = newer;
    relay.last.hear({ type: "home_ticket", ticket: encodeBase64url(newer) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.opens).toBe(1);
    expect(opened.session.isOpen).toBe(false);
  });

  it("waits for the computer on a channel the relay closed home_offline, then opens one when it is back", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    relay.state = "online";
    // the computer went between the welcome and the channel: the relay answers the channel's opening home_offline
    const original = relay.heard.bind(relay);
    let refusedOnce = false;
    relay.heard = (socket, frame) => {
      if (frame.type === "channel_open" && !refusedOnce) {
        refusedOnce = true;
        relay.closeChannel(socket, "home_offline");
        return;
      }
      original(socket, frame);
    };
    opened.connection.start();
    await vi.waitFor(() => expect(refusedOnce).toBe(true));
    expect(opened.session.isOpen).toBe(false);
    relay.setState("online");
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    expect(relay.sockets).toHaveLength(1);
  });
});

describe("records through the channel", { timeout: 20_000 }, () => {
  it("reads and writes the person's records at the computer, a large answer in parts", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    const blob = new Uint8Array(2_500_000).map((_, index) => index % 251);
    relay.records.set("/v1/blobs/part-1", { status: 200, body: blob });
    // asked before any channel is open: it waits for one
    const reading = opened.reach.records.request({ method: "GET", target: "/v1/blobs/part-1" });
    opened.connection.start();
    const read = await reading;
    expect(read.ok && read.status).toBe(200);
    expect(read.ok && sameBytes(read.body, blob)).toBe(true);
    const proof = new Uint8Array(64).fill(5);
    const written = await opened.reach.records.request({ method: "PUT", target: "/v1/blobs/part-2", body: blob, proof });
    expect(written.ok && written.status).toBe(200);
    expect(sameBytes(relay.records.get("/v1/blobs/part-2")?.body, blob)).toBe(true);
    expect(relay.proofs.at(-1)).toBe(encodeBase64url(proof));
  });

  it("routes rule 956's routes to the computer and every other route to the backend", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    relay.records.set("/v1/records/connectors/connection?limit=100", { status: 200, body: new TextEncoder().encode('{"records":[],"used":0}') });
    const backend: string[] = [];
    const target = homeRecordTarget(
      {
        origin: "https://api.example.com",
        backendToken: async () => "token",
        fetch: async (url) => {
          backend.push(url);
          return Response.json({ devices: [] });
        },
      },
      opened.reach.records,
    );
    const routed = target.fetch ?? fetch;
    const listed = await routed("https://api.example.com/v1/records/connectors/connection?limit=100", { method: "GET" });
    expect(await listed.json()).toEqual({ records: [], used: 0 });
    await routed("https://api.example.com/v1/devices", { method: "GET" });
    // the vault stays at the backend, devices' only
    await routed("https://api.example.com/v1/records/vault/login", { method: "GET" });
    expect(backend).toEqual(["https://api.example.com/v1/devices", "https://api.example.com/v1/records/vault/login"]);
  });

  it("routes the device list's records and the approver's record to the computer, and the registrations to the backend", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    relay.records.set("/v1/records/core/device", { status: 200, body: new TextEncoder().encode('{"records":[],"used":0}') });
    const backend: string[] = [];
    const target = {
      origin: "https://api.example.com",
      backendToken: async () => "token",
      // the backend refuses a home account's records (backend API rule 161)
      fetch: async (url: string) => {
        backend.push(url);
        return url.endsWith("/v1/devices") ? Response.json({ devices: [] }) : Response.json({ error: "home_account" }, { status: 409 });
      },
    };
    routeRecordsThrough(() => opened.reach.records);
    try {
      const routes = devicesRoutes({ ...target, edgeOrigin: "https://edge.example.com" });
      expect(await routes.records("device")).toEqual({ ok: true, value: [] });
      expect(await routes.devices()).toEqual({ ok: true, value: { devices: [], logins: [] } });
      const change = { op: "delete", scope: "core", kind: "device", id: "AAAA", version: 2 } as const;
      const proof = new Uint8Array(64).fill(7);
      expect(await routes.changeset([change], () => proof)).toEqual({ ok: true });
      const approver = approverBackend({ apiOrigin: target.origin, backendToken: target.backendToken, fetch: target.fetch });
      expect(await approver.changeset([{ ...change, kind: "login" }], () => proof)).toEqual({ ok: true });
      expect(relay.proofs.slice(-2)).toEqual([encodeBase64url(proof), encodeBase64url(proof)]);
      expect(backend).toEqual(["https://api.example.com/v1/devices"]);
    } finally {
      routeRecordsThrough(() => undefined);
    }
  });

  it("tells a write the computer refused for want of disk space, until one passes", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    relay.diskFull = true;
    const refused = await opened.reach.records.request({
      method: "POST",
      target: "/v1/changesets",
      body: new Uint8Array([123, 125]),
      proof: new Uint8Array(64),
    });
    expect(refused.ok && refused.status).toBe(507);
    expect(opened.reach.view.diskFull).toBe(true);
    relay.diskFull = false;
    await opened.reach.records.request({ method: "POST", target: "/v1/changesets", body: new Uint8Array([123, 125]), proof: new Uint8Array(64) });
    expect(opened.reach.view.diskFull).toBe(false);
  });

  it("fails an ask in flight when its channel ends, so the caller asks again", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    const original = relay.heard.bind(relay);
    relay.heard = (socket, frame) => {
      if (frame.type === "channel_data") {
        relay.closeChannel(socket, "restarting");
        return;
      }
      original(socket, frame);
    };
    const answer = await opened.reach.records.request({ method: "GET", target: "/v1/usage" });
    expect(answer).toEqual({ ok: false, code: "offline" });
  });
});

describe("a browser's companion (rules 967 and 968)", { timeout: 20_000 }, () => {
  /** The companion's chat over `relay`: a session that signs nothing, its connection and where its sockets go. */
  function companionChat(world: HomeWorld, relay: FakeRelay, device: Awaited<ReturnType<typeof companionOf>>["device"]) {
    let ids = 0;
    const session = new ChatSession({ afterSeq: 0, newId: () => `msg-${++ids}`, now: () => world.now, companion: true });
    const reach = new HomeReach({
      device: () => device,
      tickets: new TicketShelf(),
      pending: () => session.pending,
      minor: HOME_COMPANION_MINOR,
      newId: () => `rec-${++ids}`,
      now: () => world.now,
    });
    const statuses: ConnectionStatus[] = [];
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: async () => "token",
      session,
      onStep: () => reach.outboxChanged(),
      onStatus: (status) => statuses.push(status),
      socket: reach.wrap(relay.factory),
      backoffMs: [60_000],
    });
    connections.push(connection);
    return { session, reach, connection, statuses };
  }

  it("reads the chain from the relay, checks the ticket against it, and proves its channel with its session key under its grant", async () => {
    const world = await HomeWorld.make();
    const companion = await companionOf(world);
    const relay = new FakeRelay(world);
    relay.grant = companion.grant;
    const opened = companionChat(world, relay, companion.device);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    expect(relay.headsAsked).toBeGreaterThan(0);
    expect(relay.proven).toEqual([`grant:${encodeBase64url(companion.id)}`]);
    // the grant itself rides in the inner hello, for the computer to check the proof with (rule 979)
    expect(relay.helloGrants).toEqual([companion.login.grant]);
    // open at its first welcome: no challenge, no companion frame, no session; nothing left in the mailbox
    expect(relay.inner).not.toContain("companion");
    expect(relay.inner).not.toContain("session");
    opened.connection.apply(opened.session.send("from the browser"));
    await vi.waitFor(() => expect(opened.session.pending).toEqual([]));
  });

  it("leaves nothing in the mailbox while the computer is away", async () => {
    const world = await HomeWorld.make();
    const companion = await companionOf(world);
    const relay = new FakeRelay(world);
    relay.state = "asleep";
    const opened = companionChat(world, relay, companion.device);
    opened.connection.apply(opened.session.send("later"));
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.state).toBe("asleep"));
    expect(relay.mailbox).toEqual([]);
    expect(opened.session.pending.map(({ text }) => text)).toEqual(["later"]);
  });

  it("refuses a Sylo in the clear while its chain names a home", async () => {
    const world = await HomeWorld.make();
    const companion = await companionOf(world);
    const relay = new FakeRelay(world);
    relay.plain = encodeBase64url(world.checker.createActivation().keyObject);
    const opened = companionChat(world, relay, companion.device);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "home_only" }));
    // nothing but its hello, and its ask for newer heads, which a Sylo in the clear doesn't answer (rule 967)
    expect(relay.last.sent.map((frame) => frame.type)).toEqual(["hello", "heads_get"]);
  });

  it("goes on a chain from the server that doesn't keep its pin, sending nothing more", async () => {
    const world = await HomeWorld.make();
    const companion = await companionOf(world);
    const relay = new FakeRelay(world);
    // the server serves a chain cut short before the browser's pin
    const original = relay.heard.bind(relay);
    relay.heard = (socket, frame) => {
      if (frame.type === "heads_get") {
        socket.hear({ type: "heads", requestId: frame.requestId, heads: [encodeBase64url(world.heads[0] ?? new Uint8Array())], more: false });
        return;
      }
      original(socket, frame);
    };
    const opened = companionChat(world, relay, companion.device);
    opened.connection.start();
    await vi.waitFor(() => expect(opened.reach.view.problem).toEqual({ kind: "chain" }));
    expect(relay.last.sent.map((frame) => frame.type)).toEqual(["hello", "heads_get"]);
  });
});

describe("the chat's snapshot", { timeout: 20_000 }, () => {
  it("carries where the Sylo lives and the home's online state as the relay tells it (rule 951)", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    relay.state = "asleep";
    let ids = 0;
    const home = world.homeDevice();
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: async () => "token",
      signer: async () => ({ session: (activationKey) => world.phone.signSession(activationKey)?.frame, home }),
      socket: relay.factory,
      tickets: new TicketShelf(),
      newId: () => `msg-${++ids}`,
      now: () => world.now,
    });
    store.start();
    await vi.waitFor(() => expect(store.getSnapshot().home).toMatchObject({ where: "home", state: "asleep", channel: "none" }));
    expect(relay.last.sent).toEqual([{ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: CLIENT_NAME }]);
    relay.setState("online");
    await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ isOpen: true, home: { state: "online", channel: "open" } }));
    store.stop();
  });
});

describe("the data plane's binary parts over a home channel (home spec, rule 17)", () => {
  it("carries a part to the phone as the same bytes, after the JSON that came before it", async () => {
    const world = await HomeWorld.make();
    const relay = new FakeRelay(world);
    const opened = chat(world, relay);
    const order: string[] = [];
    const parts: Uint8Array[] = [];
    opened.connection.onDataFrame((frame) => order.push(frame.type));
    opened.connection.onDataPart((bytes) => {
      order.push("part");
      parts.push(bytes);
    });
    opened.connection.start();
    await vi.waitFor(() => expect(opened.session.isOpen).toBe(true));
    // a part longer than one fragment, so the channel's cutting and joining of binary is exercised too
    const part = encodeDataPart({ chan: 7, part: 1, last: true, bytes: Uint8Array.from({ length: 150_000 }, (_, at) => at % 251) });
    relay.sayText(JSON.stringify({ v: 1, type: "data_ok", chan: 7, bytes: 150_000, mediaType: "image/png" }));
    relay.sayBinary(part);
    await vi.waitFor(() => expect(parts.length).toBe(1));
    expect(order).toEqual(["data_ok", "part"]);
    expect(Array.from(parts[0] ?? [])).toEqual(Array.from(part));
  });
});
