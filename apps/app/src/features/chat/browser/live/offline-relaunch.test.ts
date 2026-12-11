// A card answered offline, the app killed and opened again still offline (owner tests of #1675 and #1683, D3): the chat is drawn from what was
// kept, through the same pieces the screen uses (the chat store, its browser tasks, the sign-in core and the task's row), with no connection.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserTasks } from "../../../../core/browser/tasks.ts";
import type { SocketLike } from "../../../../core/chat/connection.ts";
import { KEPT_VERSION, type KeptChat } from "../../../../core/chat/kept-chat.ts";
import { ChatStore } from "../../../../core/chat/store.ts";
import { memoryStore } from "../../../../core/platform/device-store.ts";
import { vaultRecords } from "../../../../core/vault/records.ts";
import { SigninCore } from "../../../../core/vault/signin-core.ts";
import { fakeAccount, fakeVaultBackend, fakeVaultKeys } from "../../../../core/vault/test-vault.ts";
import { VaultCore } from "../../../../core/vault/vault-core.ts";
import { followRuns } from "./follow-runs.ts";
import { browserTaskRows } from "./items.ts";
import { signinPlacer } from "./signins.ts";

const AT = Date.UTC(2026, 9, 31, 20, 0, 0);
const SEAL = "B".repeat(1368);

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`refused: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
}

function store(kept?: KeptChat) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => `id-${++next}`,
    random: () => 0.5,
    now: () => Date.now(),
    ...(kept === undefined ? {} : { kept }),
  });
  return { chat, sockets };
}

async function vault() {
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const keys = fakeVaultKeys(account);
  let id = 0;
  return new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => Date.now(),
    newId: () => {
      id += 1;
      return encodeBase64url(new Uint8Array(16).fill(id));
    },
  });
}

const THREAD = "side-1";
const start: ServerFrame = { type: "run_start", runId: "run-7", title: "Sign in to the shop", at: AT - 60_000, thread: THREAD, kind: "browser" };
const waiting: ServerFrame = { type: "run_update", runId: "run-7", state: "waiting", handover: true, vault: true, site: "login.example.com" };
const signin: ServerFrame = {
  type: "signin",
  requestId: "req-1",
  state: "open",
  runId: "run-7",
  fill: "AAECAwQFBgcICQoLDA0ODw",
  key: "A".repeat(136),
  origin: "https://login.example.com",
  top: "https://www.example.com",
  field: "password",
  username: true,
  expires: AT + 540_000,
};
const word = (text: string, seq: number, thread = THREAD): ServerFrame => ({
  type: "message",
  seq,
  at: AT + seq,
  from: "sylo",
  text,
  messageId: `m-${seq}`,
  thread,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => vi.useRealTimers());

describe("a sign-in card answered offline, after the app is killed and opened again offline", () => {
  it("is drawn on its task's row in its chat, as sent, before any connection", async () => {
    // the first launch: the task waits on a sign-in, the connection drops, the person answers
    const first = store();
    first.chat.start();
    await vi.waitFor(() => expect(first.sockets.at(-1)).toBeDefined());
    const socket = first.sockets.at(-1) as FakeSocket;
    socket.accept();
    socket.receive(
      { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 2, serverMinor: PROTOCOL_MINOR },
      { type: "presence", state: "idle", since: AT },
      word("on it...", 1),
      word("It's going in your Chrome now. I'll tell you once it's in.", 2),
      start,
      waiting,
      signin,
      { type: "pong" },
    );
    expect(first.chat.signins.has("req-1")).toBe(true);
    socket.drop();
    first.chat.answerSignin("req-1", SEAL, "saved");
    expect(first.chat.signinReplyOf("req-1")).toBe("answer");
    // what the app keeps for the next launch (core/chat/use-chat.ts): the chat, and the word, through JSON as the cache does
    const kept = JSON.parse(JSON.stringify({ v: KEPT_VERSION, minor: PROTOCOL_MINOR, ...first.chat.keepable(20) })) as KeptChat;
    let replies: Parameters<ChatStore["restoreSigninReplies"]>[0] = {};
    first.chat.watchSigninReplies((now) => {
      replies = JSON.parse(JSON.stringify(now));
    })();
    first.chat.stop();

    // 16 s later, the second launch, still offline: never started, so no socket at all
    vi.advanceTimersByTime(16_000);
    const second = store(kept);
    const tasks = new BrowserTasks();
    const unfollow = followRuns(second.chat, tasks);
    const core = new SigninCore({ chat: second.chat, vault: await vault() });
    // the word comes back from its own slot after the card was drawn (the order the device met): the card shows it as given
    second.chat.restoreSigninReplies(replies);
    const rows = browserTaskRows(tasks.tasks, THREAD, signinPlacer().place(core.getSnapshot(), tasks.tasks));

    // the words were there before this fix too; the task and its card were not
    expect(second.chat.getSnapshot().items.some((item) => "text" in item && item.text?.startsWith("It's going in your Chrome"))).toBe(true);
    // the task's own row, at its latest ask the one that carries the card
    expect(rows.length).toBeGreaterThan(0);
    const live = rows.at(-1);
    const asks = live?.kind === "assistant" ? (live.requests ?? []) : [];
    const card = asks.find((ask) => ask.request.kind === "signin");
    expect(card?.request).toMatchObject({ kind: "signin", id: "req-1", site: { domain: "login.example.com" } });
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "saved", offline: true });
    // the hand-over the sign-in stands in for is not drawn beside it
    expect(asks.filter((ask) => ask.request.kind === "handoff")).toEqual([]);
    expect(second.sockets).toHaveLength(0);
    unfollow();
    core.dispose();
    second.chat.stop();
  });
});
