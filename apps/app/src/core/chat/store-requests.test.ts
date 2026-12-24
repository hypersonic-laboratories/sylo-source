// Another person's cards on the chat's connection (client protocol, rules 1170 to 1175): told to their own listeners and to nothing of the conversation, and a button
// pressed is an act of the person's, once, for a release of the `peers` secret (people spec, rule 67).
import { ADVERTISED_CAPS } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { RequestsServerFrame } from "@sylo/protocol/client/requests";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";
import type { DeviceSigner } from "../device/app-device.ts";
import { accountOf } from "../people/test-contacts.ts";
import { cardOf, idOf } from "../people/test-requests.ts";
import { AT, accepted } from "./fake-edge.ts";

const welcome = (caps: readonly string[]): ServerFrame => ({
  type: "welcome",
  minor: SESSION_MINOR,
  latestSeq: 0,
  serverMinor: SESSION_MINOR,
  caps: [...caps],
});
const act = { type: "request_act", opId: "op-1", id: idOf(1), act: "not_now" } as const;

async function connected(caps: readonly string[], told: string[] = []) {
  const signer: DeviceSigner = {
    session: () => ({ type: "session", intent: "intent", sealedKeys: "keys" }),
    peers: { acted: () => void told.push("acted"), front: () => undefined, dueAt: () => undefined },
  };
  const { store, socket } = await accepted({ signer: () => Promise.resolve(signer) });
  await vi.waitFor(() => expect(store.getSnapshot()).toBeDefined());
  socket.receive(welcome(caps), { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return { store, socket };
}
const SPEAKS = [...ADVERTISED_CAPS, "requests"];

describe("the cards on the chat's connection", () => {
  it("reach their own listeners, and wake nothing of the conversation", async () => {
    const { store, socket } = await connected(SPEAKS);
    const heard: RequestsServerFrame[] = [];
    const stop = store.onRequests((frame) => heard.push(frame));
    let drawn = 0;
    store.subscribe(() => {
      drawn += 1;
    });
    const was = store.getSnapshot();
    const answer = { type: "request_answer", id: idOf(2), text: "I'll go" } as const;
    socket.receive(cardOf(1), answer);
    expect(heard).toEqual([cardOf(1), answer]);
    expect(drawn).toBe(0);
    expect(store.getSnapshot()).toBe(was);
    expect(JSON.stringify(store.getSnapshot())).not.toMatch(/water the plants|I'll go/u);
    stop();
    socket.receive(cardOf(2));
    expect(heard).toHaveLength(2);
    store.stop();
  });

  it("carry a button as the person's act, once however often the act is sent", async () => {
    const told: string[] = [];
    const { store, socket } = await connected(SPEAKS, told);
    expect(store.takesRequests).toBe(true);
    expect(store.requestSend(act)).toBe(true);
    expect(store.requestSend(act, true)).toBe(true);
    expect(store.requestSend({ type: "requests_get", requestId: "r-1", limit: 50 })).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "request_act")).toEqual([act, act]);
    expect(told).toEqual(["acted"]);
    store.stop();
  });

  it("send nothing on a connection that doesn't speak them", async () => {
    const told: string[] = [];
    const { store, socket } = await connected(
      ADVERTISED_CAPS.filter((cap) => (cap as string) !== "requests"),
      told,
    );
    expect(store.takesRequests).toBe(false);
    expect(store.requestSend(act)).toBe(false);
    expect(socket.sent.some((frame) => frame.type.startsWith("request"))).toBe(false);
    expect(told).toEqual([]);
    store.stop();
  });
});

describe("a contact's removal that takes their words (rule 1113)", () => {
  const change = { requestId: "r-1", list: "contacts", op: "remove", account: accountOf(1), forget: true } as const;
  const plain = { type: "contacts_set", requestId: "r-1", list: "contacts", op: "remove", account: accountOf(1) };

  it("says so where the connection speaks `requests`, and is a plain removal where it doesn't", async () => {
    const speaks = await connected([...new Set<string>([...ADVERTISED_CAPS, "requests"])]);
    expect(speaks.store.contactsSet(change)).toBe(true);
    expect(speaks.socket.sent.filter((frame) => frame.type === "contacts_set")).toEqual([{ ...plain, forget: true }]);
    speaks.store.stop();
    const older = await connected(ADVERTISED_CAPS.filter((cap) => (cap as string) !== "requests"));
    expect(older.store.contactsSet(change)).toBe(true);
    expect(older.socket.sent.filter((frame) => frame.type === "contacts_set")).toEqual([plain]);
    older.store.stop();
  });
});
