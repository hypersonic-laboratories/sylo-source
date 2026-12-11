/** An outbox's address is the caller's, never a guess: a thread read first (a render, a cache open, a reload, a restart) sends to its own computer and session. */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, openCodeCache, saveOutbox } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { attachView, resetOutboxes, useOutbox } from "./outboxes";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type SendAnswer, type Transport } from "./transport";
import { sendTo, type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const ID = "h1.s1";
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;
let sent: { key: WatchKey; text: string; again?: string | undefined }[];
let answer: (text: string) => SendAnswer;

const transport = (): Transport =>
  createTransport(mac.link, async (k, a) => {
    sent.push({ key: k, text: a.text, again: a.again });
    // the computer has one session: a frame for any other address finds nothing, as a real one does
    return k.hostId === "h1" && k.session === "s1" ? answer(a.text) : { state: "not_written" };
  });

function Screen({ t }: { t: Transport }) {
  last = useThread(KEY, { transport: t });
  return null;
}
function Reader() {
  useOutbox(ID);
  return null;
}

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  resetOutboxes();
  root = hookRoot();
  mac = createFakeMac({ blocks: [blockN(0), blockN(1)] });
  sent = [];
  answer = () => ({ state: "written" });
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("a thread's address is given, never inferred", () => {
  it("a thread read before it is sent to sends to its own computer and session", async () => {
    root.render(createElement(Reader));
    await later(5);
    root.render(createElement(Screen, { t: transport() }));
    await later(10);
    sendTo(ID, { hostId: "h1", session: "s1" }, "x");
    await later(30);
    expect(sent.map((s) => s.key)).toEqual([{ hostId: "h1", session: "s1" }]);
  });

  it("a thread hydrated from the cache after a reload sends to the stored address, and nothing goes before a view addresses it", async () => {
    const shelf = memoryShelf();
    closeCodeCache(true);
    openCodeCache(fakeSealer(), shelf);
    resetOutboxes();
    saveOutbox(ID, { v: 2, hostId: "h1", session: "s1", sends: [{ key: "k1", text: "kept", at: 1, tried: true }] });
    closeCodeCache(false);
    openCodeCache(fakeSealer(), shelf);
    await later(20);
    expect(sent).toEqual([]);
    const off = attachView(ID, { key: KEY, transport: transport(), host: undefined, blocks: () => [] });
    await later(40);
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) expect(s.key).toEqual({ hostId: "h1", session: "s1" });
    off();
  });

  it("a record with no address sends nothing until a caller with the key addresses it", async () => {
    const shelf = memoryShelf();
    closeCodeCache(true);
    openCodeCache(fakeSealer(), shelf);
    saveOutbox(ID, { v: 2, sends: [{ key: "k1", text: "kept", at: 1, tried: true }] });
    closeCodeCache(false);
    resetOutboxes();
    openCodeCache(fakeSealer(), shelf);
    const off = attachView(ID, { key: undefined as never, transport: transport(), host: undefined, blocks: () => [] });
    await later(40);
    expect(sent).toEqual([]);
    off();
    root.render(createElement(Screen, { t: transport() }));
    await later(60);
    for (const s of sent) expect(s.key).toEqual({ hostId: "h1", session: "s1" });
  });

  it("an opened outside session's held message is offered Allow", async () => {
    answer = () => ({ state: "refused", code: "not_allowed", detail: "held_inbound" });
    root.render(createElement(Reader));
    await later(5);
    root.render(createElement(Screen, { t: transport() }));
    await later(10);
    sendTo(ID, { hostId: "h1", session: "s1" }, "HELD");
    await later(40);
    expect(last?.rows.find((r) => r.kind === "user" && r.pending && r.text === "HELD")).toMatchObject({ held: true });
  });

  it("a resumed session's message after a restart is delivered", async () => {
    resetOutboxes();
    root.render(createElement(Reader));
    await later(5);
    root.render(createElement(Screen, { t: transport() }));
    await later(10);
    sendTo(ID, { hostId: "h1", session: "s1" }, "RST");
    await later(40);
    expect(sent).toHaveLength(1);
    const row = last?.rows.find((r) => r.kind === "user" && r.pending && r.text === "RST");
    expect(row?.kind === "user" ? row.doubt : "no row").toBeUndefined();
  });
});
