// A test client and a test server joined by an in-memory socket hold a short conversation using only the client protocol's codec, passing
// one of every frame each way; a test host and a test server then carry out calls the same way. The terminal client and the Durable Object
// use the same codec over a real WebSocket.

import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { answerWithoutCalls, CALL_MINOR, type CallFrame, type CallSettings } from "@sylo/protocol/client/call";
import { CAPS_MINOR, settleCaps } from "@sylo/protocol/client/caps";
import {
  clientFrameTypes,
  decodeServerFrame,
  decodeToHostFrame,
  encodeClientFrame,
  encodeHostFrame,
  encodeServerFrame,
  encodeToHostFrame,
  errorFrame,
  hostFrameTypes,
  type Phase,
  type Received,
  receiveClientFrame,
  serverFrameTypes,
  toHostFrameTypes,
  type WireMessage,
} from "@sylo/protocol/client/codec";
import type { FeedWirePost } from "@sylo/protocol/client/feed";
import { FILES_MINOR, type FileRef } from "@sylo/protocol/client/files";
import {
  type ApprovalCardFrame,
  ARTIFACTS_MINOR,
  BROWSER_TASKS_MINOR,
  BROWSER_VIEW_MINOR,
  type CardFrame,
  CHAT_SEARCH_MINOR,
  type ClientFrame,
  DREAM_MINOR,
  GREETING_MINOR,
  type HostFrame,
  type HostHelloFrame,
  JOURNAL_MINOR,
  type ListedRoutine,
  MESSAGES_AROUND_MINOR,
  PAY_MINOR,
  type PayFrame,
  PICTURES_MINOR,
  PROTOCOL_MINOR,
  PROTOCOL_VERSION,
  REBUILD_MINOR,
  REMOTE_FOLDERS_MINOR,
  REMOTE_MODELS_MINOR,
  type RoutineCardFrame,
  type ServerFrame,
  SIGNIN_CODE_MINOR,
  SIGNIN_LINK_MINOR,
  SIGNIN_MINOR,
  type SigninFrame,
  SPARKS_MINOR,
  STICKERS_MINOR,
  TASK_KEY_MINOR,
  TODOS_MINOR,
  type ToHostFrame,
  TRANSCRIBE_MINOR,
  TURN_NAMES_MINOR,
  VOICE_MINOR,
} from "@sylo/protocol/client/frames";
import { HOME_COMPANION_MINOR, HOME_MINOR } from "@sylo/protocol/client/home";
import type { IdeaWire } from "@sylo/protocol/client/ideas";
import { LIBRARY_THUMB_MINOR } from "@sylo/protocol/client/library-thumbs";
import { RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { expect, test } from "vitest";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
// A coding run's id, a question's id and a session's id, as the device-host spec spells them; they only look random.
// biome-ignore lint/security/noSecrets: a run id of 16 hex digits.
const CODE_RUN = "r0123456789abcdef";
const CODE_REQUEST = "AAAAAAAAAAAAAAAAAAAAAA";
const CODE_SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const ROUTINE = "AAECAwQFBgcICQoLDA0ODw";
// Two devices' ids and a grant's: 16 and 32 bytes in base64url.
const PHONE = "p".repeat(22);
const LAPTOP = "l".repeat(22);
const GRANT_ID = "g".repeat(43);

class Socket {
  readonly toServer: WireMessage[] = [];
  readonly toClient: WireMessage[] = [];
}

class TestClient {
  readonly #socket: Socket;

  constructor(socket: Socket) {
    this.#socket = socket;
  }

  send(...frames: ClientFrame[]): void {
    this.#socket.toServer.push(...frames.map(encodeClientFrame));
  }

  sendText(text: string): void {
    this.#socket.toServer.push(text);
  }

  read(): ServerFrame[] {
    return this.#socket.toClient.splice(0).map((message) => {
      const decoded = decodeServerFrame(message);
      if (!decoded.ok) {
        throw new Error(`the client refused a server frame: ${decoded.code}`);
      }
      return decoded.frame;
    });
  }
}

class TestHost {
  readonly #socket: Socket;

  constructor(socket: Socket) {
    this.#socket = socket;
  }

  send(...frames: HostFrame[]): void {
    this.#socket.toServer.push(...frames.map(encodeHostFrame));
  }

  sendText(text: string): void {
    this.#socket.toServer.push(text);
  }

  read(): ToHostFrame[] {
    return this.#socket.toClient.splice(0).map((message) => {
      const decoded = decodeToHostFrame(message);
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      return decoded.frame;
    });
  }
}

class TestServer<Frame extends ClientFrame | HostFrame> {
  readonly #socket: Socket;
  readonly #receive: (phase: Phase, message: WireMessage, minor: number, caps: ReadonlySet<string>) => Received<Frame>;
  readonly #highest: number;
  phase: Phase = "hello";
  // The highest minor the server speaks until a hello settles the connection's: the lower of the peer's and its own (rule 10).
  minor: number;
  // The capabilities the hello named that the server knows, which the welcome settles (rule 10); none until a hello says some.
  caps: ReadonlySet<string> = new Set();
  closed = false;

  constructor(
    socket: Socket,
    receive: (phase: Phase, message: WireMessage, minor: number, caps: ReadonlySet<string>) => Received<Frame>,
    highest = PROTOCOL_MINOR,
  ) {
    this.#socket = socket;
    this.#receive = receive;
    this.#highest = highest;
    this.minor = highest;
  }

  // Takes what the client or host sent, answering each refusal with an error frame as the spec says.
  read(): Frame[] {
    const frames: Frame[] = [];
    for (const message of this.#socket.toServer.splice(0)) {
      const received = this.#receive(this.phase, message, this.minor, this.caps);
      if (received.ok) {
        this.phase = received.phase;
        this.minor = received.frame.type === "hello" ? Math.min(received.frame.minor, this.#highest) : this.minor;
        if (received.frame.type === "hello" && "caps" in received.frame && this.minor >= CAPS_MINOR) {
          this.caps = new Set(settleCaps(received.frame.caps));
        }
        frames.push(received.frame);
      } else {
        // An error reads the same on a client's connection and a host's.
        this.send(errorFrame(received));
        this.closed ||= received.close;
      }
    }
    return frames;
  }

  send(...frames: ServerFrame[]): void {
    this.#socket.toClient.push(...frames.map((frame) => encodeServerFrame(frame, { minor: this.minor, caps: this.caps })));
  }

  call(...frames: ToHostFrame[]): void {
    this.#socket.toClient.push(...frames.map(encodeToHostFrame));
  }
}

const clientServer = (socket: Socket, highest = PROTOCOL_MINOR) =>
  new TestServer(socket, (phase, message, minor, caps) => receiveClientFrame(phase, message, { role: "client", minor, caps }), highest);
const companionServer = (socket: Socket) => new TestServer(socket, (phase, message, minor) => receiveClientFrame(phase, message, { role: "companion", minor }));
const vaultServer = (socket: Socket) =>
  new TestServer(socket, (phase, message, minor, caps) => receiveClientFrame(phase, message, { role: "vault", minor, caps }));
const importServer = (socket: Socket) =>
  new TestServer(socket, (phase, message, minor, caps) => receiveClientFrame(phase, message, { role: "client", minor, caps }));
const hostServer = (socket: Socket) =>
  new TestServer(socket, (phase, message, minor, caps) => receiveClientFrame(phase, message, { role: "host", minor, caps }));

test("a client and a server pass every frame both ways through the codec", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  const seenByServer: ClientFrame[] = [];
  const seenByClient: ServerFrame[] = [];

  function pass(from: TestClient, to: TestServer<ClientFrame>, sent: ClientFrame[], replies: ServerFrame[]): void {
    from.send(...sent);
    const received = to.read();
    expect(received).toEqual(sent);
    seenByServer.push(...received);
    to.send(...replies);
    const answered = from.read();
    expect(answered).toEqual(replies);
    seenByClient.push(...answered);
  }

  function turn(sent: ClientFrame[], replies: ServerFrame[]): void {
    pass(client, server, sent, replies);
  }

  turn([{ type: "ping" }], [{ type: "pong" }]);
  expect(server.phase).toBe("hello");
  turn(
    [{ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: "sylo-chat/0.1.0", caps: ["remote_move"] }],
    [
      { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 1, serverMinor: PROTOCOL_MINOR, caps: ["remote_move"] },
      { type: "message", seq: 1, at: AT, from: "sylo", text: "Hi! Text me whenever you need something.", messageId: "m-1" },
      { type: "presence", state: "idle", since: AT },
    ],
  );
  expect(server.phase).toBe("open");
  turn(
    [{ type: "typing" }, { type: "send", clientMessageId: "msg-1", text: "Can you find a dentist near work?" }],
    [
      { type: "ack", clientMessageId: "msg-1", seq: 2, at: AT + 1000 },
      { type: "message", seq: 2, at: AT + 1000, from: "person", text: "Can you find a dentist near work?", clientMessageId: "msg-1" },
      { type: "message_state", state: "delivered", seqs: [2], at: AT + 1001 },
      { type: "presence", state: "thinking", since: AT + 1000 },
      { type: "step", stepId: "step-1", state: "running", kind: "search", label: "Searching the web for “dentists near work”" },
      { type: "step", stepId: "step-1", state: "done", kind: "search", label: "Searching the web for “dentists near work”" },
      { type: "step", stepId: "step-2", state: "running", kind: "device", app: "calendar", label: "Checking your calendar on your Mac" },
      { type: "step", stepId: "step-2", state: "done", kind: "device", app: "calendar", label: "Checking your calendar on your Mac" },
      { type: "delta", messageId: "m-2", text: "On it." },
      { type: "delta", messageId: "m-2", text: " I'll look near your office." },
      { type: "message", seq: 3, at: AT + 2500, from: "sylo", text: "On it. I'll look near your office.", messageId: "m-2" },
      {
        type: "run_start",
        runId: "run-1",
        title: "Finding dentists near your office",
        at: AT + 2600,
        progress: 0,
        brief: "Find three dentists near the office that open on Saturdays.",
        kind: "task",
      },
      { type: "run_step", runId: "run-1", stepId: "step-1", state: "running", label: "Reading reviews", at: AT + 2700 },
      { type: "presence", state: "working", since: AT + 2600, label: "Checking reviews" },
    ],
  );
  const card: CardFrame = {
    type: "card",
    cardId: "card-1",
    kind: "choice",
    state: "open",
    title: "Which day suits you?",
    options: [
      { id: "tue", label: "Tuesday" },
      { id: "sat", label: "Saturday" },
    ],
    multiple: false,
    runId: "run-1",
  };
  turn(
    [{ type: "steer", clientMessageId: "msg-2", runId: "run-1", text: "Only ones open on Saturdays." }],
    [
      { type: "ack", clientMessageId: "msg-2", seq: 4, at: AT + 9000 },
      { type: "message", seq: 4, at: AT + 9000, from: "person", text: "Only ones open on Saturdays.", clientMessageId: "msg-2", runId: "run-1" },
      { type: "run_update", runId: "run-1", state: "waiting", label: "Needs your pick", progress: 60 },
      card,
      { type: "presence", state: "needs-you", since: AT + 12000 },
    ],
  );
  turn(
    [{ type: "card_answer", clientMessageId: "msg-3", cardId: "card-1", chosen: ["sat"] }],
    [
      { type: "ack", clientMessageId: "msg-3", seq: 5, at: AT + 15000 },
      { type: "message", seq: 5, at: AT + 15000, from: "person", text: "Saturday", clientMessageId: "msg-3", cardId: "card-1" },
      { ...card, state: "answered", chosen: ["sat"] },
    ],
  );
  turn(
    [{ type: "stop", runId: "run-1" }, { type: "stop" }],
    [
      { type: "run_end", runId: "run-1", outcome: "stopped", at: AT + 16000 },
      { type: "presence", state: "idle", since: AT + 16000 },
    ],
  );
  turn([{ type: "session", intent: "AQIDBAUGBwg", sealedKeys: "CQoLDA0ODxA" }], [{ type: "rekey", activationKey: "A".repeat(43) }]);
  turn(
    [{ type: "profile", name: "Pip", character: "hedgehog" }],
    [
      { type: "profile", name: "Pip", character: "hedgehog", at: AT + 17000 },
      { type: "history", state: "lagging", since: AT + 17000 },
      { type: "history", state: "current", since: AT + 17500 },
    ],
  );
  turn([{ type: "erase_thread", thread: "side-dentist" }], [{ type: "thread_erased", seq: 6, at: AT + 18000, thread: "side-dentist" }]);
  turn([{ type: "delete_message", seq: 2 }], [{ type: "message_deleted", seq: 7, at: AT + 18200, message: 2 }]);
  turn(
    [{ type: "reaction", seq: 2, emoji: "👍" }],
    [
      { type: "reaction", seq: 2, at: AT + 19000, emoji: "👍" },
      { type: "reaction", seq: 1, at: AT + 19500, emoji: "❤️", from: "sylo" },
      { type: "reaction", seq: 1, at: AT + 19600, from: "sylo" },
    ],
  );
  turn(
    [
      { type: "pause_host", hostId: "mac-1" },
      { type: "forget_host", hostId: "mac-1" },
    ],
    [
      { type: "hosts", hosts: [{ hostId: "mac-1", platform: "macos", state: "paused", since: AT + 20000, linkedAt: AT, label: "Studio Mac" }] },
      { type: "hosts", hosts: [] },
    ],
  );
  turn(
    [
      { type: "thread_set", thread: "side-lisbon", title: "Lisbon weekend", pinned: true },
      { type: "thread_set", thread: "side-lisbon", archived: true },
    ],
    [
      { type: "thread", thread: "side-lisbon", at: AT + 21000, title: "Lisbon weekend", pinned: true, archived: false },
      { type: "thread", thread: "side-lisbon", at: AT + 21500, title: "Lisbon weekend", pinned: true, archived: true },
    ],
  );

  const approval: ApprovalCardFrame = {
    type: "card",
    cardId: "card-2",
    kind: "approval",
    state: "open",
    action: "oWF2AQ",
    expires: AT + 3_600_000,
    runId: "run-2",
  };
  turn([], [approval, { type: "presence", state: "needs-you", since: AT + 22000 }]);
  turn([{ type: "approve", cardId: "card-2", approval: "omRib2R5QWE" }], [{ type: "approval_refused", cardId: "card-2", code: "not_yet_valid" }]);
  turn(
    [{ type: "approve", cardId: "card-2", approval: "omRib2R5QWI" }],
    [
      { ...approval, state: "approved" },
      { ...approval, state: "approved", outcome: "done" },
    ],
  );
  turn([{ type: "decline", cardId: "card-2" }], [{ ...approval, state: "approved", outcome: "done" }]);
  // A device revises an email's open card: the answer, then the withdrawn card and the one that takes its place (rules 748 to 752).
  turn(
    [{ type: "revise", cardId: "card-3", to: ["ana@example.com"], cc: [], subject: "Lunch", text: "At 2?" }],
    [
      { type: "revise_result", cardId: "card-3", revised: "card-4" },
      { type: "card", cardId: "card-3", kind: "approval", state: "closed", action: "oWF2AQ", expires: AT + 3_600_000 },
    ],
  );
  turn(
    [{ type: "revise", cardId: "card-4", to: ["ana@example.com"], cc: [], subject: "Lunch", text: "At 2?" }],
    [{ type: "revise_result", cardId: "card-4", code: "unchanged" }],
  );
  turn([], [{ type: "intent_request", requestId: "request-1", state: "open", scope: "connectors", reason: "use" }]);
  turn(
    [{ type: "intent_decline", requestId: "request-1" }],
    [{ type: "intent_request", requestId: "request-1", state: "closed", scope: "connectors", reason: "use" }],
  );
  turn(
    [
      { type: "session", intent: "AQIDBAUGBwg", sealedKeys: "CQoLDA0ODxA" },
      { type: "connect_account", connectId: "connect-1", provider: "gmail", level: "act", return: "web" },
    ],
    [{ type: "account_consent", connectId: "connect-1", url: "https://accounts.example.com/authorize?state=route.nonce", expires: AT + 600_000 }],
  );
  turn([], [{ type: "account_result", connectId: "connect-1", outcome: "connected", connection: "conn-1", level: "act" }]);
  // The person cancels a flow they started: the server ends it and answers nothing to a cancel (rule 1042).
  turn([{ type: "connect_cancel", connectId: "connect-3" }], []);
  turn(
    [{ type: "connector_permissions", requestId: "perm-1", connection: "conn-1", allow: ["draft"], from: 0 }],
    [{ type: "permissions_result", requestId: "perm-1", connection: "conn-1", outcome: "changed", allow: ["draft"], version: 1 }],
  );
  const preapproved = {
    connection: "conn-1",
    id: "A".repeat(43),
    perDay: 20,
    used: 0,
    perms: 1,
    first: 1_790_000_000_000,
    period: 86_400_000,
    ceiling: 1_792_592_000_000,
    exp: 1_790_086_400_000,
  };
  turn(
    [{ type: "preapproval_set", requestId: "pre-1", connection: "conn-1", preapproval: "omRib2R5" }],
    [
      { type: "preapproval_result", requestId: "pre-1", connection: "conn-1", outcome: "set" },
      { type: "preapprovals", items: [preapproved] },
    ],
  );
  turn(
    [{ type: "preapproval_renew", requestId: "pre-2", connection: "conn-1", renewal: "omRib2R5" }],
    [{ type: "held", heldId: "held-1", action: "qmF2AQ", until: 1_790_000_020_000, state: "holding" }],
  );
  turn([{ type: "held_cancel", heldId: "held-1" }], [{ type: "held", heldId: "held-1", action: "qmF2AQ", until: 1_790_000_020_000, state: "cancelled" }]);
  turn([{ type: "preapproval_dismiss", requestId: "pre-3", connection: "conn-1" }], [{ type: "preapprovals", items: [] }]);
  // What your Sylo learned about working with the person (rules 815 to 818): the lines asked for, one forgotten, all forgotten.
  const learned = { id: 1, kind: "way" as const, text: "Keep replies to two short lines.", at: "2026-10-22T09:00:00.000Z" };
  turn([{ type: "know_how_get", opId: "kh-1" }], [{ type: "know_how", opId: "kh-1", lines: [learned], reflected: "2026-10-22T09:00:00.000Z" }]);
  turn([{ type: "know_how_forget", opId: "kh-2", id: 1 }], [{ type: "know_how", opId: "kh-2", lines: [] }]);
  turn([{ type: "know_how_forget", opId: "kh-3", all: true }], [{ type: "know_how", opId: "kh-3", lines: [] }]);
  // the person's apps, saved skills and soul in use (rules 836 to 840)
  turn(
    [{ type: "apps_set", saved: ["gentle"], soul: { entry: "gentle", hash: "a".repeat(64) } }],
    [{ type: "apps", apps: [{ app: "chat", place: "tab" }], saved: ["gentle"], soul: { entry: "gentle", hash: "a".repeat(64) }, at: 1_700_000_000_000 }],
  );
  // the person's preferences, kept on the account (rule 1000)
  turn([{ type: "prefs_set", mepediaGraph: "facts" }], [{ type: "prefs", mepediaGraph: "facts", at: 1_700_000_000_000 }]);
  // What the person does in Remote (rules 843 and 844): every frame, each answered; a coding run and a step's second line (rules 843 and 849).
  const codeRun = CODE_RUN;
  turn([{ type: "remote_list", requestId: "rq-1" }], [{ type: "remote_sessions", requestId: "rq-1", sessions: [] }]);
  turn(
    [{ type: "remote_move", requestId: "rq-2m", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", mode: "now" }],
    [{ type: "remote_result", requestId: "rq-2m", outcome: "ok" }],
  );
  turn(
    [{ type: "remote_read", requestId: "rq-2", hostId: "host-1", run: codeRun, after: 12 }],
    [{ type: "remote_lines", requestId: "rq-2", lines: ["Read src/parse.ts"], cursor: 13, state: "working", more: false }],
  );
  turn(
    [{ type: "remote_send", requestId: "rq-3", hostId: "host-1", run: codeRun, text: "Add tests too." }],
    [{ type: "remote_result", requestId: "rq-3", outcome: "ok" }],
  );
  turn(
    [{ type: "remote_start", requestId: "rq-4", hostId: "host-1", folder: "~/Developer/app", text: "Fix the build.", mode: "acceptEdits", model: "sonnet" }],
    [
      { type: "remote_result", requestId: "rq-4", outcome: "ok", runId: "run-8" },
      { type: "run_start", runId: "run-8", title: "Fix the build.", at: AT, brief: "Fix the build.", kind: "coding" },
      {
        type: "run_step",
        runId: "run-8",
        stepId: "s1",
        state: "done",
        label: "Found 0 memory results",
        at: AT,
        kind: "memory",
        detail: "Nothing in their notes yet",
      },
    ],
  );
  turn(
    [{ type: "remote_interrupt", requestId: "rq-5", hostId: "host-1", run: codeRun }],
    [{ type: "remote_result", requestId: "rq-5", outcome: "refused", code: "not_allowed", detail: "ended" }],
  );
  // Setting Remote up on a host (rules 1052 and 1053): the one fix for a computer that is not ready, then a computer that is.
  turn(
    [{ type: "remote_setup", requestId: "rq-6", hostId: "host-1", do: "look" }],
    [{ type: "remote_setup_result", requestId: "rq-6", outcome: "ok", state: "signed_out", fix: "sign_in" }],
  );
  // A file of a coding session, one part at a time (rule 1045): the first of two parts, as the host cut it.
  turn(
    [{ type: "remote_file", requestId: "rq-6", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", path: "/Users/me/app/notes.md", part: 1 }],
    [{ type: "remote_file_part", requestId: "rq-6", name: "notes.md", size: 14_251, part: 1, parts: 2, data: "A".repeat(19_000) }],
  );
  // The person's details (rules 827 to 835): asked for, one kept as the primary of its type, then the list after it told to every connection.
  const work = { id: "d-abcdefghij", type: "email" as const, value: "ana@work.example.com", label: "Work", primary: true as const, at: 1_790_000_000_000 };
  turn([{ type: "details_get", opId: "dt-1" }], [{ type: "details", opId: "dt-1", details: [] }]);
  turn(
    [{ type: "detail_op", opId: "dt-2", op: "put", detail: { type: "email", value: "ana@work.example.com", label: "Work" }, primary: true }],
    [
      { type: "details", opId: "dt-2", id: "d-abcdefghij", details: [work] },
      { type: "details", details: [work] },
    ],
  );
  // Your Sylo asks the person to add a login (rules 819 to 824): the request with its site alone, and the device's answer, which names no secret.
  turn(
    [{ type: "vault_answer", requestId: "vrq-AAAAAAAAAAAA", outcome: "done" }],
    [
      {
        type: "vault_request",
        requestId: "vrq-AAAAAAAAAAAA",
        state: "done",
        ask: { what: "login", op: "add", site: "netflix.com" },
        expires: 1_790_000_300_000,
      },
    ],
  );
  turn(
    [{ type: "disconnect_account", connectId: "connect-2", connection: "conn-1" }],
    [{ type: "account_result", connectId: "connect-2", outcome: "disconnected", connection: "conn-1" }],
  );
  turn(
    [],
    [
      {
        type: "connectors",
        connectors: [
          { id: "gmail", offered: true, backend: "composio", levels: ["read", "draft", "act"], move: "off" },
          { id: "outlook", offered: false, move: "off" },
        ],
      },
    ],
  );

  const routineCard: RoutineCardFrame = {
    type: "card",
    cardId: "card-3",
    kind: "routine",
    state: "open",
    schedule: { tz: "Europe/Madrid", at: [420], days: [1, 2, 3, 4, 5] },
    scopes: ["connectors", "core"],
    expires: AT + 86_400_000,
  };
  const listed: ListedRoutine = {
    routine: ROUTINE,
    title: "Morning briefing",
    schedule: routineCard.schedule,
    scopes: [
      { scope: "connectors", epoch: 3 },
      { scope: "core", epoch: 7 },
    ],
    root: "A".repeat(43),
    intent: "A".repeat(43),
    exp: AT + 34_560_000_000,
    state: "active",
    next: AT + 70_000_000,
  };
  turn([], [routineCard, { type: "presence", state: "needs-you", since: AT + 23000 }]);
  turn([{ type: "routine_intent", intent: "qmF2AQ", cardId: "card-3" }], [{ type: "routine_refused", code: "wrong_routine", cardId: "card-3" }]);
  turn(
    [{ type: "routine_intent", intent: "qmF2Ag", cardId: "card-3" }],
    [
      { ...routineCard, state: "signed" },
      { type: "routines", routines: [listed], releases: { since: AT } },
    ],
  );
  const { next, ...paused } = listed;
  turn(
    [{ type: "routine_pause", routine: ROUTINE, paused: true }],
    [{ type: "routines", routines: [{ ...paused, state: "paused" }], releases: { since: AT } }],
  );
  turn([{ type: "routine_run", requestId: "run-1", routine: ROUTINE }], [{ type: "routine_run_result", requestId: "run-1", outcome: "started" }]);
  turn(
    [
      {
        type: "routine_set",
        opId: "set-1",
        routine: ROUTINE,
        replaces: "a".repeat(43),
        title: "Morning plan",
        instructions: "Lay out my day.",
        intent: "qmF2Aw",
      },
    ],
    [{ type: "routine_set_result", opId: "set-1", outcome: "done" }],
  );
  turn(
    [{ type: "place_set", text: "Lisbon, Portugal" }],
    [{ type: "routines", routines: [{ ...paused, state: "paused", place: { text: "Lisbon, Portugal", by: "you" } }], releases: { since: AT } }],
  );
  // Your Sylo's record, a page at a time (rule 156).
  turn(
    [{ type: "diagnostics_list", requestId: "diag-1", before: 12 }],
    [
      {
        type: "diagnostics",
        requestId: "diag-1",
        serverMinor: PROTOCOL_MINOR,
        version: "0f9e8d7c",
        model: true,
        keys: "awake",
        approvals: 0,
        routineCards: 1,
        routines: 1,
        entries: [{ n: 11, at: AT, event: "command.ran", fields: { name: "schedule add", outcome: "card", card: "routine", duration_ms: 40 } }],
        more: false,
      },
    ],
  );

  // The messages around an old one, for a link to it (rules 388 to 390): the page, oldest first, without the thread the request named.
  turn(
    [{ type: "messages_around", requestId: "around-1", seq: 2, thread: "side-1", before: 1, after: 1 }],
    [
      {
        type: "messages_page",
        requestId: "around-1",
        messages: [
          { seq: 1, at: AT, from: "person", text: "Hi", clientMessageId: "msg-1" },
          { seq: 2, at: AT + 500, from: "sylo", text: "Hello!", messageId: "m-1" },
        ],
        found: true,
        moreBefore: false,
        moreAfter: true,
      },
    ],
  );

  // A search of the conversation (rules 509 to 513): the messages of every thread that hold the words, newest first, each with its excerpt.
  turn(
    [{ type: "messages_search", requestId: "search-1", query: "hello" }],
    [
      {
        type: "search_page",
        requestId: "search-1",
        hits: [
          { seq: 4, at: AT + 900, from: "person", thread: "side-1", excerpt: "Hello again", marks: [[0, 5]] },
          { seq: 2, at: AT + 500, from: "sylo", excerpt: "Hello!", marks: [[0, 5]] },
        ],
      },
    ],
  );

  // A take the person said (rules 521 to 535): its parts, the message their words become with the clip beside it, a clip played back, a take
  // that was nothing heard, and the custom words that put the words right.
  turn(
    [{ type: "voice", clientMessageId: "say-1", part: 1, parts: 1, format: "webm", ms: 4200, level: 62, data: "AAECAwQ" }],
    [
      { type: "ack", clientMessageId: "say-1", seq: 6, at: AT + 2000 },
      {
        type: "message",
        seq: 6,
        at: AT + 2000,
        from: "person",
        text: "Remind me to call the dentist",
        clientMessageId: "say-1",
        voice: { ms: 4200, clip: "clip-1" },
      },
    ],
  );
  turn(
    [{ type: "voice_get", requestId: "play-1", clip: "clip-1" }],
    [{ type: "voice_audio", requestId: "play-1", clip: "clip-1", part: 1, parts: 1, format: "webm", data: "AAECAwQ" }],
  );
  turn([{ type: "voice_get", requestId: "play-2", clip: "gone" }], [{ type: "voice_audio", requestId: "play-2", clip: "gone", code: "not_found" }]);
  turn(
    [{ type: "voice", clientMessageId: "say-2", part: 1, parts: 1, format: "wav", ms: 900, level: 3, data: "AAAA" }],
    [{ type: "voice_result", clientMessageId: "say-2", code: "nothing_heard" }],
  );
  // A take written down and not sent (rule 789): the words come back to the connection that sent it, and no message is made.
  turn(
    [{ type: "voice", clientMessageId: "say-3", part: 1, parts: 1, format: "webm", ms: 4200, level: 62, data: "AAECAwQ", draft: true }],
    [{ type: "voice_text", clientMessageId: "say-3", text: "Remind me to call the dentist" }],
  );
  turn(
    [{ type: "profile", name: "Pip", character: "hedgehog", words: [{ word: "Sylo", heard: ["silo"] }] }],
    [{ type: "profile", name: "Pip", character: "hedgehog", words: [{ word: "Sylo", heard: ["silo"] }], at: AT + 3000 }],
  );

  // The person's week of Sparks (rules 576 to 579): a read, and the plan, the Sparks used and given a window, and when it renews.
  turn(
    [{ type: "sparks_get", requestId: "sparks-1" }],
    [{ type: "sparks", requestId: "sparks-1", plan: "free", used: 5_200_000, limit: 250_000_000, renews: AT + 604_800_000 }],
  );

  // The documents your Sylo writes (rules 433 to 440): the library a page at a time, a body, a keep and a delete with the frames that tell every device.
  const document: ArtifactRef = {
    // biome-ignore lint/security/noSecrets: an example document id, not a secret
    id: "k3J9x0Qm1uV2aB7cD4eF5g",
    kind: "document",
    format: "md",
    title: "Weekly report",
    version: 2,
    state: "ready",
    excerpt: "Six things happened.",
    bytes: 24,
    at: new Date(AT).toISOString(),
    changedAt: new Date(AT + 1000).toISOString(),
    kept: false,
  };
  turn([{ type: "artifacts_list", requestId: "lib-1" }], [{ type: "artifacts_page", requestId: "lib-1", artifacts: [document] }]);
  turn(
    [{ type: "artifact_get", requestId: "doc-1", id: document.id, have: 1 }],
    [{ type: "artifact_body", requestId: "doc-1", id: document.id, version: 2, format: "md", text: "# Week\nSix things happened.", bytes: 27 }],
  );
  // A picture goes up in a part, is kept, is named by a send, shown in the message that comes back and read as its thumbnail (rules 546 to 558).
  turn(
    [{ type: "attach_put", opId: "up-1", attach: "photo-1", total: 5, part: 1, parts: 1, name: "Lisbon.jpg", mime: "image/jpeg", data: "aGVsbG8" }],
    [{ type: "attach_result", opId: "up-1", attach: "photo-1", outcome: "done", kind: "image", mime: "image/webp", size: 5, w: 1568, h: 1176 }],
  );
  const attached = { id: "photo-1", kind: "image", name: "Lisbon.jpg", mime: "image/webp", size: 5, w: 1568, h: 1176 } as const;
  turn(
    [{ type: "send", clientMessageId: "att-1", text: "", attachments: ["photo-1"] }],
    [
      { type: "ack", clientMessageId: "att-1", seq: 3, at: AT },
      { type: "message", seq: 3, at: AT, from: "person", clientMessageId: "att-1", text: "", attachments: [attached] },
    ],
  );
  turn(
    [{ type: "attach_get", ids: ["photo-1"], view: "thumb" }],
    [{ type: "attach_body", id: "photo-1", view: "thumb", mime: "image/webp", data: "UklGRgAAAABXRUJQ" }],
  );
  turn(
    [{ type: "artifact_keep", opId: "keep-1", id: document.id, kept: true }],
    [
      { type: "artifact_result", opId: "keep-1", outcome: "done", artifact: { ...document, kept: true } },
      { type: "artifact", artifact: { ...document, kept: true } },
    ],
  );
  turn(
    [{ type: "artifact_delete", opId: "del-1", id: document.id }],
    [
      { type: "artifact_result", opId: "del-1", outcome: "done" },
      { type: "artifact_gone", id: document.id },
    ],
  );

  // Your Sylo's greeting, asked for once the person has set it up (rule 213).
  turn([{ type: "greet", opId: "greet-1" }], [{ type: "greeting_result", opId: "greet-1", outcome: "started" }]);

  // The guided start's marker, and skipping a step of it (rules 285 and 290).
  turn(
    [{ type: "onboarding_answer", opId: "onb-1", step: "email", answer: "skip" }],
    [
      { type: "onboarding_result", opId: "onb-1", outcome: "done" },
      { type: "onboarding", email: "skipped", import: "asked" },
    ],
  );

  // The person's feed (rules 326 to 336): the marker and brief, a page, an update asked for, a delete and its undo with the frames that tell
  // every device before the answer to the one that asked.
  const feedPost: FeedWirePost = {
    // biome-ignore lint/security/noSecrets: a ulid, as every post's id is.
    id: "01J9Z3K8M0Q5R7S2T4V6W8X00A",
    edition: { id: "e-1", kind: "daily", localDate: "2026-10-20" },
    topic: { label: "Football", icon: "football" },
    title: "Example FC win",
    body: "Example FC won 2-1 on Sunday.",
    sources: [{ url: "https://example.com/story", title: "Example FC win", site: "example.com" }],
    media: [],
    why: { text: "I put this here because you follow football.", basis: [{ kind: "brief" }] },
    createdAt: "2026-10-20T07:00:00.000Z",
  };
  turn(
    [],
    [
      { type: "feed", store: "store-a", count: 1, changed: AT, generating: false },
      { type: "feed_brief", brief: { text: "Football", edited: false, at: "1970-01-01T00:00:00.000Z" } },
    ],
  );
  turn([{ type: "feed_list", requestId: "feed-1" }], [{ type: "feed_page", requestId: "feed-1", posts: [feedPost], more: false, store: "store-a" }]);
  turn(
    [{ type: "feed_refresh", opId: "feed-op-1", trigger: "pull" }],
    [
      { type: "feed", store: "store-a", count: 1, changed: AT, generating: true },
      { type: "feed_result", opId: "feed-op-1", outcome: "done", started: true },
    ],
  );
  turn(
    [{ type: "feed_brief_set", opId: "feed-op-2", text: "Football and tennis" }],
    [
      { type: "feed_brief", brief: { text: "Football and tennis", edited: true, at: "2026-10-20T08:00:00.000Z" } },
      { type: "feed_result", opId: "feed-op-2", outcome: "done", started: false, why: "running" },
    ],
  );
  turn(
    [{ type: "feed_delete", opId: "feed-op-3", post: feedPost.id }],
    [
      { type: "feed_post", post: { id: feedPost.id, deletedAt: "2026-10-20T09:00:00.000Z" } },
      { type: "feed", store: "store-a", count: 0, changed: AT + 1, after: AT, generating: false },
      { type: "feed_result", opId: "feed-op-3", outcome: "done" },
    ],
  );
  turn(
    [{ type: "feed_restore", opId: "feed-op-4", post: feedPost.id }],
    [
      { type: "feed_post", post: feedPost },
      { type: "feed", store: "store-a", count: 1, changed: AT + 2, after: AT + 1, generating: false },
      { type: "feed_result", opId: "feed-op-4", outcome: "done" },
    ],
  );

  // The ideas (rules 493 to 503): the list asked for, an idea taken up with the list told first and the answer after it, a thumb, and an op refused.
  const idea: IdeaWire = {
    // biome-ignore lint/security/noSecrets: an id, which only looks random.
    id: "01J9Z3K8M0Q5R7S2T4V6W8X00A",
    section: "time",
    icon: "newspaper",
    title: "I can draft your reply to Kunwar tonight",
    body: "His follow-up about the offsite budget is still unanswered.",
    why: "I picked this because you wrote that Kunwar is waiting on the offsite figures.",
    does: [{ name: "A draft reply", line: "Short, in your voice, ready to read." }],
    basis: [{ kind: "note", line: "From Mepedia: Kunwar is waiting on the offsite budget figures" }],
    createdAt: AT,
    expiresAt: AT + 86_400_000,
  };
  turn([{ type: "ideas_list", requestId: "ideas-1" }], [{ type: "ideas", requestId: "ideas-1", store: "store-a", generating: true, ideas: [idea] }]);
  turn(
    [{ type: "idea_state", opId: "idea-op-1", idea: idea.id, state: "chatted" }],
    [
      { type: "ideas", store: "store-a", generating: false, ideas: [] },
      { type: "idea_result", opId: "idea-op-1", outcome: "done" },
    ],
  );
  turn(
    [{ type: "idea_rate", opId: "idea-op-2", idea: idea.id, rating: "none" }],
    [{ type: "idea_result", opId: "idea-op-2", outcome: "refused", code: "not_found" }],
  );

  // The feed's pictures and moves (rules 478 to 485): a move told with both posts that traded places, then the pictures asked for and given.
  // biome-ignore lint/security/noSecrets: an id, which only looks random.
  const second: FeedWirePost = { ...feedPost, id: "01J9Z3K8M0Q5R7S2T4V6W8X00B", createdAt: "2026-10-20T06:00:00.000Z", title: "Another headline" };
  // biome-ignore lint/security/noSecrets: ids, which only look random.
  const [picture, absent] = ["01J9Z3K8M0Q5R7S2T4V6W8X0P1", "01J9Z3K8M0Q5R7S2T4V6W8X0P2"] as const;
  turn(
    [{ type: "feed_move", opId: "feed-op-5", post: second.id, how: "up" }],
    [
      { type: "feed_post", post: { ...second, place: Date.parse(feedPost.createdAt) } },
      { type: "feed_post", post: { ...feedPost, place: Date.parse(second.createdAt) } },
      { type: "feed", store: "store-a", count: 2, changed: AT + 3, after: AT + 2, generating: false },
      { type: "feed_result", opId: "feed-op-5", outcome: "done" },
    ],
  );
  // A thumbs up on a post (rule 964): told to no connection, answered with its result.
  turn([{ type: "feed_rate", opId: "feed-op-6", post: second.id, rating: "up" }], [{ type: "feed_result", opId: "feed-op-6", outcome: "done" }]);
  turn(
    [{ type: "feed_media_get", ids: [picture, absent] }],
    [
      { type: "feed_media", id: picture, mime: "image/webp", data: "UklGRhYAAABXRUJQ" },
      { type: "feed_media", id: absent, gone: true },
    ],
  );

  // The person's notes: a page, each op with the frames that tell every device of its change, and the answer to the device that asked.
  const kept = { note: 2, version: 1, at: AT + 24000, by: "you", text: "The spare key is with Ana next door" } as const;
  turn([], [{ type: "notes", store: "store-a", count: 1, changed: AT + 1 }]);
  turn(
    [{ type: "notes_list", requestId: "list-1" }],
    [
      {
        type: "notes_page",
        requestId: "list-1",
        notes: [{ note: 1, version: 1, at: AT, by: "sylo", text: "Ana's birthday is 12 May", seq: 1 }],
        more: false,
        store: "store-a",
      },
    ],
  );
  turn(
    [{ type: "note_add", opId: "op-1", text: "The spare key is with Ana next door" }],
    [
      { type: "note", ...kept, cause: "device" },
      { type: "notes", store: "store-a", count: 2, changed: AT + 2, after: AT + 1 },
      { type: "note_result", opId: "op-1", outcome: "done", notes: [2] },
    ],
  );
  turn(
    [{ type: "note_edit", opId: "op-2", store: "store-a", note: 2, version: 1, topic: "Home" }],
    [
      { type: "note", ...kept, version: 2, topic: "Home", cause: "device" },
      { type: "notes", store: "store-a", count: 2, changed: AT + 3, after: AT + 2 },
      { type: "note_result", opId: "op-2", outcome: "done", notes: [2] },
    ],
  );
  turn(
    [{ type: "notes_remove", opId: "op-3", store: "store-a", notes: [{ note: 2, version: 2 }] }],
    [
      { type: "note", note: 2, version: 3, gone: AT + 25000, cause: "device" },
      { type: "notes", store: "store-a", count: 1, changed: AT + 4, after: AT + 3 },
      { type: "note_result", opId: "op-3", outcome: "done", notes: [2] },
    ],
  );
  turn(
    [{ type: "note_restore", opId: "op-4", store: "store-a", note: 2, text: "The spare key is with Ana next door", topic: "Home" }],
    [
      { type: "note", ...kept, version: 4, topic: "Home", cause: "device" },
      { type: "notes", store: "store-a", count: 2, changed: AT + 5, after: AT + 4 },
      { type: "note_result", opId: "op-4", outcome: "done", notes: [2] },
    ],
  );
  turn(
    [{ type: "notes_import", opId: "op-5", batch: "import-1", from: "paste", lines: ["Allergic to penicillin"] }],
    [
      { type: "note", note: 3, version: 1, at: AT + 26000, by: "import", text: "Allergic to penicillin", from: "paste", batch: "import-1", cause: "device" },
      { type: "notes", store: "store-a", count: 3, changed: AT + 6, after: AT + 5 },
      { type: "note_result", opId: "op-5", outcome: "done", notes: [3], same: 0, leftOut: 0 },
    ],
  );
  turn(
    [{ type: "notes_label", opId: "op-9", store: "store-a", batch: "import-1" }],
    [
      {
        type: "note",
        note: 3,
        version: 2,
        at: AT + 26000,
        by: "import",
        text: "Allergic to penicillin",
        from: "paste",
        batch: "import-1",
        about: [{ name: "penicillin", kind: "concept" }],
        cause: "device",
      },
      { type: "notes", store: "store-a", count: 3, changed: AT + 7, after: AT + 6 },
      { type: "note_result", opId: "op-9", outcome: "done", count: 1, subjects: 1, inUse: 1, missed: 0 },
    ],
  );
  turn([], [{ type: "keeping", version: 0, remember: true, say: true, leaveOut: [], store: "store-a" }]);
  turn(
    [
      {
        type: "keeping_set",
        opId: "op-6",
        keeping: { remember: false, say: true, leaveOut: ["health", "my ex-husband"] },
        version: 0,
        store: "store-a",
      },
    ],
    [
      { type: "keeping", version: 1, remember: false, say: true, leaveOut: ["health", "my ex-husband"], at: AT + 27000, store: "store-a" },
      { type: "keeping_result", opId: "op-6", outcome: "done" },
    ],
  );
  // The person's pages (rules 186 to 195): the list, one page whole, the person's edit and removal with the frames that tell every
  // device, and the page as it is before an edit from an older version is refused.
  const ana = { page: "AAECAwQFBgcICQoLDA0ODw", address: "person/ana", title: "Ana", by: "you", at: AT + 30000 } as const;
  const article = "Ana designs lamps.[^n1]";
  turn([], [{ type: "pages", store: "store-a", count: 0, changed: 0 }]);
  turn(
    [{ type: "page_edit", opId: "op-7", store: "store-a", version: 0, article, subject: { name: "Ana", kind: "person" } }],
    [
      { type: "page", ...ana, version: 1, size: article.length },
      { type: "pages", store: "store-a", count: 1, changed: AT + 8, after: 0 },
      { type: "page_result", opId: "op-7", outcome: "done", page: ana.page, version: 1 },
    ],
  );
  turn(
    [{ type: "pages_list", requestId: "list-2" }],
    [{ type: "pages_page", requestId: "list-2", pages: [{ ...ana, version: 1, size: article.length }], more: false, store: "store-a" }],
  );
  turn(
    [{ type: "page_get", requestId: "get-1", address: "person/ana" }],
    [{ type: "page_article", requestId: "get-1", store: "store-a", ...ana, article, version: 1, pins: 1, conflicts: 0 }],
  );
  turn(
    [{ type: "page_edit", opId: "op-8", store: "store-a", version: 2, article: "Ana.", page: ana.page }],
    [
      { type: "page_article", opId: "op-8", store: "store-a", ...ana, article, version: 1, pins: 1, conflicts: 0 },
      { type: "page_result", opId: "op-8", outcome: "refused", code: "changed" },
    ],
  );
  turn(
    [{ type: "page_remove", opId: "op-9", store: "store-a", page: ana.page, version: 1 }],
    [
      { type: "page", page: ana.page, version: 2, gone: AT + 31000 },
      { type: "pages", store: "store-a", count: 0, changed: AT + 9, after: AT + 8 },
      { type: "page_result", opId: "op-9", outcome: "done", page: ana.page, version: 2 },
    ],
  );
  // Your Sylo's turn writes a page: the `page` and `pages` that tell it, then its receipt (rules 201 to 203).
  turn(
    [],
    [
      { type: "page", ...ana, by: "sylo", version: 3, size: article.length },
      { type: "pages", store: "store-a", count: 1, changed: AT + 10, after: AT + 9 },
      { type: "page_receipt", page: ana.page, version: 3, change: "made", cause: "turn", turn: "turn-1", seq: 2 },
    ],
  );
  // A sync tells the card again, with how the page stands now (rules 860 to 866), to a connection of the minor that added it.
  const receiptSocket = new Socket();
  pass(
    new TestClient(receiptSocket),
    clientServer(receiptSocket, RECEIPTS_MINOR),
    [{ type: "hello", minor: RECEIPTS_MINOR, afterSeq: 2 }],
    [
      { type: "welcome", minor: RECEIPTS_MINOR, latestSeq: 2, serverMinor: RECEIPTS_MINOR },
      { type: "receipt", kind: "page", target: ana.page, change: "made", version: 3, at: AT + 10, turn: "turn-1", seq: 2, standing: "gone" },
    ],
  );
  // The person sets a page's importance: from then on it is theirs, told with the page's line (rules 385 and 386).
  turn(
    [{ type: "page_importance", opId: "op-11", store: "store-a", page: ana.page, version: 3, importance: 90 }],
    [
      { type: "page", ...ana, by: "sylo", version: 4, size: article.length, importance: 90, importanceBy: "you" },
      { type: "pages", store: "store-a", count: 1, changed: AT + 11, after: AT + 10 },
      { type: "page_result", opId: "op-11", outcome: "done", page: ana.page, version: 4 },
    ],
  );
  // The sources facts cite (rules 359 to 379): the list, one source whole, the person's forgetting everything from one with the frames that
  // tell every device, and a note that carries its citations, its mark and its typed fact.
  const mine = { source: "AAECAwQFBgcICQoLDA0ODw", kind: "message", at: AT + 31000, version: 1, state: "kept", facts: 1, anchor: { seq: 2 } } as const;
  turn(
    [],
    [
      {
        type: "note",
        note: 5,
        version: 1,
        at: AT + 31000,
        by: "sylo",
        text: "Birthday is 3 November",
        seq: 2,
        cause: "turn",
        turn: "turn-1",
        sources: [{ source: mine.source, quote: "my birthday is 3 November" }],
        key: "birthday",
        value: "--11-03",
        sensitive: true,
        importance: 70,
        confidence: 90,
        seen: 2,
        lastSeen: AT + 31000,
      },
      { type: "notes", store: "store-a", count: 5, changed: AT + 11, after: AT + 7 },
      { type: "source", ...mine },
      { type: "sources", store: "store-a", count: 1, changed: AT + 12, after: 0 },
    ],
  );
  // A kind this version doesn't name is a source like any other, and a source may carry a media type and a title (rule 359).
  const paper = {
    source: "AAECAwQFBgcICQoLDA0OEA",
    kind: "document",
    at: AT + 30500,
    version: 1,
    state: "kept",
    facts: 0,
    mime: "application/pdf",
    title: "Lease",
  } as const;
  turn([{ type: "sources_list", requestId: "list-3" }], [{ type: "sources_page", requestId: "list-3", sources: [mine, paper], more: false, store: "store-a" }]);
  turn(
    [{ type: "source_get", requestId: "get-2", source: mine.source, store: "store-a" }],
    [{ type: "source_view", requestId: "get-2", store: "store-a", source: mine }],
  );
  turn(
    [{ type: "source_forget", opId: "op-10", store: "store-a", source: mine.source, facts: 1 }],
    [
      { type: "notes", store: "store-a", count: 4, changed: AT + 13, after: AT + 11, removed: { source: mine.source } },
      { type: "sources", store: "store-a", count: 0, changed: AT + 14, after: AT + 12, removed: { source: mine.source } },
      { type: "note_result", opId: "op-10", outcome: "done", count: 1 },
    ],
  );
  // A paste brought in as a source, in two parts, the person's message about it, its words read back by part, and then deleted (rules 447 to 469).
  const pasted = {
    source: "AAECAwQFBgcICQoLDA0OEQ",
    kind: "import",
    at: AT + 31500,
    version: 1,
    state: "kept",
    facts: 0,
    anchor: { seq: 11 },
    from: "chatgpt",
    recognised: "sure",
    hasBody: true,
    extraction: {
      state: "reading",
      chunks: 1,
      done: 0,
      facts: 0,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
    },
  } as const;
  const first = {
    type: "source_import",
    opId: "op-11",
    import: "paste-1",
    from: "chatgpt",
    recognised: "sure",
    total: 15,
    part: 1,
    parts: 2,
    text: "I like tea.",
  } as const;
  turn([first], [{ type: "source_import_result", opId: "op-11", outcome: "done", received: 1 }]);
  turn(
    [{ ...first, opId: "op-12", part: 2, text: "Sure." }],
    [
      { type: "source", ...pasted },
      { type: "sources", store: "store-a", count: 1, changed: AT + 15, after: AT + 14 },
      {
        type: "run_start",
        runId: "import-AAECAwQFBgcICQoLDA0OEQ",
        title: "Adding memories from ChatGPT",
        at: AT + 31500,
        kind: "import",
        progress: 0,
      },
      {
        type: "message",
        seq: 11,
        at: AT + 31500,
        from: "person",
        text: "Pasted 2 lines from ChatGPT",
        clientMessageId: "paste-1",
        runId: "import-AAECAwQFBgcICQoLDA0OEQ",
        kind: "import",
        source: pasted.source,
      },
      { type: "source_import_result", opId: "op-12", outcome: "done", received: 2, source: pasted.source, store: "store-a" },
    ],
  );
  turn(
    [{ type: "source_get", requestId: "get-3", source: pasted.source, store: "store-a", part: 1 }],
    [{ type: "source_view", requestId: "get-3", store: "store-a", source: pasted, body: { part: 1, parts: 1, text: "I like tea.Sure." } }],
  );
  turn(
    [{ type: "source_delete", opId: "op-13", store: "store-a", source: pasted.source }],
    [
      { type: "notes", store: "store-a", count: 4, changed: AT + 16 },
      {
        type: "source",
        source: pasted.source,
        kind: "import",
        at: pasted.at,
        version: 2,
        state: "deleted",
        deletedAt: AT + 32000,
        facts: 0,
        anchor: { seq: 11 },
        from: "chatgpt",
        recognised: "sure",
      },
      { type: "sources", store: "store-a", count: 1, changed: AT + 17, after: AT + 15 },
      { type: "note_result", opId: "op-13", outcome: "done" },
    ],
  );
  // A turn names itself on its change, on each delta and on its message; a run's delta names the run (rule 172).
  turn(
    [],
    [
      { type: "note", note: 4, version: 1, at: AT + 28000, by: "sylo", text: "Prefers a window seat", seq: 2, cause: "turn", turn: "turn-1" },
      { type: "notes", store: "store-a", count: 4, changed: AT + 7, after: AT + 6 },
      { type: "delta", messageId: "m-9", text: "Noted.", turn: "turn-1" },
      { type: "message", seq: 9, at: AT + 28500, from: "sylo", text: "Noted.", messageId: "m-9", turn: "turn-1" },
      { type: "delta", messageId: "m-10", text: "Found three.", runId: "run-1" },
      { type: "message", seq: 10, at: AT + 29000, from: "sylo", text: "Found three.", messageId: "m-10", runId: "run-1" },
    ],
  );
  // The person's autonomy level, set from a device; a confirm card asked under conservative, and the person's yes (rules 222 to 231).
  turn([], [{ type: "autonomy", version: 0, level: "proactive", acts: "proactive", store: "store-a" }]);
  turn(
    [{ type: "autonomy_set", opId: "op-7", level: "conservative", version: 0, store: "store-a" }],
    [
      { type: "autonomy", version: 1, level: "conservative", acts: "conservative", at: AT + 30000, store: "store-a" },
      { type: "autonomy_result", opId: "op-7", outcome: "done" },
      { type: "confirm_card", cardId: "card-9", state: "open", what: "command", command: "note add", flags: { text: "Window seat" }, expires: AT + 210000 },
    ],
  );
  turn(
    [{ type: "confirm_answer", cardId: "card-9", yes: true }],
    [
      {
        type: "confirm_card",
        cardId: "card-9",
        state: "confirmed",
        what: "command",
        command: "note add",
        flags: { text: "Window seat" },
        expires: AT + 210000,
      },
    ],
  );

  // The person's sticker book: a celebration seen, and the recovery words claimed (rules 238 to 245).
  const earned = { id: "hello-connected", at: AT + 31000, seen: false, species: "hedgehog" };
  turn([], [{ type: "stickers", earned: [earned], offered: ["hello-connected", "hello-kept-words"], introduced: false }]);
  turn(
    [{ type: "stickers_seen", opId: "op-8", ids: ["hello-connected"], introduced: true }],
    [
      { type: "stickers", earned: [{ ...earned, seen: true }], offered: ["hello-connected", "hello-kept-words"], introduced: true },
      { type: "sticker_result", opId: "op-8", outcome: "done" },
    ],
  );
  turn([{ type: "sticker_claim", opId: "op-9", id: "day-sent" }], [{ type: "sticker_result", opId: "op-9", outcome: "refused", code: "not_claimable" }]);

  // The person's to-do list: a button's message sent and the item ticked, then an order the server can't read (rules 350 to 353).
  const todo = { id: "t-aaaaaaaaaa", starter: "import", addedAt: AT + 31500, state: "todo" } as const;
  turn([], [{ type: "todos", items: [todo], order: ["t:t-aaaaaaaaaa"], offered: ["import"] }]);
  turn(
    [{ type: "todo_op", opId: "op-10", op: "set", id: "t-aaaaaaaaaa", done: true, via: "chat" }],
    [
      { type: "todos", items: [{ ...todo, state: "done", doneAt: AT + 31600, by: "chat" }], order: ["t:t-aaaaaaaaaa"], offered: ["import"] },
      { type: "todo_result", opId: "op-10", outcome: "done" },
    ],
  );
  turn(
    [{ type: "todo_op", opId: "op-11", op: "order", keys: ["t:t-aaaaaaaaaa"] }],
    [{ type: "todo_result", opId: "op-11", outcome: "refused", code: "unavailable" }],
  );
  // Your Sylo's journal: its counts in the sync, an entry as it is written, a page of days, one day's entries, a run's detail, and a refusal (rules 312 to 325).
  const entry = {
    id: "j7",
    at: AT + 31500,
    day: "2026-10-06",
    kind: "task.finished",
    ref: { run: "run-1" },
    p: { title: "Lisbon flights", outcome: "Booked" },
  } as const;
  turn(
    [],
    [
      { type: "journal", today: "2026-10-06", count: 3, notable: 2, newestAt: AT + 31500 },
      { type: "journal_entry", entry },
    ],
  );
  turn(
    [{ type: "journal_list", opId: "op-20" }],
    [
      {
        type: "journal_page",
        opId: "op-20",
        days: [
          { day: "2026-10-06", count: 3, notable: 2, entries: [entry] },
          { day: "2026-10-05", count: 4, notable: 4, summary: "I sent your expenses.", summaryAt: AT },
        ],
        more: true,
      },
    ],
  );
  turn([{ type: "journal_day", opId: "op-21", day: "2026-10-05", before: 9 }], [{ type: "journal_result", opId: "op-21", code: "no_keys" }]);
  // The Journal's items and period summaries: a day's items with its summary, a week, and the content-free word that something changed (rules 1046 to 1050).
  const dentist = {
    id: "i7",
    day: "2026-10-06",
    at: AT + 31000,
    updatedAt: AT + 31200,
    ask: "Book a dentist",
    done: "Booked Dr Lee for Friday at 9",
    state: "done",
    n: 1,
    source: { app: "chat", by: "person", seq: 12 },
  } as const;
  const daySummary = {
    kind: "day" as const,
    key: "2026-10-06",
    headline: "Dentist booked",
    bullets: ["Booked Dr Lee for Friday at 9"],
    stillOpen: [],
    at: AT + 32000,
  };
  turn(
    [{ type: "journal_items_get", opId: "op-40", day: "2026-10-06" }],
    [{ type: "journal_items", opId: "op-40", day: "2026-10-06", items: [dentist], more: false, summary: daySummary }],
  );
  turn(
    [{ type: "journal_period_get", opId: "op-41", kind: "week", key: "2026-10-05" }],
    [
      {
        type: "journal_period",
        opId: "op-41",
        kind: "week",
        key: "2026-10-05",
        state: "ready",
        summary: { ...daySummary, kind: "week" as const, key: "2026-10-05" },
        days: [{ day: "2026-10-06", count: 1, groups: { chat: 1 } }],
        parts: [{ kind: "day", key: "2026-10-06", headline: "Dentist booked", count: 1 }],
      },
    ],
  );
  turn([], [{ type: "journal_changed", days: ["2026-10-06"], periods: [{ kind: "week", key: "2026-10-05" }] }]);
  turn(
    [{ type: "run_detail_get", opId: "op-22", runId: "run-1" }],
    [
      {
        type: "run_detail",
        opId: "op-22",
        runId: "run-1",
        title: "Lisbon flights",
        steps: [{ stepId: "s1", state: "done", label: "Looked at fares", at: AT }],
        startedAt: AT,
      },
    ],
  );
  // The browser tasks that ended most recently (rules 637 and 638): a read, then the tasks, newest first, with the sites each reached.
  turn(
    [{ type: "browser_tasks_get", opId: "op-23" }],
    [
      {
        type: "browser_tasks",
        opId: "op-23",
        tasks: [
          { runId: "run-1", title: "Lisbon flights", startedAt: AT, endedAt: AT + 60_000, outcome: "done", sites: ["www.tap.pt", "www.kayak.com"] },
          { runId: "run-0", title: "Opening hours", startedAt: AT - 90_000, endedAt: AT - 30_000, outcome: "stopped", sites: [] },
        ],
      },
    ],
  );
  turn([{ type: "browser_tasks_get", opId: "op-24" }], [{ type: "journal_result", opId: "op-24", code: "busy" }]);
  // The person's own activity log (rules 682 to 686): a read, a page newest first with the rest behind it, then a refusal.
  turn(
    [{ type: "activity_list", opId: "op-25", limit: 2 }],
    [
      {
        type: "activity_page",
        opId: "op-25",
        events: [
          { seq: 9, event: { at: AT, actor: "sylo", action: "sylo.edit", kind: "note", item: "12", outcome: "done" } },
          { seq: 8, event: { at: AT - 1000, actor: "person", action: "vault.add", kind: "login", site: "example.com", outcome: "done" } },
        ],
        more: true,
      },
    ],
  );
  turn([{ type: "activity_list", opId: "op-26", before: 8 }], [{ type: "journal_result", opId: "op-26", code: "no_keys" }]);
  // The devices' own diagnostic log (rules 809 to 814): a device's entries, never answered; a read, a page newest first, then a refusal.
  turn(
    [{ type: "client_log", app: { platform: "android", version: "4.0.3" }, entries: [{ at: AT, level: "warn", event: "frame.slow", fields: { ms: 412 } }] }],
    [],
  );
  turn(
    [{ type: "client_log_list", opId: "op-27", limit: 2 }],
    [
      {
        type: "client_log_page",
        opId: "op-27",
        entries: [{ seq: 4, device: "dev-1", app: { platform: "android", version: "4.0.3" }, at: AT, level: "warn", event: "frame.slow", fields: { ms: 412 } }],
        more: false,
      },
    ],
  );
  turn([{ type: "client_log_list", opId: "op-28", before: 4 }], [{ type: "journal_result", opId: "op-28", code: "no_keys" }]);
  // Reminders (rules 877 to 881): the server tells the set, a device cancels one and is told the set again.
  turn([], [{ type: "reminders", reminders: [{ id: "m-abcdefg234", at: AT + 60000, zone: "Europe/Lisbon", repeat: "daily", text: "Call mom" }] }]);
  turn([{ type: "reminder_cancel", id: "m-abcdefg234" }], [{ type: "reminders", reminders: [] }]);
  // Task stills (rules 867 to 872): a device says it shows them, never answered; a still comes later, sealed.
  turn([{ type: "thumbs", on: true }], []);
  turn([], [{ type: "thumb", runId: "run-1", at: AT, w: 128, h: 72, sealed: "AQIDBAUG" }]);
  turn([{ type: "thumbs", on: false }], []);
  // The app hidden for a short trip and in front again (rule 1018): said by the device, never answered.
  turn([{ type: "visibility", hidden: true }], []);
  turn([{ type: "visibility", hidden: false }], []);
  // A task's last page at near full size (rules 890 to 892): a device asks, and is told the still or that there is none.
  turn([{ type: "still_get", runId: "run-1" }], [{ type: "still", runId: "run-1", at: AT, w: 744, h: 1405, sealed: "AQIDBAUG" }]);
  turn([{ type: "still_get", runId: "run-2" }], [{ type: "still_none", runId: "run-2" }]);
  // The inbox watch's switch (rules 894 and 895): a device turns it on and is told, then off, then refused for want of a mail account.
  turn([{ type: "watch_set", opId: "op-40", on: true }], [{ type: "watch_result", opId: "op-40", outcome: "done" }]);
  turn([{ type: "watch_set", opId: "op-41", on: false }], [{ type: "watch_result", opId: "op-41", outcome: "done" }]);
  turn([{ type: "watch_set", opId: "op-42", on: true }], [{ type: "watch_result", opId: "op-42", outcome: "refused", code: "no_mail" }]);
  // The person's own model (rules 900 to 909): a device checks a key and is told what it can run, sets the choice, and is told it as it stands.
  turn(
    // biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
    [{ type: "model_key_check", opId: "op-43", provider: "openrouter", apiKey: "sk-or-v1-EXAMPLE-0123456789abcdef" }],
    [{ type: "model_result", opId: "op-43", outcome: "done", models: [{ id: "vendor/model-one", recommended: true }] }],
  );
  turn(
    [{ type: "model_set", opId: "op-44", version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", fallback: true }],
    [
      {
        type: "model_settings",
        version: 1,
        at: AT,
        use: "key",
        provider: "openrouter",
        model: "vendor/model-one",
        tail: "cdef",
        fallback: true,
        offered: ["openrouter"],
      },
      { type: "model_result", opId: "op-44", outcome: "done" },
    ],
  );
  // The person's ChatGPT plan (rules 940 to 942): a device asks for a code and is told it, stops one, and hands over a sign-in it ran itself.
  turn(
    [{ type: "model_link_start", opId: "op-45", provider: "chatgpt" }],
    [
      {
        type: "model_link",
        opId: "op-45",
        provider: "chatgpt",
        step: "code",
        code: "ABCD-EF12",
        url: "https://auth.openai.com/codex/device",
        expiresAt: AT + 900_000,
      },
    ],
  );
  turn([{ type: "model_link_cancel", opId: "op-45" }], [{ type: "model_link", opId: "op-45", provider: "chatgpt", step: "failed", reason: "cancelled" }]);
  turn(
    [
      {
        type: "model_link_give",
        opId: "op-46",
        provider: "chatgpt",
        clientId: "app_made_up_1",
        accessToken: "made-up-access-token",
        refreshToken: "made-up-refresh-token",
        scope: "openid offline_access chatgpt.tokens.use.direct",
      },
    ],
    [{ type: "model_link", opId: "op-46", provider: "chatgpt", step: "done" }],
  );
  // A full device's event for the audit trail, never answered (rule 654).
  turn([{ type: "audit_event", event: { at: AT, actor: "person", action: "vault.add", kind: "login", site: "example.com", outcome: "done" } }], []);
  turn([], [{ type: "journal_summary", day: "2026-10-06", summary: "Today I booked your flight.", at: AT + 32000 }]);

  // The device list, live: a browser's login, then a device another one removed (rules 256 and 258).
  turn(
    [],
    [
      {
        type: "devices",
        devices: [{ device: PHONE, seen: AT + 32000 }, { device: LAPTOP }],
        logins: [{ grant: GRANT_ID, device: PHONE, exp: AT + 43_200_000, first: AT + 32000, open: 1 }],
      },
      { type: "device_removed", device: LAPTOP, at: AT + 33000 },
    ],
  );

  // A key page's vault connection, on a server that speaks the capability it names (rules 1077 and 1078): its hello, the welcome's challenge, its
  // proof, the unlock and the lock, and a proof that was refused.
  const keysSocket = new Socket();
  const keys = new TestClient(keysSocket);
  const vaultSide = vaultServer(keysSocket);
  pass(
    keys,
    vaultSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-keys/1.0.0", caps: ["web_vault"] }],
    [{ type: "welcome", minor: CAPS_MINOR, activationKey: "a".repeat(32), serverMinor: CAPS_MINOR, caps: ["web_vault"], challenge: "v".repeat(43) }],
  );
  expect(vaultSide.phase).toBe("vault");
  pass(keys, vaultSide, [{ type: "vault_proof", proof: "QUJDRA" }], [{ type: "vault_state", unlocked: false }]);
  expect(vaultSide.phase).toBe("open");
  pass(keys, vaultSide, [{ type: "vault_unlock", statement: "QUJDRA", resume: "QUJDRA" }], [{ type: "vault_state", unlocked: true, until: AT + 43_200_000 }]);
  pass(keys, vaultSide, [{ type: "vault_lock" }], [{ type: "vault_state", unlocked: false }]);
  pass(keys, vaultSide, [{ type: "vault_unlock", statement: "QUJDRA", resume: "QUJDRA" }], [{ type: "vault_refused", code: "expired" }]);

  // A device that said `task_card_ops`: Try again on a task card starts a run again, and the server sends no answer (change task_card_ops).
  const retrySocket = new Socket();
  const retrier = new TestClient(retrySocket);
  const retrySide = importServer(retrySocket);
  pass(
    retrier,
    retrySide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-chat/0.1.0", caps: ["task_card_ops"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["task_card_ops"] }],
  );
  pass(retrier, retrySide, [{ type: "run_retry", runId: "run-1" }], []);

  // A device that said `custom_connectors`: it probes an MCP server's address, then connects the proposal the probe made (rules 1148 and 1149).
  const customSocket = new Socket();
  const customer = new TestClient(customSocket);
  const customSide = importServer(customSocket);
  pass(
    customer,
    customSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-chat/0.1.0", caps: ["custom_connectors"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["custom_connectors"] }],
  );
  pass(customer, customSide, [{ type: "custom_probe", probeId: "probe-1", url: "https://mcp.example.com/mcp" }], []);
  pass(customer, customSide, [{ type: "custom_connect", connectId: "connect-4", return: "web", proposalId: "A".repeat(22) }], []);
  pass(
    customer,
    customSide,
    [],
    [
      {
        type: "custom_proposed",
        probeId: "probe-1",
        proposalId: "A".repeat(22),
        title: "Example",
        endpointHost: "mcp.example.com",
        kind: "remote",
        runs: "sylo",
        tools: 1,
        toolNames: ["search"],
        by: "person",
        expires: AT + 600_000,
      },
      { type: "custom_consent", connectId: "connect-4", url: "https://auth.example.com/authorize?state=route.nonce", expires: AT + 600_000 },
    ],
  );

  // A device that said `history_import`: a history body sent whole, and Carry on for a source that is no stopped deep import, refused as gone (change history_import).
  const importSocket = new Socket();
  const importer = new TestClient(importSocket);
  const importSide = importServer(importSocket);
  pass(
    importer,
    importSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-chat/0.1.0", caps: ["history_import"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["history_import"] }],
  );
  pass(
    importer,
    importSide,
    [
      {
        type: "source_import",
        opId: "op-20",
        import: "HHHHHHHHHHHHHHHHHHHHA1",
        from: "chatgpt",
        recognised: "sure",
        total: 10,
        part: 1,
        parts: 1,
        text: "0123456789",
        history: true,
      },
    ],
    [{ type: "source_import_result", opId: "op-20", outcome: "done", received: 1 }],
  );
  pass(
    importer,
    importSide,
    [{ type: "source_resume", opId: "op-21", store: "store-a", source: "AAECAwQFBgcICQoLDA0OEQ" }],
    [{ type: "note_result", opId: "op-21", outcome: "refused", code: "gone" }],
  );

  // A browser's companion connection: its hello, the welcome's challenge, its grant and proof, what only a full device sends, and how its
  // grant ends (rules 250 to 255); and another browser whose proof is refused.
  const browserSocket = new Socket();
  const browser = new TestClient(browserSocket);
  const companionSide = companionServer(browserSocket);
  const challenge = "c".repeat(43);
  pass(
    browser,
    companionSide,
    [{ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 2, client: "sylo-web/1.0.0" }],
    [{ type: "welcome", minor: PROTOCOL_MINOR, activationKey: "a".repeat(32), serverMinor: PROTOCOL_MINOR, challenge }],
  );
  expect(companionSide.phase).toBe("companion");
  // Once the proof verifies, welcome again with the transcript's position, then the sync.
  pass(
    browser,
    companionSide,
    [{ type: "companion", grant: "Z3JhbnQ", proof: "cHJvb2Y" }],
    [
      { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 2, activationKey: "a".repeat(32), serverMinor: PROTOCOL_MINOR },
      { type: "presence", state: "idle", since: AT + 34000 },
    ],
  );
  expect(companionSide.phase).toBe("open");
  browser.send({ type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw" });
  expect(companionSide.read()).toEqual([]);
  const refused = browser.read();
  expect(refused).toEqual([{ type: "error", code: "device_required", version: PROTOCOL_VERSION }]);
  seenByClient.push(...refused);
  // A payment that waits on the person's phone, which the browser can't approve (rule 747).
  pass(browser, companionSide, [], [{ type: "pay_waiting", requestId: "pay-1", runId: "run-7", state: "open", expires: AT + 600_000 }]);
  // The server's list of held connections, and a connect the browser starts for the web alone (rules 1038 and 1039).
  pass(
    browser,
    companionSide,
    [{ type: "connect_account", connectId: "connect-9", provider: "gmail", level: "read", return: "web" }],
    [{ type: "connections_held", listed: true, connections: [{ id: "Y29ubi0x", connector: "gmail", backend: "native", lapsed: false }] }],
  );
  browser.send({ type: "connect_account", connectId: "connect-10", provider: "gmail", level: "read", return: "native" });
  expect(companionSide.read()).toEqual([]);
  const notNative = browser.read();
  expect(notNative).toEqual([{ type: "error", code: "invalid_frame", version: PROTOCOL_VERSION }]);
  seenByClient.push(...notNative);
  // A browser that said `companion_where` tells which computer it runs on; the device list then carries it (rule 1103).
  const whereSocket = new Socket();
  const whereBrowser = new TestClient(whereSocket);
  const whereSide = new TestServer(whereSocket, (phase, message, minor, caps) => receiveClientFrame(phase, message, { role: "companion", minor, caps }));
  pass(
    whereBrowser,
    whereSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-web/1.0.0", caps: ["companion_where"] }],
    [{ type: "welcome", minor: CAPS_MINOR, activationKey: "a".repeat(32), serverMinor: CAPS_MINOR, challenge, caps: ["companion_where"] }],
  );
  pass(
    whereBrowser,
    whereSide,
    [{ type: "companion", grant: "Z3JhbnQ", proof: "cHJvb2Y" }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, activationKey: "a".repeat(32), serverMinor: CAPS_MINOR, caps: ["companion_where"] }],
  );
  pass(
    whereBrowser,
    whereSide,
    [{ type: "companion_where", machine: "Mac_Bison-1", computer: "Bison" }],
    [{ type: "presence", state: "idle", since: AT + 35000 }],
  );
  pass(browser, companionSide, [], [{ type: "companion_end", reason: "ended" }]);
  const otherSocket = new Socket();
  const other = new TestClient(otherSocket);
  const otherSide = companionServer(otherSocket);
  pass(
    other,
    otherSide,
    [{ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: PROTOCOL_MINOR, serverMinor: PROTOCOL_MINOR, challenge }],
  );
  pass(other, otherSide, [{ type: "companion", grant: "Z3JhbnQ", proof: "b3RoZXI" }], [{ type: "companion_refused", code: "wrong_challenge" }]);

  // Watching a browser task, with a server that speaks the minor that added it (rules 337 to 346): an offer, the browser taken over and the
  // task held, the view closed, and a refusal.
  const watchSocket = new Socket();
  const watcher = new TestClient(watchSocket);
  const watchSide = clientServer(watchSocket, BROWSER_VIEW_MINOR);
  pass(
    watcher,
    watchSide,
    [{ type: "hello", minor: BROWSER_VIEW_MINOR, afterSeq: 2 }],
    [{ type: "welcome", minor: BROWSER_VIEW_MINOR, latestSeq: 2, serverMinor: BROWSER_VIEW_MINOR }],
  );
  const relay = { urls: ["turns:turn.example.com:443?transport=tcp"], username: "1791307200:viewer-1", credential: "c2VjcmV0" };
  pass(
    watcher,
    watchSide,
    [{ type: "view_open", requestId: "req-1", runId: "run-7" }],
    [
      {
        type: "view_offer",
        requestId: "req-1",
        runId: "run-7",
        view: "view-1",
        session: "s".repeat(43),
        expires: AT + 35000,
        ice: [relay],
        iceExpires: AT + 7_235_000,
      },
    ],
  );
  pass(
    watcher,
    watchSide,
    [{ type: "view_control", view: "view-1", take: true }],
    [{ type: "run_update", runId: "run-7", state: "waiting", label: "You're in control", control: "person" }],
  );
  pass(watcher, watchSide, [{ type: "view_close", view: "view-1" }], [{ type: "view_end", view: "view-1", reason: "closed" }]);
  pass(watcher, watchSide, [{ type: "view_open", requestId: "req-2", runId: "run-8" }], [{ type: "view_refused", requestId: "req-2", code: "not_found" }]);

  // Signing in from a device, with a server that speaks the minor that added it (rules 591 to 600): a request, the device's seal taken and
  // filled, and a second request declined.
  const signinSocket = new Socket();
  const phone = new TestClient(signinSocket);
  const signinSide = clientServer(signinSocket, SIGNIN_MINOR);
  const request: SigninFrame = {
    type: "signin",
    requestId: "req-3",
    state: "open",
    runId: "run-7",
    fill: "AAECAwQFBgcICQoLDA0ODw",
    key: "a2V5",
    origin: "https://login.example.com",
    top: "https://www.example.com",
    field: "password",
    username: true,
    expires: AT + 540_000,
  };
  pass(
    phone,
    signinSide,
    [{ type: "hello", minor: SIGNIN_MINOR, afterSeq: 2 }],
    [{ type: "welcome", minor: SIGNIN_MINOR, latestSeq: 2, serverMinor: SIGNIN_MINOR }, request],
  );
  pass(
    phone,
    signinSide,
    [{ type: "signin_answer", requestId: "req-3", sealed: "c2VhbA" }],
    [
      { ...request, state: "filling", mine: true },
      { ...request, state: "filled", mine: true },
    ],
  );
  pass(phone, signinSide, [{ type: "signin_decline", requestId: "req-4" }], [{ ...request, requestId: "req-4", state: "declined" }]);

  // A code's request, with a server that speaks the minor that added one-time codes (rules 736 to 744): the device asks for the emailed code,
  // the server looks, finds none, looks again and fills it.
  const codeSocket = new Socket();
  const codePhone = new TestClient(codeSocket);
  const codeSide = clientServer(codeSocket, SIGNIN_CODE_MINOR);
  const codeRequest: SigninFrame = { ...request, requestId: "req-5", field: "code", username: false, parts: 6, mail: true };
  pass(
    codePhone,
    codeSide,
    [{ type: "hello", minor: SIGNIN_CODE_MINOR, afterSeq: 2 }],
    [{ type: "welcome", minor: SIGNIN_CODE_MINOR, latestSeq: 2, serverMinor: SIGNIN_CODE_MINOR }, codeRequest],
  );
  pass(
    codePhone,
    codeSide,
    [{ type: "signin_mail", requestId: "req-5" }],
    [
      { type: "signin_mail", requestId: "req-5", state: "looking" },
      { type: "signin_mail", requestId: "req-5", state: "none" },
    ],
  );
  pass(
    codePhone,
    codeSide,
    [{ type: "signin_mail", requestId: "req-5" }],
    [
      { type: "signin_mail", requestId: "req-5", state: "looking" },
      { ...codeRequest, state: "filling", mine: true },
      { ...codeRequest, state: "filled", mine: true },
    ],
  );

  // A device's word that a request offering mail is not for a site the person never fills (rule 739), with a server that speaks the minor of the link: the server answers nothing.
  const clearSocket = new Socket();
  const clearPhone = new TestClient(clearSocket);
  const clearSide = clientServer(clearSocket, SIGNIN_LINK_MINOR);
  pass(
    clearPhone,
    clearSide,
    [{ type: "hello", minor: SIGNIN_LINK_MINOR, afterSeq: 2 }],
    [{ type: "welcome", minor: SIGNIN_LINK_MINOR, latestSeq: 2, serverMinor: SIGNIN_LINK_MINOR }, codeRequest],
  );
  pass(clearPhone, clearSide, [{ type: "signin_clear", requestId: "req-5" }], []);

  // The pictures of Mepedia pages, with a server that speaks the minor that added them (rules 618 to 632): the list in the sync, a picture asked for, given, taken away, and refused.
  const pictureSocket = new Socket();
  const pictureClient = new TestClient(pictureSocket);
  const pictureSide = clientServer(pictureSocket, PICTURES_MINOR);
  pass(
    pictureClient,
    pictureSide,
    [{ type: "hello", minor: PICTURES_MINOR, afterSeq: 2 }],
    [
      { type: "welcome", minor: PICTURES_MINOR, latestSeq: 2, serverMinor: PICTURES_MINOR },
      { type: "pictures", held: [{ key: "you", version: 1760961600000 }] },
    ],
  );
  pass(
    pictureClient,
    pictureSide,
    [{ type: "picture_put", key: "you", data: "_9j_4AAQSkZJRgABAQ" }],
    [{ type: "picture", key: "you", data: "_9j_4AAQSkZJRgABAQ", version: 1760961600000 }],
  );
  pass(
    pictureClient,
    pictureSide,
    [{ type: "picture_get", keys: ["you", "sylo"] }],
    [
      { type: "picture", key: "you", data: "_9j_4AAQSkZJRgABAQ", version: 1760961600000 },
      { type: "picture", key: "sylo" },
    ],
  );
  pass(pictureClient, pictureSide, [{ type: "picture_put", key: "sylo", data: "_9j_4AAQ" }], [{ type: "picture", key: "sylo", code: "full" }]);
  pass(pictureClient, pictureSide, [{ type: "picture_remove", key: "you" }], [{ type: "picture", key: "you" }]);

  // Paying from the card store, with a server that speaks the minor that added it (rules 655 to 664): a request approved, its held request
  // relayed and answered; one refused and declined; one the device's core refused; and payments stopped and let start again.
  const paySocket = new Socket();
  const payPhone = new TestClient(paySocket);
  const paySide = clientServer(paySocket, PAY_MINOR);
  const payment: PayFrame = {
    type: "pay",
    requestId: "pay-1",
    state: "open",
    runId: "run-7",
    top: "https://shop.example.com",
    merchant: "shop.example.com",
    amount: 4599,
    currency: "USD",
    recogniser: "pay-example",
    host: "api.pay.example",
    expires: AT + 600_000,
  };
  pass(
    payPhone,
    paySide,
    [{ type: "hello", minor: PAY_MINOR, afterSeq: 2 }],
    [{ type: "welcome", minor: PAY_MINOR, latestSeq: 2, serverMinor: PAY_MINOR }, { type: "pay_stop", on: false, at: 0 }, payment],
  );
  pass(
    payPhone,
    paySide,
    [{ type: "pay_approve", requestId: "pay-1", action: "YWN0aW9u", approval: "YXBwcm92YWw" }],
    [
      { ...payment, state: "approved", mine: true },
      { type: "pay_request", requestId: "pay-1", method: "POST", url: "https://api.pay.example/v1/intents/pi_1/confirm", headers: [], body: "Ym9keQ" },
      { ...payment, state: "paying", mine: true },
    ],
  );
  pass(
    payPhone,
    paySide,
    [{ type: "pay_answer", requestId: "pay-1", status: 200, headers: [["content-type", "application/json"]], body: "e30" }],
    [{ ...payment, state: "paid", mine: true }],
  );
  pass(
    payPhone,
    paySide,
    [{ type: "pay_approve", requestId: "pay-2", action: "YWN0aW9u", approval: "YXBwcm92YWw" }],
    [{ type: "pay_refused", requestId: "pay-2", code: "wrong_action" }],
  );
  pass(payPhone, paySide, [{ type: "pay_decline", requestId: "pay-2" }], [{ ...payment, requestId: "pay-2", state: "declined" }]);
  pass(
    payPhone,
    paySide,
    [{ type: "pay_failed", requestId: "pay-3", code: "wrong_amount", sent: false }],
    [{ ...payment, requestId: "pay-3", state: "handed", reason: "request_mismatch", mine: true }],
  );
  pass(payPhone, paySide, [{ type: "pay_stop_set", on: true }], [{ type: "pay_stop", on: true, at: AT }]);
  pass(payPhone, paySide, [{ type: "pay_stop_set", on: false }], [{ type: "pay_stop", on: false, at: AT + 1000 }]);

  // Phone calls, with a server that speaks the minor that added them (rules 697 to 724): the settings, the voice and the envelope in the
  // sync; a call placed, its lines, a note, an ask and End; listening in; the history read and a call deleted; the settings set; a take of
  // the person's voice, deleted and restored; the envelope set; and a server that offers none answering `unavailable`.
  const callSocket = new Socket();
  const callPhone = new TestClient(callSocket);
  const callSide = clientServer(callSocket, CALL_MINOR);
  const listenSdp = (direction: string) => ["v=0", "s=-", "t=0 0", `a=${direction}`, ""].join("\r\n");
  const settings: CallSettings = { voice: "aster", voicemail: "standard", shareCallback: false, hold: 5, askWait: 2, record: true, autoDelete: 0 };
  const placed: CallFrame = {
    type: "call",
    callId: "call-1",
    state: "live",
    opened: AT,
    name: "Rosa's Dental",
    number: "+14155550123",
    topic: "Move my cleaning to next week",
    voice: "aster",
    recording: true,
    minutes: 10,
    runId: "run-9",
    placed: "envelope",
    answered: AT + 20_000,
  };
  pass(
    callPhone,
    callSide,
    [{ type: "hello", minor: CALL_MINOR, afterSeq: 2 }],
    [
      { type: "welcome", minor: CALL_MINOR, latestSeq: 2, serverMinor: CALL_MINOR },
      { type: "call_settings", version: 0, settings },
      { type: "voice_clone", state: "none" },
      { type: "envelope", state: "active", version: 1, at: AT, expires: AT + 86_400_000, call: { perDay: 3, minutes: 10, own: false, share: false }, used: 1 },
      { type: "autonomy", version: 2, level: "transcendence", acts: "transcendence", at: AT, store: "store-a" },
      placed,
      { type: "call_line", callId: "call-1", id: 1, speaker: "them", kind: "said", text: "Rosa's Dental, how can I help?", at: 0, final: true },
      { type: "call_line", callId: "call-1", id: 2, speaker: "sylo", kind: "said", text: "Hi, this is Sylo", at: 1_800, final: false },
      { type: "call_line", callId: "call-1", id: 2, speaker: "sylo", kind: "said", text: "Hi, this is", at: 1_800, final: true },
      { type: "call_line", callId: "call-1", id: 3, gone: true },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_note", opId: "op-c1", callId: "call-1", text: "Not before 9." }],
    [
      { type: "call_line", callId: "call-1", id: 4, speaker: "you", kind: "note", text: "Not before 9.", at: 9_000, final: true },
      { type: "call_result", opId: "op-c1", outcome: "done" },
      {
        ...placed,
        state: "asking",
        ask: { id: 1, cardId: "card-3", question: "Which day works for you?", options: ["Tuesday", "Wednesday"], until: AT + 140_000 },
      },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_listen", opId: "op-c2", callId: "call-1" }],
    [
      {
        type: "call_listen_offer",
        opId: "op-c2",
        callId: "call-1",
        listen: "listen-1",
        sdp: listenSdp("recvonly"),
        ice: [{ urls: ["turns:turn.example.com:443?transport=tcp"], username: "listener-1", credential: "c2VjcmV0" }],
        iceExpires: AT + 3_600_000,
      },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_listen_answer", opId: "op-c3", listen: "listen-1", sdp: listenSdp("sendonly") }],
    [{ type: "call_result", opId: "op-c3", outcome: "done" }],
  );
  pass(callPhone, callSide, [{ type: "call_listen_close", listen: "listen-1" }], [{ type: "call_listen_end", listen: "listen-1", reason: "closed" }]);
  const ended: CallFrame = { ...placed, state: "ended", ended: AT + 260_000, seconds: 240, outcome: "you", facts: ["Cleaning on Tuesday at 9:00"] };
  pass(callPhone, callSide, [{ type: "call_end", opId: "op-c4", callId: "call-1" }], [{ type: "call_result", opId: "op-c4", outcome: "done" }, ended]);
  pass(
    callPhone,
    callSide,
    [{ type: "calls_list", opId: "op-c5", limit: 20 }],
    [
      {
        type: "calls_page",
        opId: "op-c5",
        calls: [{ callId: "call-1", name: "Rosa's Dental", topic: "Move my cleaning to next week", opened: AT, seconds: 240, outcome: "you", audio: true }],
        more: false,
      },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_get", opId: "op-c6", callId: "call-1" }],
    [
      {
        type: "call_record",
        opId: "op-c6",
        callId: "call-1",
        name: "Rosa's Dental",
        number: "+14155550123",
        topic: "Move my cleaning to next week",
        voice: "aster",
        opened: AT,
        answered: AT + 20_000,
        seconds: 240,
        outcome: "you",
        placed: "envelope",
        lines: [{ id: 1, speaker: "them", kind: "said", text: "Rosa's Dental, how can I help?", at: 0 }],
        more: false,
        parts: [{ id: "part-1", blob: "blob-a", scope: "conversation", offsetMs: 0, lengthMs: 240_000 }],
      },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_delete", opId: "op-c7", callId: "call-1" }],
    [
      { type: "call_result", opId: "op-c7", outcome: "done" },
      { type: "call_gone", callId: "call-1" },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_settings_set", opId: "op-c8", version: 0, settings: { ...settings, hold: 8 } }],
    [
      { type: "call_settings", version: 1, at: AT, settings: { ...settings, hold: 8 } },
      { type: "call_settings_result", opId: "op-c8", outcome: "done" },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "voice_clone_put", opId: "take-1", part: 1, parts: 1, format: "m4a", ms: 30_000, data: "AAAAGGZ0eXBtNGE", consent: "Y29uc2VudA" }],
    [
      { type: "voice_clone_result", opId: "take-1", outcome: "done" },
      { type: "voice_clone", state: "checking" },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "voice_clone_delete", opId: "op-c9" }],
    [
      { type: "voice_clone", state: "deleting", at: AT, until: AT + 10_000 },
      { type: "voice_clone_result", opId: "op-c9", outcome: "done" },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "voice_clone_restore", opId: "op-c10" }],
    [
      { type: "voice_clone", state: "ready", at: AT },
      { type: "voice_clone_result", opId: "op-c10", outcome: "done" },
    ],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "envelope_set", opId: "op-c11" }],
    [
      { type: "envelope", state: "none", version: 2, at: AT },
      { type: "envelope_result", opId: "op-c11", outcome: "done" },
    ],
  );
  // A server that offers no calls answers each op `unavailable` on its own result (rule 697).
  pass(
    callPhone,
    callSide,
    [{ type: "envelope_set", opId: "op-c12", envelope: "ZW52ZWxvcGU" }],
    [answerWithoutCalls({ type: "envelope_set", opId: "op-c12", envelope: "ZW52ZWxvcGU" }) as ServerFrame],
  );
  pass(
    callPhone,
    callSide,
    [{ type: "call_settings_set", opId: "op-c13", version: 1, settings }],
    [{ type: "call_settings_result", opId: "op-c13", outcome: "refused", code: "unavailable" }],
  );

  // The person's Files, with a server that speaks the minor that added them (rules 767 to 780): a file kept, the list, its bytes in parts, the
  // storage, and a delete, its file going from every list.
  const filesSocket = new Socket();
  const filesPhone = new TestClient(filesSocket);
  const filesSide = clientServer(filesSocket, FILES_MINOR);
  const taxReturn: FileRef = {
    id: "fAAAAAAAAAAAAAAAAAAAAA",
    name: "2025 tax return.pdf",
    media: "application/pdf",
    size: 3,
    sha256: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    source: { kind: "download", origin: "https://tax.example" },
    at: "2026-10-22T09:00:00.000Z",
    waiting: false,
    words: true,
  };
  pass(
    filesPhone,
    filesSide,
    [{ type: "hello", minor: FILES_MINOR, afterSeq: 2 }],
    [
      { type: "welcome", minor: FILES_MINOR, latestSeq: 2, serverMinor: FILES_MINOR },
      { type: "file", file: taxReturn },
    ],
  );
  pass(filesPhone, filesSide, [{ type: "files_list", requestId: "fl-1" }], [{ type: "files_page", requestId: "fl-1", files: [taxReturn] }]);
  pass(
    filesPhone,
    filesSide,
    [{ type: "file_get", requestId: "fg-1", id: taxReturn.id }],
    [{ type: "file_body", requestId: "fg-1", id: taxReturn.id, part: 1, parts: 1, data: "JVBE" }],
  );
  pass(filesPhone, filesSide, [{ type: "usage_get", requestId: "u-1" }], [{ type: "usage", requestId: "u-1", used: 3, limit: 5_000_000_000 }]);
  pass(
    filesPhone,
    filesSide,
    [{ type: "file_delete", opId: "op-f1", id: taxReturn.id }],
    [
      { type: "file_gone", id: taxReturn.id },
      { type: "files_result", opId: "op-f1", outcome: "done" },
    ],
  );

  // A Hub app's folder (capability `app_folders`): keeping its files, clearing its data and saving a copy each answer one `files_result`.
  const folderSocket = new Socket();
  const folderPhone = new TestClient(folderSocket);
  const folderSide = importServer(folderSocket);
  pass(
    folderPhone,
    folderSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["app_folders"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["app_folders"] }],
  );
  pass(folderPhone, folderSide, [{ type: "app_files_keep", opId: "op-k1", app: "notes" }], [{ type: "files_result", opId: "op-k1", outcome: "done" }]);
  pass(folderPhone, folderSide, [{ type: "app_clear", opId: "op-c1", app: "notes" }], [{ type: "files_result", opId: "op-c1", outcome: "done" }]);
  pass(folderPhone, folderSide, [{ type: "file_copy", opId: "op-y1", id: taxReturn.id }], [{ type: "files_result", opId: "op-y1", outcome: "done" }]);

  // The person's own Drive (capability `drive_folders`): an upload part by part, a folder made, moved into, renamed and deleted, and the folder frames.
  const driveSocket = new Socket();
  const drivePhone = new TestClient(driveSocket);
  const driveSide = importServer(driveSocket);
  const driveCaps = ["drive_folders"] as const;
  pass(
    drivePhone,
    driveSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: [...driveCaps] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [...driveCaps] }],
  );
  const trips = "dAAAAAAAAAAAAAAAAAAAAA";
  pass(
    drivePhone,
    driveSide,
    [{ type: "file_put", opId: "op-u1", part: 1, parts: 1, data: "aGk", total: 2, sha256: "A".repeat(43), name: "hi.txt" }],
    [{ type: "files_result", opId: "op-u1", outcome: "done" }],
  );
  pass(
    drivePhone,
    driveSide,
    [{ type: "folder_make", opId: "op-m1", name: "Trips" }],
    [
      { type: "folder", id: trips, name: "Trips", at: "2026-11-10T12:00:00.000Z", changed: "2026-11-10T12:00:00.000Z", count: 0 },
      { type: "files_result", opId: "op-m1", outcome: "done" },
    ],
  );
  pass(
    drivePhone,
    driveSide,
    [{ type: "items_move", opId: "op-v1", items: [taxReturn.id], to: trips }],
    [{ type: "files_result", opId: "op-v1", outcome: "done" }],
  );
  pass(
    drivePhone,
    driveSide,
    [{ type: "item_rename", opId: "op-r1", id: taxReturn.id, name: "Return.pdf" }],
    [{ type: "files_result", opId: "op-r1", outcome: "done" }],
  );
  pass(
    drivePhone,
    driveSide,
    [{ type: "items_delete", opId: "op-x1", items: [trips] }],
    [
      { type: "folder_gone", id: trips },
      { type: "files_result", opId: "op-x1", outcome: "done" },
    ],
  );

  // Trash (capability `drive_trash`): moved to, listed, restored, and emptied.
  const trashSocket = new Socket();
  const trashPhone = new TestClient(trashSocket);
  const trashSide = importServer(trashSocket);
  const trashCaps = ["drive_folders", "drive_trash"] as const;
  pass(
    trashPhone,
    trashSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: [...trashCaps] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [...trashCaps] }],
  );
  pass(
    trashPhone,
    trashSide,
    [{ type: "items_trash", opId: "op-t1", items: [trips] }],
    [
      { type: "folder", id: trips, name: "Trips", at: "2026-11-10T12:00:00.000Z", changed: "2026-11-10T12:00:00.000Z", count: 0, trashed: 1_792_000_000_000 },
      { type: "files_result", opId: "op-t1", outcome: "done" },
    ],
  );
  pass(
    trashPhone,
    trashSide,
    [{ type: "files_list", requestId: "r-t1", folder: "trash" }],
    [{ type: "files_page", requestId: "r-t1", files: [], folders: [{ id: trips, name: "Trips", count: 0, trashed: 1_792_000_000_000 }] }],
  );
  pass(trashPhone, trashSide, [{ type: "items_restore", opId: "op-t2", items: [trips] }], [{ type: "files_result", opId: "op-t2", outcome: "done" }]);
  pass(trashPhone, trashSide, [{ type: "trash_empty", opId: "op-t3" }], [{ type: "files_result", opId: "op-t3", outcome: "done" }]);

  // Big files (capability `drive_big_files`): an upload is told each piece stored, and a read names pieces.
  const bigSocket = new Socket();
  const bigPhone = new TestClient(bigSocket);
  const bigSide = importServer(bigSocket);
  pass(
    bigPhone,
    bigSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["drive_big_files"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["drive_big_files"] }],
  );
  pass(
    bigPhone,
    bigSide,
    [{ type: "file_get", requestId: "r-big", id: "fAAAAAAAAAAAAAAAAAAAAA", pieces: { from: 0, count: 4 } }],
    [{ type: "file_put_ack", opId: "op-big", stored: 1_048_576 }],
  );

  // The Locked folder (capability `drive_locked`): set up, listed, filled, opened for one request, and its password.
  const lockedSocket = new Socket();
  const lockedPhone = new TestClient(lockedSocket);
  const lockedSide = importServer(lockedSocket);
  pass(
    lockedPhone,
    lockedSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["drive_locked"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["drive_locked"] }],
  );
  const lockId = "A".repeat(22);
  const lockKid = "B".repeat(22);
  const lockStatement = "S".repeat(120);
  const lockedFile = "fAAAAAAAAAAAAAAAAAAAAA";
  const lockedSealed = "U".repeat(64);
  const pwRequest = "R".repeat(160);
  const pwWrap = { generation: 1, salt: "T".repeat(22), wrap: "W".repeat(86) };
  pass(
    lockedPhone,
    lockedSide,
    [{ type: "lock_setup", opId: "op-l1", lock: lockId, kid: lockKid, lp: "C".repeat(43) }],
    [{ type: "files_result", opId: "op-l1", outcome: "done" }],
  );
  pass(
    lockedPhone,
    lockedSide,
    [{ type: "locked_list", requestId: "q-l1" }],
    [
      {
        type: "locked_page",
        requestId: "q-l1",
        info: { lock: lockId, kid: lockKid, lp: "C".repeat(43), made: "2026-11-10T12:00:00.000Z", pw: pwWrap },
        items: [
          { id: lockedFile, lock: lockId, kid: lockKid, wrap: "V".repeat(64), sealed: lockedSealed, size: 1024, version: 1, at: "2026-11-10T12:00:00.000Z" },
        ],
      },
    ],
  );
  pass(
    lockedPhone,
    lockedSide,
    [
      { type: "locked_make", opId: "op-l2", id: "dAAAAAAAAAAAAAAAAAAAAA", wrap: "V".repeat(64), sealed: lockedSealed, lockPut: lockStatement },
      { type: "locked_update", opId: "op-l3", id: lockedFile, sealed: lockedSealed },
    ],
    [
      { type: "files_result", opId: "op-l2", outcome: "done" },
      { type: "files_result", opId: "op-l3", outcome: "done" },
    ],
  );
  pass(
    lockedPhone,
    lockedSide,
    [
      { type: "lock_open", request: "r-l1", statement: lockStatement, releases: [{ item: lockedFile, sealed: "Q".repeat(107) }] },
      { type: "lock_open_declined", request: "r-l2" },
    ],
    [
      { type: "lock_open_request", request: "r-l1", said: "find my passport" },
      { type: "lock_put_request", request: "r-l3", items: [{ id: lockedFile, name: "Passport.pdf" }] },
    ],
  );
  pass(
    lockedPhone,
    lockedSide,
    [
      { type: "lock_pw_open", requestId: "p-l1", generation: 1, request: pwRequest },
      { type: "lock_pw_state", requestId: "p-l2" },
      { type: "lock_pw_set", requestId: "p-l3", generation: 1, statement: lockStatement, request: pwRequest },
      { type: "lock_pw_keep", opId: "op-l4", ...pwWrap },
      { type: "lock_pw_remove", opId: "op-l5", generation: 1, statement: lockStatement },
      { type: "lock_delete", opId: "op-l6" },
    ],
    [
      { type: "lock_pw_result", requestId: "p-l1", outcome: "wrong", left: 4 },
      { type: "lock_pw_result", requestId: "p-l2", outcome: "state", set: true, seq: 3, generation: 1, off: false },
      { type: "files_result", opId: "op-l4", outcome: "done" },
    ],
  );

  // The Library's thumbnails (rules 1002 to 1009), at the minor that added them: a file's reference carries one, a device puts one and reads it back.
  const thumbSocket = new Socket();
  const thumbPhone = new TestClient(thumbSocket);
  const thumbSide = clientServer(thumbSocket, LIBRARY_THUMB_MINOR);
  const thumbItem = { kind: "file", id: taxReturn.id } as const;
  pass(
    thumbPhone,
    thumbSide,
    [{ type: "hello", minor: LIBRARY_THUMB_MINOR, afterSeq: 0 }],
    [
      { type: "welcome", minor: LIBRARY_THUMB_MINOR, latestSeq: 0, serverMinor: LIBRARY_THUMB_MINOR },
      { type: "file", file: { ...taxReturn, thumb: { of: taxReturn.sha256, r: 1, kind: "image", size: 3 } } },
    ],
  );
  pass(
    thumbPhone,
    thumbSide,
    [{ type: "library_thumb_put", opId: "op-t1", item: thumbItem, of: taxReturn.sha256, r: 1, w: 256, h: 192, mime: "image/jpeg", data: "_9j_" }],
    [{ type: "library_thumb_result", opId: "op-t1", outcome: "done" }],
  );
  pass(
    thumbPhone,
    thumbSide,
    [{ type: "library_thumbs_get", requestId: "q-t1", items: [thumbItem] }],
    [{ type: "library_thumb", requestId: "q-t1", item: thumbItem, of: taxReturn.sha256, r: 1, mime: "image/jpeg", data: "_9j_" }],
  );

  // A device's connection to a relay (rules 947 to 954), at the home's minor: a channel opened, carried and closed, and the mailbox.
  const relaySocket = new Socket();
  const relayPhone = new TestClient(relaySocket);
  const relaySide = clientServer(relaySocket, HOME_MINOR);
  const homeDevice = "AAAAAAAAAAAAAAAAAAAAAA";
  pass(
    relayPhone,
    relaySide,
    [{ type: "hello", minor: HOME_MINOR, afterSeq: 0 }],
    [
      { type: "welcome", minor: HOME_MINOR, serverMinor: HOME_MINOR, home: { device: homeDevice, state: "asleep", since: AT, ticket: "AAAA" } },
      { type: "home_ticket", ticket: "AAAB" },
    ],
  );
  pass(
    relayPhone,
    relaySide,
    [{ type: "mailbox_put", clientMessageId: "msg-9", item: "AAAA", intent: "AAAA", keys: "AAAA" }],
    [{ type: "mailbox_held", clientMessageId: "msg-9" }],
  );
  pass(
    relayPhone,
    relaySide,
    [{ type: "channel_open", handshake: "AAAA" }],
    [
      { type: "home_state", state: "online", since: AT + 1000 },
      { type: "delivered", clientMessageId: "msg-9" },
      { type: "mailbox_refused", clientMessageId: "msg-10", code: "mailbox_full" },
      { type: "channel_data", data: "AAAB" },
    ],
  );
  pass(relayPhone, relaySide, [{ type: "channel_data", data: "AAAC" }], [{ type: "channel_closed", reason: "restarting" }]);
  pass(relayPhone, relaySide, [{ type: "channel_close" }], [{ type: "home_moved" }]);
  pass(relayPhone, relaySide, [{ type: "ping" }], [{ type: "home_back", from: AT, at: AT + 1000 }]);
  // A move to a computer, on a cloud Sylo's connection of the home's minor (rules 958 and 959).
  const moveSocket = new Socket();
  const movePhone = new TestClient(moveSocket);
  const moveSide = clientServer(moveSocket, HOME_MINOR);
  const move = "M".repeat(43);
  pass(
    movePhone,
    moveSide,
    [{ type: "hello", minor: HOME_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: HOME_MINOR, latestSeq: 0, serverMinor: HOME_MINOR }],
  );
  pass(
    movePhone,
    moveSide,
    [{ type: "home_move_begin", statement: "AAAA" }],
    [
      { type: "home_move", state: "moving", move, to: homeDevice },
      { type: "home_move", state: "ready", move, manifest: "AAAA", storage: 3 },
    ],
  );
  pass(movePhone, moveSide, [{ type: "home_move_abort", move }], [{ type: "home_move", state: "aborted", move, code: "timeout" }]);
  // From the companion's minor the account's chain is read from the server (rule 967); the records go inside a channel (rule 956).
  const chainSocket = new Socket();
  const chainPhone = new TestClient(chainSocket);
  const chainSide = clientServer(chainSocket, HOME_COMPANION_MINOR);
  pass(
    chainPhone,
    chainSide,
    [{ type: "hello", minor: HOME_COMPANION_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: HOME_COMPANION_MINOR, serverMinor: HOME_COMPANION_MINOR, home: { device: homeDevice, state: "online", since: AT } }],
  );
  pass(chainPhone, chainSide, [{ type: "heads_get", requestId: "heads-1", from: 0 }], [{ type: "heads", requestId: "heads-1", heads: ["AAAA"], more: false }]);
  pass(
    chainPhone,
    chainSide,
    [{ type: "record_request", requestId: "rec-1", method: "GET", target: "/v1/usage" }],
    [{ type: "record_answer", requestId: "rec-1", status: 200, body: "AAAA" }],
  );

  // The person's ask to write the pages again, and its answer (rules 969 and 970), with a server of the minor that added it.
  const rebuildSocket = new Socket();
  const rebuildPhone = new TestClient(rebuildSocket);
  const rebuildSide = clientServer(rebuildSocket, REBUILD_MINOR);
  pass(
    rebuildPhone,
    rebuildSide,
    [{ type: "hello", minor: REBUILD_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: REBUILD_MINOR, latestSeq: 0, serverMinor: REBUILD_MINOR }],
  );
  pass(rebuildPhone, rebuildSide, [{ type: "pages_rebuild", opId: "op-r1" }], [{ type: "pages_rebuild_result", opId: "op-r1", started: true, pages: 12 }]);

  // The person's answer to a card of the nightly tidy (rules 1020 and 1021), with a server of the minor that added it.
  const dreamSocket = new Socket();
  const dreamPhone = new TestClient(dreamSocket);
  const dreamSide = clientServer(dreamSocket, DREAM_MINOR);
  pass(
    dreamPhone,
    dreamSide,
    [{ type: "hello", minor: DREAM_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: DREAM_MINOR, latestSeq: 0, serverMinor: DREAM_MINOR }],
  );
  pass(
    dreamPhone,
    dreamSide,
    [{ type: "dream_answer", opId: "op-d1", proposal: "p1a2b3c4d", keep: true }],
    [{ type: "dream_answer_result", opId: "op-d1", outcome: "kept" }],
  );

  // A task's own key and the intent a device answers it with (rules 1022 and 1023), with a server of the minor that added them.
  const taskSocket = new Socket();
  const taskPhone = new TestClient(taskSocket);
  const taskSide = clientServer(taskSocket, TASK_KEY_MINOR);
  pass(
    taskPhone,
    taskSide,
    [{ type: "hello", minor: TASK_KEY_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: TASK_KEY_MINOR, latestSeq: 0, serverMinor: TASK_KEY_MINOR }],
  );
  pass(
    taskPhone,
    taskSide,
    [{ type: "task_intent", requestId: "req-1", intent: "QUJD" }],
    [{ type: "task_key", state: "held", task: "B".repeat(22), run: "run-1", until: 1_793_800_000_000 }],
  );

  // Which models a computer's program offers (rule 1044), with a server of the minor that added it; a run then starts with any of them.
  const modelsSocket = new Socket();
  const modelsPhone = new TestClient(modelsSocket);
  const modelsSide = clientServer(modelsSocket, REMOTE_MODELS_MINOR);
  pass(
    modelsPhone,
    modelsSide,
    [{ type: "hello", minor: REMOTE_MODELS_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: REMOTE_MODELS_MINOR, latestSeq: 0, serverMinor: REMOTE_MODELS_MINOR }],
  );
  pass(
    modelsPhone,
    modelsSide,
    [{ type: "remote_models", requestId: "rq-m1", hostId: "host-1" }],
    [
      {
        type: "remote_model_list",
        requestId: "rq-m1",
        hostId: "host-1",
        models: [{ value: "opus[1m]", name: "Opus (1M context)", description: "For long work" }],
      },
    ],
  );
  // The folders a new session can start in (rule 1051) and the mode and model words may carry (rule 844), with a server of the minor that added them.
  const foldersSocket = new Socket();
  const foldersPhone = new TestClient(foldersSocket);
  const foldersSide = clientServer(foldersSocket, REMOTE_FOLDERS_MINOR);
  pass(
    foldersPhone,
    foldersSide,
    [{ type: "hello", minor: REMOTE_FOLDERS_MINOR, afterSeq: 0 }],
    [{ type: "welcome", minor: REMOTE_FOLDERS_MINOR, latestSeq: 0, serverMinor: REMOTE_FOLDERS_MINOR }],
  );
  pass(
    foldersPhone,
    foldersSide,
    [{ type: "remote_folders", requestId: "rq-f1", hostId: "host-1" }],
    [
      {
        type: "remote_folder_list",
        requestId: "rq-f1",
        hostId: "host-1",
        folders: [
          { path: "~/Developer/app", name: "app", at: 1_793_800_000_000, kind: "session" },
          { path: "~/Developer/site", name: "site", kind: "project" },
        ],
      },
    ],
  );
  pass(
    foldersPhone,
    foldersSide,
    [{ type: "remote_send", requestId: "rq-f2", hostId: "host-1", run: codeRun, text: "Go on.", mode: "acceptEdits", model: "haiku" }],
    [{ type: "remote_result", requestId: "rq-f2", outcome: "ok" }],
  );

  // A device that said `remote_follow`: a read of a session that asks to be followed, the answer that says the computer took it, and the frame that tells the session grew.
  const followSocket = new Socket();
  const follower = new TestClient(followSocket);
  const followSide = importServer(followSocket);
  pass(
    follower,
    followSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_follow"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_follow"] }],
  );
  pass(
    follower,
    followSide,
    [{ type: "remote_read", requestId: "rq-w1", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", last: true, follow: true }],
    [{ type: "remote_lines", requestId: "rq-w1", lines: ["you said: hi"], cursor: 1, state: "working", more: false, follows: true }],
  );
  pass(follower, followSide, [], [{ type: "remote_moved", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f" }]);

  // A device that said `reply_language`: the language the person set the app to, which nothing answers.
  const languageSocket = new Socket();
  const languageClient = new TestClient(languageSocket);
  const languageSide = importServer(languageSocket);
  pass(
    languageClient,
    languageSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["reply_language"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["reply_language"] }],
  );
  pass(languageClient, languageSide, [{ type: "language_set", tag: "ko" }], []);

  // A device that said `home_back_progress`: the cloud's steps of a move back, while it holds and once done (rule 997).
  const stepsSocket = new Socket();
  const stepsClient = new TestClient(stepsSocket);
  const stepsSide = importServer(stepsSocket);
  pass(
    stepsClient,
    stepsSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["home_back_progress"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["home_back_progress"] }],
  );
  pass(
    stepsClient,
    stepsSide,
    [],
    [
      { type: "home_back_progress", stage: "importing", at: AT, retrying: true },
      { type: "home_back_progress", stage: "putting_back", at: AT, taken: "move", left: 312, aside: 0, asked: ["files"] },
      { type: "home_back_progress", stage: "done", at: AT, taken: "move", left: 0, aside: 0 },
    ],
  );

  // A device that said `remote_marks`: a session's name, archive and delete, and the whole set the server tells every device after it.
  const marksSocket = new Socket();
  const marker = new TestClient(marksSocket);
  const marksSide = importServer(marksSocket);
  pass(
    marker,
    marksSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_marks"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_marks"] }],
  );
  pass(
    marker,
    marksSide,
    [{ type: "remote_mark", hostId: "host-1", key: "r0000000000000001", name: "Billing fix", archived: true }],
    [
      {
        type: "remote_marks",
        marks: [{ hostId: "host-1", key: "r0000000000000001", name: "Billing fix", archived: 1_794_013_200_000, at: 1_794_013_200_000 }],
      },
    ],
  );
  // A device that said `remote_grant`: its signed Remote on or off, which the server keeps and relays as it was made.
  const grantSocket = new Socket();
  const granter = new TestClient(grantSocket);
  const grantSide = importServer(grantSocket);
  pass(
    granter,
    grantSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_grant"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_grant"] }],
  );
  pass(granter, grantSide, [{ type: "remote_grant_set", grant: "AAAAAAAAAAAAAAAAAAAAAA" }], []);
  // A device that said `remote_transcript_pictures`: one part of one picture of a transcript line, answered with the part of a file.
  const transcriptSocket = new Socket();
  const transcriptAsker = new TestClient(transcriptSocket);
  const transcriptSide = importServer(transcriptSocket);
  pass(
    transcriptAsker,
    transcriptSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_transcript_pictures"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_transcript_pictures"] }],
  );
  pass(
    transcriptAsker,
    transcriptSide,
    [{ type: "remote_picture", requestId: "rq-p1", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", line: 320_678, n: 1, part: 1 }],
    [{ type: "remote_file_part", requestId: "rq-p1", name: "picture-1.png", size: 10, part: 1, parts: 1, data: "AAAAAAAAAAAAAA" }],
  );
  // A device that said `remote_attach_stage`: a picked file handed to the computer for a session at once.
  const stageSocket = new Socket();
  const stager = new TestClient(stageSocket);
  const stageSide = importServer(stageSocket);
  pass(
    stager,
    stageSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_attach_stage"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_attach_stage"] }],
  );
  pass(
    stager,
    stageSide,
    [{ type: "remote_attach_stage", requestId: "rq-a1", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", folder: "~/proj", attach: "pic-1" }],
    [{ type: "remote_result", requestId: "rq-a1", outcome: "ok" }],
  );

  // A device that said `remote_folder_list`: the entries of a folder of a session's folders.
  const dirSocket = new Socket();
  const dirAsker = new TestClient(dirSocket);
  const dirSide = importServer(dirSocket);
  pass(
    dirAsker,
    dirSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_folder_list"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_folder_list"] }],
  );
  pass(
    dirAsker,
    dirSide,
    [{ type: "remote_folder_open", requestId: "rq-d1", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", path: "~/proj/src" }],
    [
      {
        type: "remote_folder",
        requestId: "rq-d1",
        path: "~/proj/src",
        name: "src",
        entries: [{ name: "a.ts", kind: "file", size: 12, mtime: 1_700_000_000 }],
        more: 0,
        truncated: false,
      },
    ],
  );
  // A device that said `remote_file_find`: the paths a bare file name has under a session's folders.
  const findSocket = new Socket();
  const finder = new TestClient(findSocket);
  const findSide = importServer(findSocket);
  pass(
    finder,
    findSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_file_find"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_file_find"] }],
  );
  pass(
    finder,
    findSide,
    [{ type: "remote_file_find", requestId: "rq-n1", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", name: "plan.md" }],
    [{ type: "remote_file_found", requestId: "rq-n1", name: "plan.md", paths: ["/work/notes/deep/plan.md"], more: 0, cut: false }],
  );
  // A device that said `remote_peer_allow`: its passkey-confirmed ask that a computer's Claude accept messages from other sessions.
  const allowSocket = new Socket();
  const allower = new TestClient(allowSocket);
  const allowSide = importServer(allowSocket);
  pass(
    allower,
    allowSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["remote_peer_allow"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_peer_allow"] }],
  );
  pass(allower, allowSide, [{ type: "remote_peer_allow", requestId: "rq-allow", hostId: "host-1", confirm: "passkey" }], []);
  // A device that said `routine_run_end`: how a run now of a routine ended and whether it said anything, with no words.
  const endSocket = new Socket();
  const ender = new TestClient(endSocket);
  const endSide = importServer(endSocket);
  pass(
    ender,
    endSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["routine_run_end"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["routine_run_end"] }],
  );
  pass(ender, endSide, [], [{ type: "routine_run_end", routine: "AAECAwQFBgcICQoLDA0ODw", ended: "done", said: false }]);
  // A device that said `pod_bundles`: the registry it is told, the files of an item it asks for in parts, and an item it takes out.
  const bundlesSocket = new Socket();
  const bundler = new TestClient(bundlesSocket);
  const bundlesSide = importServer(bundlesSocket);
  pass(
    bundler,
    bundlesSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["pod_bundles"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["pod_bundles"] }],
  );
  pass(
    bundler,
    bundlesSide,
    [{ type: "bundle_get", id: "usage" }],
    [
      {
        type: "bundle_data",
        id: "usage",
        hash: "3fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa1",
        path: "sylo.json",
        size: 3,
        part: 1,
        parts: 1,
        files: 1,
        last: true,
        data: "YWJj",
      },
    ],
  );
  pass(bundler, bundlesSide, [{ type: "bundle_remove", id: "usage" }], [{ type: "bundles", on: true, items: [] }]);
  // A device that said `hub_live`: the Hub's head it asks for, and a file the head names, in parts.
  const hubSocket = new Socket();
  const hubber = new TestClient(hubSocket);
  const hubSide = importServer(hubSocket);
  const hubHash = "3fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa13fa1";
  pass(
    hubber,
    hubSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["hub_live"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["hub_live"] }],
  );
  pass(hubber, hubSide, [{ type: "hub_get", seq: 5 }], [{ type: "hub_state", head: "AAECAwQ", index: hubHash }]);
  pass(hubber, hubSide, [{ type: "hub_blob", hash: hubHash }], [{ type: "hub_data", hash: hubHash, part: 1, parts: 1, last: true, data: "YWJj" }]);
  // A pod app's call is answered by call id, and what the person allowed it is set by the whole set and told back.
  pass(
    bundler,
    bundlesSide,
    [{ type: "app_call", app: "usage", call: "c-1", method: "host.fetch", args: { url: "http://127.0.0.1:4317/api/profiles" } }],
    [{ type: "app_result", call: "c-1", ok: false, error: { code: "not_granted" } }],
  );
  pass(
    bundler,
    bundlesSide,
    [{ type: "app_grant", app: "usage", version: 1, capabilities: ["host.fetch"] }],
    [{ type: "app_grants", apps: [{ app: "usage", version: 1, capabilities: ["host.fetch"] }] }],
  );
  pass(
    bundler,
    bundlesSide,
    [{ type: "app_activity_list", app: "usage" }],
    [{ type: "app_activity", app: "usage", items: [{ at: 1_794_013_200_000, method: "host.fetch", ok: true }] }],
  );
  // A device that said `vault_pod`: the copy of a login it puts and drops, and the list of what its Sylo keeps (rules 1091 and 1092).
  const podSocket = new Socket();
  const podder = new TestClient(podSocket);
  const podSide = importServer(podSocket);
  pass(
    podder,
    podSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["vault_pod"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["vault_pod"] }],
  );
  pass(
    podder,
    podSide,
    [{ type: "pod_login_put", item: "AAAAAAAAAAAAAAAAAAAAAA", version: 3, epoch: 1, domains: ["example.com"], sealed: "AAAA" }],
    [{ type: "pod_logins", on: true, logins: [{ item: "AAAAAAAAAAAAAAAAAAAAAA", version: 3, epoch: 1 }] }],
  );
  pass(podder, podSide, [{ type: "pod_login_drop", item: "AAAAAAAAAAAAAAAAAAAAAA" }], [{ type: "pod_logins", on: true, logins: [] }]);
  // A device that said `pod_made`: asks for the copy of a login its Sylo made, and is told it (rule 1166).
  const madeSocket = new Socket();
  const maker = new TestClient(madeSocket);
  const madeSide = importServer(madeSocket);
  pass(
    maker,
    madeSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["vault_pod", "pod_made"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["vault_pod", "pod_made"] }],
  );
  pass(
    maker,
    madeSide,
    [{ type: "pod_login_get", item: "AAAAAAAAAAAAAAAAAAAAAA" }],
    [{ type: "pod_login_copy", item: "AAAAAAAAAAAAAAAAAAAAAA", version: 1, sealed: "AAAA" }],
  );
  // A device that said `contacts`: the lists in its sync, a page read, a block and a pin, a hello asked for and one that came (rules 1112 to 1115).
  const contactsSocket = new Socket();
  const linker = new TestClient(contactsSocket);
  const contactsSide = importServer(contactsSocket);
  const peer = "A".repeat(43);
  const cameHello = { kind: "hello", from: peer, id: "C".repeat(22), at: AT - 1000, opened: AT };
  pass(
    linker,
    contactsSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["contacts"] }],
    [
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["contacts"] },
      {
        type: "contacts",
        blocked: 0,
        muted: 0,
        contacts: 1,
        waiting: [{ account: peer, state: "moved" }],
        card: 2,
        testPeers: [peer],
        openable: 1,
        notOpened: 0,
      },
    ],
  );
  pass(
    linker,
    contactsSide,
    [{ type: "contacts_get", list: "contacts", limit: 200 }],
    [{ type: "contacts_page", list: "contacts", entries: [{ account: peer, state: "moved", pin: "AAAA" }], more: false }],
  );
  pass(
    linker,
    contactsSide,
    [
      { type: "contacts_set", requestId: "rq-1", list: "blocked", op: "add", account: peer },
      { type: "contacts_set", requestId: "rq-2", list: "contacts", op: "add", account: peer, pin: "AAAA" },
    ],
    [
      { type: "contacts_result", requestId: "rq-1", ok: true },
      { type: "contacts_result", requestId: "rq-2", code: "invalid_pin", detail: "stale_pin" },
    ],
  );
  pass(
    linker,
    contactsSide,
    [{ type: "peer_send", requestId: "rq-3", kind: "hello", to: peer }],
    [
      { type: "peer_result", requestId: "rq-3", to: peer, result: "sent", id: "C".repeat(22) },
      { type: "peer_item", ...cameHello },
    ],
  );
  pass(linker, contactsSide, [{ type: "peer_items_get" }], [{ type: "peer_items", items: [cameHello] }]);
  // A device that said `requests` too: a contact's cards after the sync, an act on one, the page before, and the signed items a report carries.
  const cardsSocket = new Socket();
  const reader = new TestClient(cardsSocket);
  const cardsSide = importServer(cardsSocket);
  const [cardId, olderId] = ["D".repeat(22), "E".repeat(22)];
  const requestCard = { type: "request_card", id: cardId, way: "out", account: peer, kind: "ask", made: AT, after: 3, at: AT, exp: AT + 1 } as const;
  pass(
    reader,
    cardsSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["contacts", "requests"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["contacts"] }],
  );
  // `CAPS` names `requests` with the last of its frames, so no hello settles it yet.
  cardsSide.caps = new Set([...cardsSide.caps, "requests"]);
  pass(
    reader,
    cardsSide,
    [],
    [
      { ...requestCard, state: "answered", text: "Is the gate locked", answer: { long: true, at: AT } },
      { type: "request_answer", id: cardId, text: "Yes, since noon" },
      { type: "requests_end", more: true },
    ],
  );
  pass(
    reader,
    cardsSide,
    [
      { type: "request_act", opId: "op-1", id: cardId, act: "withdraw" },
      { type: "requests_get", requestId: "rq-4", limit: 50, before: cardId },
      { type: "request_evidence_get", requestId: "rq-5", id: cardId, part: "answer" },
    ],
    [
      { type: "request_result", opId: "op-1", code: "closed" },
      { type: "requests_end", requestId: "rq-4", more: false },
      { type: "request_evidence", requestId: "rq-5", n: 0, last: true, item: "AAAA" },
      { type: "request_gone", ids: [olderId] },
    ],
  );
  // A device that said `pod_app_routines`: the routine intent it signed for an app's schedule entry, and where each entry stands, told back.
  const appRoutinesSocket = new Socket();
  const signer = new TestClient(appRoutinesSocket);
  const appRoutinesSide = importServer(appRoutinesSocket);
  pass(
    signer,
    appRoutinesSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["pod_app_routines"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["pod_app_routines"] }],
  );
  pass(
    signer,
    appRoutinesSide,
    [{ type: "app_routine", app: "usage", version: 1, run: "fetch", intent: "AAAA" }],
    [{ type: "app_routines", app: "usage", items: [{ run: "fetch", state: "kept" }] }],
  );
  // A device that said `builtin_skills`: a built-in skill turned off, and the list told back whole.
  const builtinSocket = new Socket();
  const switcher = new TestClient(builtinSocket);
  const builtinSide = importServer(builtinSocket);
  pass(
    switcher,
    builtinSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["builtin_skills"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["builtin_skills"] }],
  );
  pass(
    switcher,
    builtinSide,
    [{ type: "builtin_skill_set", id: "weekly-review", on: false }],
    [
      {
        type: "builtin_skills",
        on: true,
        items: [{ id: "weekly-review", title: "Weekly review", subtitle: "A short look back", asks: ["Review my week"], needs: [], off: true }],
      },
    ],
  );
  // A device that said `ghost`: a message in a ghost chat and its reply (rules 1127 and 1128).
  const ghostSocket = new Socket();
  const ghoster = new TestClient(ghostSocket);
  const ghostSide = importServer(ghostSocket);
  pass(
    ghoster,
    ghostSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["ghost"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["ghost"] }],
  );
  pass(
    ghoster,
    ghostSide,
    [{ type: "ghost_send", ghost: "ghost-aB3dE5gH", id: "msg-aB3dE5gH", text: "Hi", before: 0 }],
    [{ type: "ghost_reply", ghost: "ghost-aB3dE5gH", id: "msg-aB3dE5gH", text: "Hello.", final: true }],
  );
  pass(
    ghoster,
    ghostSide,
    [
      { type: "ghost_sync", ghost: "ghost-aB3dE5gH", id: "msg-aB3dE5gH" },
      { type: "ghost_close", ghost: "ghost-aB3dE5gH" },
    ],
    [{ type: "ghost_lost", ghost: "ghost-aB3dE5gH", id: "msg-aB3dE5gH" }],
  );
  // A device that said `uncensored`: its state asked, the click-through accepted, the switch and a side chat fixed, and what the server says of each (rules 1135 to 1140).
  const uncensoredSocket = new Socket();
  const uncensoredClient = new TestClient(uncensoredSocket);
  const uncensoredSide = importServer(uncensoredSocket);
  pass(
    uncensoredClient,
    uncensoredSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["uncensored"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["uncensored"] }],
  );
  pass(
    uncensoredClient,
    uncensoredSide,
    [
      { type: "uncensored_get" },
      { type: "uncensored_accept", opId: "op-aB3dE5gH", termsVersion: "2026-11-19" },
      { type: "uncensored_set", opId: "op-cD4eF6hJ", on: true },
      { type: "uncensored_chat", opId: "op-eF6gH8jK", thread: "thread-aB3dE5gH" },
    ],
    [{ type: "uncensored", offered: true, on: true, current: true, unconfirmed: true, chats: ["thread-aB3dE5gH"], ref: "op-eF6gH8jK" }],
  );
  // A device that said `look_recipe`: a recipe for the picture behind the app, asked and answered (rule 1116).
  const lookSocket = new Socket();
  const looker = new TestClient(lookSocket);
  const lookSide = importServer(lookSocket);
  pass(
    looker,
    lookSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["look_recipe"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["look_recipe"] }],
  );
  const lookBand = { mean: 310, lo: 20, hi: 840, color: "#7A5A6E" };
  pass(
    looker,
    lookSide,
    [
      {
        type: "look_recipe_ask",
        ask: "a1B2c3",
        brief: {
          v: 1,
          shape: "phone",
          size: { width: 1290, height: 2580 },
          measured: { whole: lookBand, top: lookBand, middle: lookBand, bottom: lookBand, busy: 31, colors: ["#E08A4A"] },
          ranges: { blur: [4, 44], dark: [585, 940], light: null, grain: [0, 140], dither: [0, 1000], tint: [0, 350] },
          now: { blur: 4, dark: 585, light: null, grain: 0, dither: 0, tint: null, focal: { x: 500, y: 500 } },
          highlight: "#2A70B8",
        },
        picture: { mime: "image/jpeg", data: "_9j_4AAQSkZJRgABAQ" },
      },
    ],
    [{ type: "look_recipe_result", ask: "a1B2c3", ok: true, recipe: { v: 1, dark: 640, grain: 30, note: "A little dimmer, with grain." } }],
  );
  // A device that said `chats`: an entry where `thread` was sent, and the rest of the list asked for and paged back (rules 1105 and 1106).
  const chatsSocket = new Socket();
  const lister = new TestClient(chatsSocket);
  const chatsSide = importServer(chatsSocket);
  pass(
    lister,
    chatsSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["chats"] }],
    [
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["chats"] },
      { type: "chat", kind: "side", id: "side-1", made: AT - 60_000, last: AT, title: "Lisbon trip", pinned: true, archived: false, at: AT },
    ],
  );
  pass(
    lister,
    chatsSide,
    [{ type: "chats_get", limit: 500, before: { last: AT, id: "side-1" } }],
    [
      {
        type: "chats_page",
        entries: [{ kind: "side", id: "side-2", made: AT - 90_000, last: AT - 30_000, pinned: false, archived: false, at: AT }],
        more: false,
      },
    ],
  );
  // A device that said `music`: its library listed, edited and made to, and the songs and playlists told back.
  const musicSocket = new Socket();
  const musician = new TestClient(musicSocket);
  const musicSide = importServer(musicSocket);
  const song = {
    id: "fAAAAAAAAAAAAAAAAAAAAA",
    file: "fAAAAAAAAAAAAAAAAAAAAA",
    title: "Blue",
    source: "upload",
    favourite: false,
    addedAt: AT,
    plays: 0,
    size: 4096,
    media: "audio/mpeg",
  } as const;
  const list = { id: "pAAAAAAAAAAAAAAAAAAAAA", name: "Drive", tracks: [song.id], at: AT };
  const makeAsk = "a".repeat(22);
  pass(
    musician,
    musicSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["music"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["music"] }],
  );
  pass(
    musician,
    musicSide,
    [
      { type: "music_list", requestId: "r1", query: "blue" },
      { type: "music_add", opId: "o1", files: [song.id] },
      { type: "music_edit", opId: "o2", track: song.id, fields: { favourite: true } },
      { type: "music_remove", opId: "o3", tracks: [song.id], delete: false },
      { type: "playlist_put", opId: "o4", name: "Drive", tracks: [song.id] },
      { type: "playlist_delete", opId: "o5", id: list.id },
      { type: "music_make", ask: makeAsk, prompt: "a calm song", length: 150, takes: 2 },
      { type: "music_make_cancel", ask: makeAsk },
      { type: "music_keep_take", opId: "o6", job: "j1", take: 1 },
      { type: "music_played", tracks: [song.id, song.id] },
    ],
    [
      { type: "music_page", requestId: "r1", tracks: [song], playlists: [list], version: 3 },
      { type: "music_track", track: song },
      { type: "music_gone", tracks: [song.id] },
      { type: "playlist", playlist: list },
      { type: "playlist_gone", id: list.id },
      { type: "music_job", id: "j1", ask: makeAsk, state: "making", startedAt: AT, lengthMs: 150_000, takes: [{ take: 1, state: "making" }] },
      { type: "music_result", ref: "o1", outcome: "refused", code: "limit_reached" },
    ],
  );
  // A device that said `pod_app_server`: a key typed for an app, one cleared, and the state of the keys told back without a value.
  const appKeysSocket = new Socket();
  const keyer = new TestClient(appKeysSocket);
  const appKeysSide = importServer(appKeysSocket);
  pass(
    keyer,
    appKeysSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["pod_app_server"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["pod_app_server"] }],
  );
  pass(
    keyer,
    appKeysSide,
    [{ type: "app_secret_set", app: "usage", name: "claude", value: "plain words only here" }],
    [{ type: "app_secrets", app: "usage", items: [{ name: "claude", set: true, at: 1_794_013_200_000, tail: "here" }] }],
  );
  pass(
    keyer,
    appKeysSide,
    [{ type: "app_secret_clear", app: "usage", name: "claude" }],
    [{ type: "app_secrets", app: "usage", items: [{ name: "claude", set: false }] }],
  );
  // A device that said `signin_hold`: its word for an open sign-in request, once, with the reason in a fixed word.
  const holdSocket = new Socket();
  const holder = new TestClient(holdSocket);
  const holdSide = importServer(holdSocket);
  pass(
    holder,
    holdSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["signin_hold"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["signin_hold"] }],
  );
  pass(holder, holdSide, [{ type: "signin_hold", requestId: "req-1", state: "needs_you", why: "no_password" }], []);

  // A device that said `data_plane`: it opens, feeds and closes channels, and the server answers and pushes on them (rules 1084 to 1086).
  const dataSocket = new Socket();
  const dataDevice = new TestClient(dataSocket);
  const dataSide = importServer(dataSocket);
  pass(
    dataDevice,
    dataSide,
    [{ type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["data_plane"] }],
    [{ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["data_plane"] }],
  );
  pass(
    dataDevice,
    dataSide,
    [
      { type: "data_open", chan: 1, kind: "remote_session", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", have: { epoch: 2, seq: 40 } },
      { type: "data_open", chan: 2, kind: "remote_list", hostId: "host-1" },
      { type: "data_credit", chan: 1, bytes: 1_048_576 },
      { type: "data_close", chan: 2 },
    ],
    [
      { type: "data_ok", chan: 1, epoch: 2, seq: 40 },
      { type: "data_refused", chan: 3, code: "not_found" },
      {
        type: "data_blocks",
        chan: 1,
        epoch: 2,
        seq: 41,
        blocks: [{ id: "b1", order: "o1", ts: "2026-11-11T10:00:00.000Z", role: "user", kind: "text", text: "hello" }],
      },
      {
        type: "data_sessions",
        chan: 2,
        full: true,
        upserts: [{ session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", folder: "~/a", title: "One", state: "working", lastActivityAt: AT }],
        removes: [],
      },
      { type: "data_end", chan: 2 },
    ],
  );

  client.sendText('{"v":1,"type":"dance"}');
  expect(server.read()).toEqual([]);
  client.sendText('{"v":2,"type":"send","clientMessageId":"msg-4","text":"Hello from the future"}');
  expect(server.read()).toEqual([]);
  const errors = client.read();
  expect(errors).toEqual([
    { type: "error", code: "unknown_frame", version: PROTOCOL_VERSION },
    { type: "error", code: "unsupported_version", version: PROTOCOL_VERSION, clientMessageId: "msg-4" },
  ]);
  expect(server.closed).toBe(true);
  seenByClient.push(...errors);

  expect(new Set(seenByServer.map((frame) => frame.type))).toEqual(new Set(clientFrameTypes));
  expect(new Set(seenByClient.map((frame) => frame.type))).toEqual(new Set(serverFrameTypes));
});

test("the server refuses everything but hello and ping before hello, and closes", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "send", clientMessageId: "msg-1", text: "Hi" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "hello_required", version: PROTOCOL_VERSION, clientMessageId: "msg-1" }]);
  expect(server.closed).toBe(true);
});

test("a client of minor 0 gets a device step as another kind, and takes no host frames", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 0, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 0, afterSeq: 0 }]);
  server.send(
    { type: "welcome", minor: server.minor, latestSeq: 0 },
    { type: "step", stepId: "step-1", state: "running", kind: "device", app: "notes", label: "Adding a note on your Mac" },
  );
  expect(client.read()).toEqual([
    { type: "welcome", minor: 0, latestSeq: 0 },
    { type: "step", stepId: "step-1", state: "running", kind: "other", label: "Adding a note on your Mac" },
  ]);
  expect(() => server.send({ type: "hosts", hosts: [] })).toThrow("unknown_frame");
  client.send({ type: "pause_host", hostId: "mac-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 1 neither gets nor sends a side thread's title, pin or archive", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 1, afterSeq: 0 }]);
  expect(() => server.send({ type: "thread", thread: "side-1", at: AT, pinned: true, archived: false })).toThrow("unknown_frame");
  client.send({ type: "thread_set", thread: "side-1", pinned: true });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 3 neither gets nor sends routines", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 3, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 3, afterSeq: 0 }]);
  const routineCard: RoutineCardFrame = {
    type: "card",
    cardId: "card-3",
    kind: "routine",
    state: "open",
    schedule: { tz: "UTC", at: [0] },
    scopes: ["core"],
    expires: AT,
  };
  expect(() => server.send(routineCard)).toThrow("unknown_frame");
  expect(() => server.send({ type: "routines", routines: [] })).toThrow("unknown_frame");
  client.send({ type: "routine_pause", routine: ROUTINE, paused: true });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 96 neither switches the inbox watch nor gets an answer", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 96, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 96, afterSeq: 0 }]);
  expect(() => server.send({ type: "watch_result", opId: "op-1", outcome: "done" })).toThrow("unknown_frame");
  client.send({ type: "watch_set", opId: "op-1", on: true });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 143 neither changes a routine from the device nor gets an answer to it", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 143, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 143, afterSeq: 0 }]);
  expect(() => server.send({ type: "routine_set_result", opId: "set-1", outcome: "done" })).toThrow("unknown_frame");
  client.send({ type: "routine_set", opId: "set-1", routine: ROUTINE, replaces: "a".repeat(43), intent: "qmF2Aw" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 5 neither asks for a run now nor gets an answer to one", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 5, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 5, afterSeq: 0 }]);
  expect(() => server.send({ type: "routine_run_result", requestId: "run-1", outcome: "started" })).toThrow("unknown_frame");
  client.send({ type: "routine_run", requestId: "run-1", routine: ROUTINE });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 8 neither reads nor sets what Sylo keeps", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 8, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 8, afterSeq: 0 }]);
  expect(() => server.send({ type: "keeping", version: 0, remember: true, say: true, leaveOut: [] })).toThrow("unknown_frame");
  expect(() => server.send({ type: "keeping_result", opId: "op-1", outcome: "done" })).toThrow("unknown_frame");
  client.send({ type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: [] }, version: 0 });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
});

test("a client of minor 16 neither reads nor sets the autonomy level, and gets no confirm card", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 16, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 16, afterSeq: 0 }]);
  expect(() => server.send({ type: "autonomy", version: 0, level: "proactive", acts: "proactive", store: "store-a" })).toThrow("unknown_frame");
  expect(() => server.send({ type: "autonomy_result", opId: "op-1", outcome: "done" })).toThrow("unknown_frame");
  expect(() => server.send({ type: "confirm_card", cardId: "card-1", state: "open", what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA", expires: AT })).toThrow(
    "unknown_frame",
  );
  client.send({ type: "autonomy_set", opId: "op-1", level: "conservative", version: 0, store: "store-a" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  client.send({ type: "confirm_answer", cardId: "card-1", yes: true });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
});

test("a client of minor 18 has no sticker book: its zone is ignored, it gets none of the book's frames and its ops are unknown", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  const older = STICKERS_MINOR - 1;
  client.send({ type: "hello", minor: older, afterSeq: 0, zone: "Europe/London" });
  expect(server.read()).toEqual([{ type: "hello", minor: older, afterSeq: 0, zone: "Europe/London" }]);
  expect(server.minor).toBe(older);
  expect(() => server.send({ type: "stickers", earned: [], offered: [], introduced: false })).toThrow("unknown_frame");
  expect(() => server.send({ type: "sticker_result", opId: "op-1", outcome: "done" })).toThrow("unknown_frame");
  client.send({ type: "stickers_seen", opId: "op-1", ids: ["hello-named"] });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  client.send({ type: "sticker_claim", opId: "op-2", id: "hello-kept-words" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 26 has no to-do list: it gets none of the list's frames and its op is unknown", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  const older = TODOS_MINOR - 1;
  client.send({ type: "hello", minor: older, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: older, afterSeq: 0 }]);
  expect(server.minor).toBe(older);
  expect(() => server.send({ type: "todos", items: [], order: [], offered: [] })).toThrow("unknown_frame");
  expect(() => server.send({ type: "todo_result", opId: "op-1", outcome: "done" })).toThrow("unknown_frame");
  client.send({ type: "todo_op", opId: "op-1", op: "order", keys: [] });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 27 has no journal: it gets none of its frames and its reads are unknown", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  const older = JOURNAL_MINOR - 1;
  client.send({ type: "hello", minor: older, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: older, afterSeq: 0 }]);
  expect(() => server.send({ type: "journal", today: "2026-10-06", count: 0, notable: 0 })).toThrow("unknown_frame");
  expect(() => server.send({ type: "journal_result", opId: "op-1", code: "unknown" })).toThrow("unknown_frame");
  client.send({ type: "journal_list", opId: "op-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  client.send({ type: "run_detail_get", opId: "op-2", runId: "run-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 9 neither asks for your Sylo's record nor learns the server's highest minor", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 9, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 9, afterSeq: 0 }]);
  expect(() => server.send({ type: "welcome", minor: 9, latestSeq: 0, serverMinor: PROTOCOL_MINOR })).toThrow();
  server.send({ type: "welcome", minor: 9, latestSeq: 0 });
  expect(client.read()).toEqual([{ type: "welcome", minor: 9, latestSeq: 0 }]);
  const answer = { type: "diagnostics", requestId: "diag-1", serverMinor: 10, model: true, keys: "awake", approvals: 0, routineCards: 0, routines: 0 } as const;
  expect(() => server.send({ ...answer, entries: [], more: false })).toThrow("unknown_frame");
  client.send({ type: "diagnostics_list", requestId: "diag-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 29 asks for no messages around one, and is sent no page of them", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: MESSAGES_AROUND_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: MESSAGES_AROUND_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: MESSAGES_AROUND_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: MESSAGES_AROUND_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() =>
    server.send({ type: "messages_page", requestId: "around-1", messages: [], found: false, moreBefore: false, moreAfter: false, code: "gone" }),
  ).toThrow("unknown_frame");
  client.send({ type: "messages_around", requestId: "around-1", seq: 1, before: 0, after: 0 });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 40 searches nothing, and is sent no page of a search", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: CHAT_SEARCH_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: CHAT_SEARCH_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: CHAT_SEARCH_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: CHAT_SEARCH_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() => server.send({ type: "search_page", requestId: "search-1", hits: [], code: "busy" })).toThrow("unknown_frame");
  client.send({ type: "messages_search", requestId: "search-1", query: "hello" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 75 has no take written down, and is sent no words", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: TRANSCRIBE_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: TRANSCRIBE_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: TRANSCRIBE_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: TRANSCRIBE_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() => server.send({ type: "voice_text", clientMessageId: "say-1", text: "Hello" })).toThrow("unknown_frame");
  client.send({ type: "voice", clientMessageId: "say-1", part: 1, parts: 1, format: "webm", ms: 2000, data: "AAAA", draft: true });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "invalid_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 41 says nothing aloud, and is told a spoken message as plain words", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: VOICE_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: VOICE_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: VOICE_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: VOICE_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() => server.send({ type: "voice_result", clientMessageId: "say-1", code: "busy" })).toThrow("unknown_frame");
  server.send({ type: "message", seq: 1, at: AT, from: "person", text: "Hello there", clientMessageId: "say-1", voice: { ms: 2000, clip: "clip-1" } });
  expect(client.read()).toEqual([{ type: "message", seq: 1, at: AT, from: "person", text: "Hello there", clientMessageId: "say-1" }]);
  client.send({ type: "voice_get", requestId: "play-1", clip: "clip-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 43 asks for no Sparks, and is sent none", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: SPARKS_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: SPARKS_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: SPARKS_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: SPARKS_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() => server.send({ type: "sparks", requestId: "sparks-1", plan: "free", used: 0, limit: 1, renews: 1 })).toThrow("unknown_frame");
  client.send({ type: "sparks_get", requestId: "sparks-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 48 asks for no browser tasks, and is sent none", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: BROWSER_TASKS_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: BROWSER_TASKS_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: BROWSER_TASKS_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: BROWSER_TASKS_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() => server.send({ type: "browser_tasks", opId: "op-1", tasks: [] })).toThrow("unknown_frame");
  client.send({ type: "browser_tasks_get", opId: "op-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 30 asks for no document, and is sent none", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: ARTIFACTS_MINOR - 1, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: ARTIFACTS_MINOR - 1, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: ARTIFACTS_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: ARTIFACTS_MINOR - 1, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  // biome-ignore lint/security/noSecrets: an example document id, not a secret
  expect(() => server.send({ type: "artifact_gone", id: "k3J9x0Qm1uV2aB7cD4eF5g" })).toThrow("unknown_frame");
  client.send({ type: "artifacts_list", requestId: "lib-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of minor 15 asks for no greeting, and is sent no answer to one", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  const older = GREETING_MINOR - 1;
  client.send({ type: "hello", minor: older, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: older, afterSeq: 0 }]);
  server.send({ type: "welcome", minor: older, latestSeq: 0, serverMinor: PROTOCOL_MINOR });
  expect(client.read()).toEqual([{ type: "welcome", minor: older, latestSeq: 0, serverMinor: PROTOCOL_MINOR }]);
  expect(() => server.send({ type: "greeting_result", opId: "greet-1", outcome: "started" })).toThrow("unknown_frame");
  client.send({ type: "greet", opId: "greet-1" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a client of the minor before turns were named is sent a turn's frames without its name, and sets what Sylo keeps without the store's marker", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  const older = TURN_NAMES_MINOR - 1;
  client.send({ type: "hello", minor: older, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: older, afterSeq: 0 }]);
  const kept = { type: "note", note: 4, version: 1, at: AT, by: "sylo", text: "Prefers a window seat", seq: 2, cause: "turn" } as const;
  const message = { type: "message", seq: 3, at: AT, from: "sylo", text: "Noted.", messageId: "m-9" } as const;
  server.send(
    { ...kept, turn: "turn-1" },
    { type: "delta", messageId: "m-9", text: "Noted.", turn: "turn-1" },
    { ...message, turn: "turn-1" },
    { type: "delta", messageId: "m-10", text: "Found three.", runId: "run-1" },
    { type: "keeping", version: 2, remember: true, say: true, leaveOut: [], at: AT, store: "store-a" },
  );
  expect(client.read()).toEqual([
    kept,
    { type: "delta", messageId: "m-9", text: "Noted." },
    message,
    { type: "delta", messageId: "m-10", text: "Found three." },
    { type: "keeping", version: 2, remember: true, say: true, leaveOut: [], at: AT },
  ]);
  const set: ClientFrame = { type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: [] }, version: 2 };
  // A member this connection's minor doesn't define is refused, and the set without it is taken as it always was.
  client.send({ ...set, store: "store-a" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "invalid_frame", version: PROTOCOL_VERSION }]);
  client.send(set);
  expect(server.read()).toEqual([set]);
});

test("a client of minor 6 neither lists nor changes notes, and is told of none", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 6, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 6, afterSeq: 0 }]);
  expect(() => server.send({ type: "notes", store: "store-a", count: 1, changed: AT })).toThrow("unknown_frame");
  expect(() => server.send({ type: "note", note: 1, version: 1, at: AT, by: "sylo", text: "Likes oat milk", cause: "turn" })).toThrow("unknown_frame");
  expect(() => server.send({ type: "note_result", opId: "op-1", outcome: "done", notes: [1] })).toThrow("unknown_frame");
  expect(() => server.send({ type: "notes_page", requestId: "list-1", notes: [], more: false, store: "store-a" })).toThrow("unknown_frame");
  client.send({ type: "notes_list", requestId: "list-1" }, { type: "note_add", opId: "op-1", text: "Likes oat milk" });
  expect(server.read()).toEqual([]);
  const refusal = { type: "error", code: "unknown_frame", version: PROTOCOL_VERSION };
  expect(client.read()).toEqual([refusal, refusal]);
  expect(server.closed).toBe(false);
});

test("a client of minor 4 gets none of your Sylo's reactions and the person's as ever, and no client says whose a reaction is", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 4, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 4, afterSeq: 0 }]);
  expect(() => server.send({ type: "reaction", seq: 1, at: AT, emoji: "❤️", from: "sylo" })).toThrow("unknown_frame");
  expect(() => server.send({ type: "reaction", seq: 1, at: AT, from: "sylo" })).toThrow("unknown_frame");
  server.send({ type: "reaction", seq: 1, at: AT, emoji: "👍" });
  expect(socket.toClient).toEqual([`{"v":1,"type":"reaction","seq":1,"at":${AT},"emoji":"👍"}`]);
  expect(client.read()).toEqual([{ type: "reaction", seq: 1, at: AT, emoji: "👍" }]);
  for (const hello of [4, PROTOCOL_MINOR]) {
    const other = new Socket();
    const claiming = new TestClient(other);
    const taking = clientServer(other);
    claiming.send({ type: "hello", minor: hello, afterSeq: 0 });
    taking.read();
    claiming.sendText('{"v":1,"type":"reaction","seq":1,"emoji":"👍","from":"sylo"}');
    expect(taking.read()).toEqual([]);
    expect(claiming.read()).toEqual([{ type: "error", code: "invalid_frame", version: PROTOCOL_VERSION }]);
    expect(taking.closed).toBe(false);
  }
});

test("a client of minor 2 neither gets nor sends approvals, sub-intent requests or connected accounts", () => {
  const socket = new Socket();
  const client = new TestClient(socket);
  const server = clientServer(socket);
  client.send({ type: "hello", minor: 2, afterSeq: 0 });
  expect(server.read()).toEqual([{ type: "hello", minor: 2, afterSeq: 0 }]);
  expect(() => server.send({ type: "card", cardId: "card-1", kind: "approval", state: "open", action: "oWF2AQ", expires: AT })).toThrow("unknown_frame");
  expect(() => server.send({ type: "intent_request", requestId: "request-1", state: "open", scope: "connectors", reason: "use" })).toThrow("unknown_frame");
  client.send({ type: "connect_account", connectId: "connect-1", provider: "gmail", level: "read", return: "native" });
  expect(server.read()).toEqual([]);
  expect(client.read()).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(false);
});

test("a host and a server pass every frame of a host's connection both ways through the codec", () => {
  const socket = new Socket();
  const host = new TestHost(socket);
  const server = hostServer(socket);
  const seenByServer: HostFrame[] = [];
  const seenByHost: ToHostFrame[] = [];

  function turn(sent: HostFrame[], replies: ToHostFrame[]): void {
    host.send(...sent);
    const received = server.read();
    expect(received).toEqual(sent);
    seenByServer.push(...received);
    server.call(...replies);
    const answered = host.read();
    expect(answered).toEqual(replies);
    seenByHost.push(...answered);
  }

  const hostHello: HostHelloFrame = {
    type: "host_hello",
    hostId: "mac-1",
    secret: "A".repeat(43),
    platform: "macos",
    label: "Studio Mac",
    app: "sylo-mac/0.1.0",
    ops: ["status", "notes_add", "calendar_list"],
    state: "ready",
    data: { v: 1, kinds: ["session", "page", "blob", "list"] },
    streams: [{ chan: 1, session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", epoch: 2, seq: 40 }],
  };
  turn([{ type: "ping" }], [{ type: "pong" }]);
  turn(
    [{ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: "sylo-mac/0.1.0", caps: ["data_plane"] }],
    [{ type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR, caps: ["data_plane"] }],
  );
  expect(server.phase).toBe("host_hello");
  // A pause asked for while the host was away comes first thing (rule 85); only the person resumes it, on the device.
  turn([hostHello], [{ type: "host_pause" }]);
  expect(server.phase).toBe("open");
  turn([{ type: "host_status", state: "paused" }], []);
  turn([], [{ type: "remote_grant", grant: "AAAAAAAAAAAAAAAAAAAAAA" }]);
  turn(
    [{ type: "host_status", state: "ready", ops: ["status", "notes_add", "calendar_list"], label: "Studio Mac" }],
    [
      {
        type: "host_call",
        callId: "call-1",
        op: "notes_add",
        args: { title: "Groceries", text: "eggs\noat milk" },
        budgetMs: 150_000,
        origin: "turn",
        work: "turn-1",
      },
    ],
  );
  turn([{ type: "host_event", callId: "call-1", event: "asking" }], []);
  turn(
    [
      { type: "host_event", callId: "call-1", event: "answered" },
      { type: "host_result", callId: "call-1", outcome: "done", text: "Added the note “Groceries”", grant: "asked" },
    ],
    [{ type: "host_call", callId: "call-2", op: "calendar_list", args: { from: "2026-10-12", days: 1 }, budgetMs: 30_000, origin: "turn", work: "turn-1" }],
  );
  turn([], [{ type: "host_cancel", callId: "call-2", reason: "stopped" }]);
  // A coding run's question, its settling and its end, and a session waiting at the computer (rules 845 and 846).
  turn(
    [
      {
        type: "host_code",
        run: CODE_RUN,
        event: "request",
        request: CODE_REQUEST,
        tool: "Bash",
        input: "npm test",
        hash: "a".repeat(64),
        waitMs: 600_000,
      },
      { type: "host_code", run: CODE_RUN, event: "settled", request: CODE_REQUEST, answer: "lapsed" },
      { type: "host_code", run: CODE_RUN, event: "state", state: "ended", exit: 0, cursor: 40 },
      { type: "host_code", session: CODE_SESSION, event: "state", state: "needs_computer" },
    ],
    [],
  );
  // A finished session's digest handed over for the Journal, and the answer (rule 1076).
  turn(
    [
      {
        type: "host_unit",
        unit: `${CODE_SESSION}.812`,
        session: CODE_SESSION,
        folder: "~/Developer/app",
        through: 812,
        turns: [{ at: 1_793_950_000_000, person: "fix the login redirect", work: ["Ran pnpm test"], reply: "Fixed." }],
      },
    ],
    [{ type: "host_unit_result", unit: `${CODE_SESSION}.812`, outcome: "taken" }],
  );
  // The server tells the host the person's Remote journal switch (rule 1076).
  turn([], [{ type: "host_journal", on: true }]);
  // The data plane (device-host rules 120 and 121): the server opens, feeds and closes channels on the host, which answers and pushes on them.
  turn(
    [],
    [
      { type: "data_open", kind: "session", chan: 1, session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", since: { epoch: 2, seq: 40 }, credit: 4_194_304 },
      { type: "data_credit", chan: 1, bytes: 0 },
      { type: "data_close", chan: 1 },
    ],
  );
  turn(
    [
      { type: "data_ok", chan: 1, epoch: 2, seq: 40 },
      { type: "data_refused", chan: 2, code: "unsupported" },
      {
        type: "data_blocks",
        chan: 1,
        epoch: 2,
        seq: 41,
        blocks: [{ id: "b1", order: "o1", ts: "2026-11-11T10:00:00.000Z", role: "user", kind: "text", text: "hello" }],
      },
      { type: "data_sessions", chan: 5, full: true, upserts: [], removes: [] },
      { type: "data_end", chan: 5 },
    ],
    [],
  );
  turn([{ type: "host_result", callId: "call-2", outcome: "cancelled" }, { type: "host_leave" }], []);

  host.sendText('{"v":1,"type":"send","clientMessageId":"msg-1","text":"Hi"}');
  expect(server.read()).toEqual([]);
  const errors = host.read();
  expect(errors).toEqual([{ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION, clientMessageId: "msg-1" }]);
  expect(server.closed).toBe(false);
  seenByHost.push(...errors);

  expect(new Set(seenByServer.map((frame) => frame.type))).toEqual(new Set(hostFrameTypes));
  expect(new Set(seenByHost.map((frame) => frame.type))).toEqual(new Set(toHostFrameTypes));
});

test("a host's connection takes host_hello and nothing else after hello, and closes on anything else", () => {
  const socket = new Socket();
  const host = new TestHost(socket);
  const server = hostServer(socket);
  host.send({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0 }, { type: "host_status", state: "ready" });
  expect(server.read()).toEqual([{ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0 }]);
  expect(host.read()).toEqual([{ type: "error", code: "hello_required", version: PROTOCOL_VERSION }]);
  expect(server.closed).toBe(true);
});
