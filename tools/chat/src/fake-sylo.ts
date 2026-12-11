// A stand-in for your Sylo on a real local WebSocket, for this client's tests: RFC 6455's handshake and unfragmented frames, and enough of the
// protocol through the codec the Durable Object uses: dev tokens, acks, dedupe by clientMessageId, fan-out, replay, presence, pings, replies
// and reactions when a test says, and, when a test raises its minor, a small list of notes with its ops, its record and the person's Sparks,
// attachments brought in part by part, voice notes, approval cards a test opens, the page stills of browser tasks a test gives, the bodies
// of the documents a test gives, and, when a test says, the profile a device sets.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { AttachCode } from "@sylo/protocol/client/attachments";
import { encodeServerFrame, errorFrame, type Phase, receiveClientFrame } from "@sylo/protocol/client/codec";
import {
  type ApprovalCardFrame,
  type ApproveFrame,
  type ArtifactGetFrame,
  type AttachPutFrame,
  type CardAnswerFrame,
  type CardFrame,
  type ClientFrame,
  type DeclineFrame,
  DIAGNOSTICS_MINOR,
  type DiagnosticsEntry,
  type KeptReactionFrame,
  type ListedNote,
  type ListedPage,
  MAX_DIAGNOSTICS_ENTRIES,
  type MessageFrame,
  type NoteOpFrame,
  PAGES_MINOR,
  PONG_WIRE,
  type ProfileFrame,
  REPLAY_LIMIT,
  type SendFrame,
  type ServerFrame,
  type SteerFrame,
  type SyloProfileFrame,
  type VoiceFrame,
} from "@sylo/protocol/client/frames";
import type { StillFrame, StillNoneFrame } from "@sylo/protocol/client/thumbs";
import type { VoiceResultCode } from "@sylo/protocol/client/voice";

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const BEARER_PREFIX = "sylo.bearer.";
const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;
export const FAKE_AT = Date.UTC(2026, 9, 6, 12, 0, 0);
/** The fake takes no device hosts, so it speaks minor 0 unless a test raises it: in its welcome, what it takes and the version its errors name. */
const FAKE_MINOR = 0;
const FAKE_STORE = "fake-store";

/** An attachment brought in, as the fake kept it: what the device said it was, and its bytes. */
export interface KeptAttachment {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** A voice note heard: its container, how long it ran, and its bytes put back together. */
export interface HeardVoice {
  readonly format: VoiceFrame["format"];
  readonly ms: number;
  readonly bytes: Uint8Array;
}

export interface ReceivedFrame {
  /** Connections are numbered from 1 in the order they opened. */
  readonly connection: number;
  readonly frame: ClientFrame;
}

export class FakeSylo {
  readonly received: ReceivedFrame[] = [];
  readonly transcript: MessageFrame[] = [];
  /** The person's reaction on each message, by its seq: in every sync after the replay. */
  readonly reactions = new Map<number, KeptReactionFrame>();
  /** The choice cards shown, by id, as each now stands: open until the person answers. */
  readonly cards = new Map<string, CardFrame>();
  /** The next message is stored, then every connection closes with 1001 before its ack goes out, as when a deploy lands mid-way. */
  shouldRestartAfterNextStore: boolean = false;
  /** Sent instead of the `welcome`, to try a client on frames it can't take. */
  welcomeWire: string | undefined;
  /** Ops on the notes it takes and never answers, as a Sylo that went quiet would: none unless a test says. */
  mutesOps: boolean = false;
  /** The minor it speaks: 7 for a test of the notes (the client protocol, rules 137 to 153), which it then keeps in `notes`, newest first. */
  minor = FAKE_MINOR;
  /** How many note ops to come it refuses as `busy`, as a Sylo past its minute's ops does, before it carries one out. */
  busyNoteOps = 0;
  readonly notes: ListedNote[] = [];
  /** At the minor that added pages, the pages it keeps, most recently changed first, each with its article (the client protocol, rules 186 to 195). */
  readonly pages: (ListedPage & { readonly article: string })[] = [];
  /** At the minor that added it, your Sylo's record, oldest first, which `diagnostics_list` reads newest first a page at a time (rules 166 to 169). */
  readonly diagnostics: DiagnosticsEntry[] = [];
  /** What the record's summary says the Sylo runs (rule 169), when anything. */
  version: string | undefined;
  /** The person's week of Sparks, which `sparks_get` answers with (rules 576 to 578). */
  sparks = { plan: "free" as const, used: 0, limit: 1000, renews: FAKE_AT + 7 * 24 * 3_600_000 };
  /** Attachments kept, by id. */
  readonly attachments = new Map<string, KeptAttachment>();
  /** Codes the next first parts of an upload are refused with, in order, as a Sylo busy or without keys would. */
  readonly attachRefusals: AttachCode[] = [];
  /** Voice notes heard, by their message's id, and the words each becomes. */
  readonly voices = new Map<string, HeardVoice>();
  voiceWords = "the words of a voice note";
  /** The code the next voice note is refused with, when a test says. */
  voiceRefusal: VoiceResultCode | undefined;
  /** Approval cards, by id: open ones are in every sync. */
  readonly approvals = new Map<string, ApprovalCardFrame>();
  /** At the minor that added page stills, what a `still_get` for a task is answered with, in order (rules 890 to 892); `still_none` for any other. */
  readonly stills = new Map<string, readonly (StillFrame | StillNoneFrame)[]>();
  /** Whether it keeps the profile a device sets and tells it to every connection, as your Sylo does (rules 50 to 52 and 234): only when a test says. */
  keepsProfiles: boolean = false;
  /** The profile it keeps, once a device set one while it kept them. */
  profile: SyloProfileFrame | undefined;
  /** At the minor that added documents, the bodies `artifact_get` reads, by the document's id (rules 436 and 437); any other is `not_found`. */
  readonly documents = new Map<string, { readonly version: number; readonly format: "md" | "html"; readonly text: string }>();
  /** What `approve` frames are checked with: a refusal code, or undefined to take the approval. */
  checkApproval: (frame: ApproveFrame, card: ApprovalCardFrame) => string | undefined = () => undefined;
  /** Your Sylo's message after a card settles, when a test gives one. */
  replyAfterCard: string | undefined;
  readonly #uploads = new Map<string, { received: number; readonly parts: Uint8Array[] }>();
  readonly #takes = new Map<string, (Uint8Array | undefined)[]>();
  #noteIds = 0;
  #notesChanged = 0;
  /** The version each removed note's removal took: a put-back takes the next. */
  /** Each note removed, by id: the version its removal took, and the note as it was, whose author and first keeping a put-back keeps (rule 144). */
  readonly #removed = new Map<number, { readonly version: number; readonly note: ListedNote }>();
  readonly #tokens: ReadonlySet<string>;
  readonly #server: Server;
  readonly #connections = new Map<number, FakeConnection>();
  #opened = 0;

  private constructor(tokens: readonly string[]) {
    this.#tokens = new Set(tokens);
    this.#server = createServer((_request, response) => response.writeHead(426).end());
    this.#server.on("upgrade", (request: IncomingMessage, socket: Duplex) => this.#upgrade(request, socket));
  }

  static async start(tokens: readonly string[]): Promise<FakeSylo> {
    const fake = new FakeSylo(tokens);
    await new Promise<void>((resolve) => fake.#server.listen(0, "127.0.0.1", resolve));
    return fake;
  }

  get url(): string {
    const address = this.#server.address();
    if (address === null || typeof address === "string") {
      throw new Error("the fake Sylo isn't listening");
    }
    return `ws://127.0.0.1:${address.port}/connect`;
  }

  get openConnections(): number {
    return [...this.#connections.values()].filter((connection) => connection.phase === "open").length;
  }

  framesOf(type: ClientFrame["type"]): ClientFrame[] {
    return this.received.filter(({ frame }) => frame.type === type).map(({ frame }) => frame);
  }

  /** Streams `text` onto your Sylo's message `messageId`, to every open connection; with `turn`, as that turn's (rule 172). */
  delta(messageId: string, text: string, turn?: string): void {
    this.tell({ type: "delta", messageId, text, ...(turn === undefined ? {} : { turn }) });
  }

  /** Commits your Sylo's message `messageId` with its whole text, and sends it to every open connection; with `turn`, as that turn's. */
  commit(messageId: string, text: string, turn?: string): void {
    const seq = this.transcript.length + 1;
    const message: MessageFrame = { type: "message", seq, at: FAKE_AT + seq, from: "sylo", text, messageId, ...(turn === undefined ? {} : { turn }) };
    this.transcript.push(message);
    this.tell(message);
  }

  /** Opens an approval card for `action` (an action object's bytes in base64url), and tells every open connection. */
  openApproval(cardId: string, action: string, expires: number = FAKE_AT + 3_600_000): void {
    const card: ApprovalCardFrame = { type: "card", cardId, kind: "approval", state: "open", action, expires };
    this.approvals.set(cardId, card);
    this.tell(card);
  }

  /** Commits your Sylo's message `messageId` in the side thread `thread`, as a turn answering there writes it (rule 55). */
  commitInThread(messageId: string, text: string, thread: string): void {
    const seq = this.transcript.length + 1;
    const message: MessageFrame = { type: "message", seq, at: FAKE_AT + seq, from: "sylo", text, messageId, thread };
    this.transcript.push(message);
    this.tell(message);
  }

  /** Records an event in your Sylo's record, numbered after the last, as the object's own log would. */
  recordEvent(event: string, fields: DiagnosticsEntry["fields"], at: number = FAKE_AT): void {
    this.diagnostics.push({ n: (this.diagnostics.at(-1)?.n ?? 0) + 1, at, event, fields });
  }

  /** Sends `frame` to every open connection, as the minor this fake speaks reads it. */
  tell(frame: ServerFrame): void {
    this.#broadcast(encodeServerFrame(frame, this.minor));
  }

  /** Shows a choice card on every open connection; the person's answer to it is their message (client protocol, rules 35 and 36). */
  showCard(card: CardFrame): void {
    this.cards.set(card.cardId, card);
    this.tell(card);
  }

  /** Keeps the person's reaction on message `seq`, or takes it back without `emoji`, and sends it to every open connection. */
  react(seq: number, emoji?: string): void {
    const reaction: KeptReactionFrame = { type: "reaction", seq, at: FAKE_AT, ...(emoji === undefined ? {} : { emoji }) };
    this.reactions.set(seq, reaction);
    this.#broadcast(encodeServerFrame(reaction));
  }

  closeAll(code: number): void {
    for (const connection of this.#connections.values()) {
      connection.close(code);
    }
  }

  async stop(): Promise<void> {
    this.closeAll(1001);
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #upgrade(request: IncomingMessage, socket: Duplex): void {
    const offered = (request.headers["sec-websocket-protocol"] ?? "").split(",").map((value) => value.trim());
    const tokens = offered.filter((value) => value.startsWith(BEARER_PREFIX)).map((value) => value.slice(BEARER_PREFIX.length));
    const key = request.headers["sec-websocket-key"];
    if (!offered.includes("sylo") || key === undefined) {
      socket.end("HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    const [token] = tokens;
    if (tokens.length !== 1 || token === undefined || !this.#tokens.has(token)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(`${key}${ACCEPT_GUID}`).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "upgrade: websocket",
        "connection: Upgrade",
        `sec-websocket-accept: ${accept}`,
        "sec-websocket-protocol: sylo",
        "",
        "",
      ].join("\r\n"),
    );
    this.#opened += 1;
    const id = this.#opened;
    const connection = new FakeConnection(socket, (text) => this.#receive(id, connection, text));
    this.#connections.set(id, connection);
    socket.on("close", () => this.#connections.delete(id));
  }

  #receive(id: number, connection: FakeConnection, text: string): void {
    const received = receiveClientFrame(connection.phase, text, { role: "client", minor: this.minor });
    if (!received.ok) {
      connection.send(encodeServerFrame(errorFrame(received, this.minor), this.minor));
      if (received.close) {
        connection.close(1002);
      }
      return;
    }
    const { frame } = received;
    this.received.push({ connection: id, frame });
    switch (frame.type) {
      case "hello":
        this.#open(connection, frame.afterSeq);
        break;
      case "ping":
        connection.send(PONG_WIRE);
        break;
      case "send":
      case "steer":
        this.#admit(connection, frame);
        break;
      case "attach_put":
        this.#attachPart(connection, frame);
        break;
      case "voice":
        this.#voicePart(connection, frame);
        break;
      case "approve":
      case "decline":
        this.#answerCard(connection, frame);
        break;
      case "card_answer":
        this.#answerChoice(connection, frame);
        break;
      case "notes_list":
        connection.send(
          encodeServerFrame({
            type: "notes_page",
            requestId: frame.requestId,
            notes: this.notes.filter((note) => frame.before === undefined || note.note < frame.before),
            more: false,
            store: FAKE_STORE,
          }),
        );
        break;
      case "pages_list":
        connection.send(
          encodeServerFrame({
            type: "pages_page",
            requestId: frame.requestId,
            pages: this.pages.map(({ article: _, ...page }) => page),
            more: false,
            store: FAKE_STORE,
          }),
        );
        break;
      case "page_get": {
        const found = this.pages.find((page) => page.page === frame.page || page.address === frame.address);
        if (found === undefined) {
          connection.send(encodeServerFrame({ type: "page_article", requestId: frame.requestId, code: "gone" }));
        } else {
          const { size: _, ...page } = found;
          connection.send(encodeServerFrame({ type: "page_article", requestId: frame.requestId, store: FAKE_STORE, pins: 0, conflicts: 0, ...page }));
        }
        break;
      }
      case "page_edit":
      case "page_remove": {
        const found = this.pages.find((page) => page.page === frame.page);
        if (found === undefined || found.version !== frame.version) {
          connection.send(encodeServerFrame({ type: "page_result", opId: frame.opId, outcome: "refused", code: found === undefined ? "gone" : "changed" }));
        } else if (frame.type === "page_remove") {
          this.pages.splice(this.pages.indexOf(found), 1);
          connection.send(encodeServerFrame({ type: "page_result", opId: frame.opId, outcome: "done", page: found.page, version: found.version + 1 }));
        } else {
          const edited = found as { version: number; article: string; size: number };
          edited.version += 1;
          edited.article = frame.article;
          edited.size = frame.article.length;
          connection.send(encodeServerFrame({ type: "page_result", opId: frame.opId, outcome: "done", page: found.page, version: edited.version }));
        }
        break;
      }
      case "note_add":
      case "note_edit":
      case "notes_remove":
      case "note_restore":
        if (!this.mutesOps) {
          this.#noteOp(connection, frame);
        }
        break;
      case "diagnostics_list": {
        const older = this.diagnostics.filter((entry) => frame.before === undefined || entry.n < frame.before).reverse();
        const entries = older.slice(0, MAX_DIAGNOSTICS_ENTRIES);
        const summary = { serverMinor: this.minor, model: true, keys: "unsealed" as const, approvals: 0, routineCards: 0, routines: 0 };
        const version = this.version === undefined ? {} : { version: this.version };
        connection.send(
          encodeServerFrame(
            { type: "diagnostics", requestId: frame.requestId, ...summary, ...version, entries, more: older.length > entries.length },
            this.minor,
          ),
        );
        break;
      }
      case "sparks_get":
        connection.send(encodeServerFrame({ type: "sparks", requestId: frame.requestId, ...this.sparks }, this.minor));
        break;
      case "still_get":
        this.#answerStill(connection, frame.runId);
        break;
      case "profile":
        this.#keepProfile(frame);
        break;
      case "artifact_get":
        this.#answerDocument(connection, frame);
        break;
      default:
        break;
    }
  }

  /** A device's profile, kept and told to every connection when the test says it keeps them (rules 50 to 52 and 234). */
  #keepProfile(frame: ProfileFrame): void {
    if (this.keepsProfiles) {
      const { name, character, personName } = frame;
      this.profile = { type: "profile", name, character, ...(typeof personName === "string" ? { personName } : {}), at: FAKE_AT };
      this.tell(this.profile);
    }
  }

  /** An `artifact_get` answered on the connection that asked: the body the test gave, whole, or `not_found` (rule 437). */
  #answerDocument(connection: FakeConnection, frame: ArtifactGetFrame): void {
    const kept = this.documents.get(frame.id);
    const body =
      kept === undefined
        ? { code: "not_found" as const }
        : { version: kept.version, format: kept.format, text: kept.text, bytes: new TextEncoder().encode(kept.text).length };
    connection.send(encodeServerFrame({ type: "artifact_body", requestId: frame.requestId, id: frame.id, ...body }, this.minor));
  }

  /** A `still_get` answered on the connection that asked: what the test gave for the task, in order, or `still_none`. */
  #answerStill(connection: FakeConnection, runId: string): void {
    for (const answer of this.stills.get(runId) ?? [{ type: "still_none", runId }]) {
      connection.send(encodeServerFrame(answer, this.minor));
    }
  }

  /** One op on the notes, told to every connection before its answer goes to the one that asked (rules 141 and 143). */
  #noteOp(connection: FakeConnection, frame: Exclude<NoteOpFrame, { type: "notes_import" | "notes_label" }>): void {
    if (this.busyNoteOps > 0) {
      this.busyNoteOps -= 1;
      connection.send(encodeServerFrame({ type: "note_result", opId: frame.opId, outcome: "refused", code: "busy" }));
      return;
    }
    const result = this.#carryOut(connection, frame);
    connection.send(encodeServerFrame({ type: "note_result", opId: frame.opId, outcome: "code" in result ? "refused" : "done", ...result }));
  }

  #carryOut(
    connection: FakeConnection,
    frame: Exclude<NoteOpFrame, { type: "notes_import" | "notes_label" }>,
  ): { readonly notes: number[] } | { readonly code: string } {
    const at = FAKE_AT + this.#notesChanged + 1;
    const labelled = (topic: string | undefined): { readonly topic?: string } => (topic === undefined || topic === "" ? {} : { topic });
    switch (frame.type) {
      case "note_add":
        return { notes: [this.#added(frame.text.trim(), frame.topic, frame.about, at)] };
      case "note_restore":
        return this.#restored(frame.note, frame.text, frame.topic, frame.about, frame.sensitive);
      case "note_edit": {
        const held = this.notes.find((note) => note.note === frame.note);
        if (held === undefined) {
          return { code: "gone" };
        }
        if (held.version !== frame.version) {
          connection.send(encodeServerFrame({ type: "note", ...held }));
          return { code: "changed" };
        }
        const { topic: before, ...rest } = held;
        return { notes: [this.#keep({ ...rest, text: frame.text ?? held.text, version: held.version + 1, ...labelled(frame.topic ?? before) })] };
      }
      case "notes_remove": {
        const gone = this.notes.filter((note) => frame.notes?.some((named) => named.note === note.note && named.version === note.version) === true);
        for (const note of gone) {
          this.notes.splice(this.notes.indexOf(note), 1);
          this.#removed.set(note.note, { version: note.version + 1, note });
          this.#noteChanged({ type: "note", note: note.note, version: note.version + 1, gone: at, cause: "device" });
        }
        return { notes: gone.map((note) => note.note).sort((first, second) => first - second) };
      }
    }
  }

  /** A note added: its id one past every id given, the notes a test put in place included (rule 138). */
  #added(text: string, topic: string | undefined, about: ListedNote["about"], at: number): number {
    this.#noteIds = Math.max(this.#noteIds, ...this.notes.map((note) => note.note), ...this.#removed.keys()) + 1;
    return this.#keep({
      note: this.#noteIds,
      version: 1,
      at,
      by: "you",
      text,
      ...(topic === undefined || topic === "" ? {} : { topic }),
      ...(about === undefined ? {} : { about }),
    });
  }

  /** A note put back under its id with the words given, who wrote it and when it was first kept as they were (rule 144). */
  #restored(
    id: number,
    text: string,
    topic: string | undefined,
    about: ListedNote["about"],
    sensitive: true | undefined,
  ): { readonly notes: number[] } | { readonly code: string } {
    const removal = this.#removed.get(id);
    if (removal === undefined) {
      return { code: "gone" };
    }
    this.#removed.delete(id);
    const { topic: _topic, about: _about, sensitive: _sensitive, ...was } = removal.note;
    return {
      notes: [
        this.#keep({
          ...was,
          version: removal.version + 1,
          text,
          ...(topic === undefined || topic === "" ? {} : { topic }),
          ...(about === undefined ? {} : { about }),
          ...(sensitive === undefined ? {} : { sensitive }),
        }),
      ],
    };
  }

  /** Keeps `note` in place of the one with its id, in order of id, and tells every connection. */
  #keep(note: ListedNote): number {
    const others = this.notes.filter((each) => each.note !== note.note);
    this.notes.splice(0, this.notes.length, ...[...others, note].sort((a, b) => b.note - a.note));
    this.#noteChanged({ type: "note", ...note, cause: "device" });
    return note.note;
  }

  #noteChanged(frame: ServerFrame): void {
    const after = this.#notesChanged;
    this.#notesChanged += 1;
    this.#broadcast(encodeServerFrame(frame));
    this.#broadcast(encodeServerFrame({ type: "notes", store: FAKE_STORE, count: this.notes.length, changed: this.#notesChanged, after }));
  }

  #open(connection: FakeConnection, afterSeq: number): void {
    if (this.welcomeWire !== undefined) {
      connection.send(this.welcomeWire);
      return;
    }
    const latestSeq = this.transcript.length;
    const from = afterSeq > latestSeq ? 0 : afterSeq;
    // From the minor that says so on, a welcome names the highest minor the server speaks (the client protocol, rule 10): this fake's own.
    const highest = this.minor >= DIAGNOSTICS_MINOR ? { serverMinor: this.minor } : {};
    connection.send(encodeServerFrame({ type: "welcome", minor: this.minor, latestSeq, ...highest }));
    for (const message of this.transcript.filter(({ seq }) => seq > from).slice(-REPLAY_LIMIT)) {
      connection.send(encodeServerFrame(message));
    }
    for (const reaction of [...this.reactions.values()].sort((a, b) => a.seq - b.seq)) {
      connection.send(encodeServerFrame(reaction));
    }
    connection.send(encodeServerFrame({ type: "presence", state: "idle", since: FAKE_AT }));
    if (this.minor >= 7) {
      connection.send(encodeServerFrame({ type: "notes", store: FAKE_STORE, count: this.notes.length, changed: this.#notesChanged }));
    }
    if (this.minor >= PAGES_MINOR) {
      connection.send(encodeServerFrame({ type: "pages", store: FAKE_STORE, count: this.pages.length, changed: 0 }));
    }
    for (const card of [...this.approvals.values(), ...this.cards.values()]) {
      if (card.state === "open") {
        connection.send(encodeServerFrame(card, this.minor));
      }
    }
    connection.phase = "open";
  }

  #admit(connection: FakeConnection, frame: SendFrame | SteerFrame): void {
    const stored = this.transcript.find((committed) => committed.from === "person" && committed.clientMessageId === frame.clientMessageId);
    const attached = frame.type === "send" ? (frame.attachments ?? []) : [];
    const refs = attached.map((id) => {
      const kept = this.attachments.get(id);
      const kind = kept?.mime.startsWith("image/") === true ? ("image" as const) : ("file" as const);
      return { id, kind, name: kept?.name ?? "gone", mime: kept?.mime ?? "application/octet-stream", size: kept?.bytes.length ?? 1 };
    });
    const message: MessageFrame = stored ?? {
      type: "message",
      seq: this.transcript.length + 1,
      at: FAKE_AT + this.transcript.length + 1,
      from: "person",
      text: frame.text,
      clientMessageId: frame.clientMessageId,
      ...(frame.type === "steer" ? { runId: frame.runId } : {}),
      ...(refs.length === 0 ? {} : { attachments: refs }),
      ...(frame.thread === undefined ? {} : { thread: frame.thread }),
    };
    if (stored === undefined) {
      this.transcript.push(message);
    }
    if (this.shouldRestartAfterNextStore) {
      this.shouldRestartAfterNextStore = false;
      this.closeAll(1001);
      return;
    }
    connection.send(encodeServerFrame({ type: "ack", clientMessageId: frame.clientMessageId, seq: message.seq, at: message.at }));
    if (stored === undefined) {
      this.#broadcast(encodeServerFrame(message));
    }
  }

  /** A choice card answered: the person's message with the labels picked, and the card answered on every connection. One not open is refused. */
  #answerChoice(connection: FakeConnection, frame: CardAnswerFrame): void {
    const card = this.cards.get(frame.cardId);
    const picked = card?.options.filter((option) => frame.chosen.includes(option.id)) ?? [];
    if (card === undefined || card.state !== "open" || picked.length !== frame.chosen.length) {
      connection.send(encodeServerFrame(errorFrame({ ok: false, code: "invalid_frame", clientMessageId: frame.clientMessageId }, FAKE_MINOR)));
      return;
    }
    const message: MessageFrame = {
      type: "message",
      seq: this.transcript.length + 1,
      at: FAKE_AT + this.transcript.length + 1,
      from: "person",
      text: picked.map((option) => option.label).join(", "),
      clientMessageId: frame.clientMessageId,
      cardId: card.cardId,
    };
    this.transcript.push(message);
    connection.send(encodeServerFrame({ type: "ack", clientMessageId: frame.clientMessageId, seq: message.seq, at: message.at }));
    this.#broadcast(encodeServerFrame(message));
    const answered: CardFrame = { ...card, state: "answered", chosen: frame.chosen };
    this.cards.set(card.cardId, answered);
    this.tell(answered);
  }

  /** One part of an upload, answered as rule 550 says: the next is asked for, the last keeps the whole, or the first is refused when a test says. */
  #attachPart(connection: FakeConnection, frame: AttachPutFrame): void {
    const answer = (result: Record<string, unknown>): void =>
      connection.send(encodeServerFrame({ type: "attach_result", opId: frame.opId, attach: frame.attach, ...result } as ServerFrame, this.minor));
    const refusal = frame.part === 1 ? this.attachRefusals.shift() : undefined;
    if (refusal !== undefined) {
      answer({ outcome: "refused", code: refusal });
      return;
    }
    const upload = frame.part === 1 ? { received: 0, parts: [] } : this.#uploads.get(frame.attach);
    if (upload === undefined || upload.received !== frame.part - 1) {
      answer({ outcome: "refused", code: "refused" });
      return;
    }
    upload.parts.push(decodeBase64url(frame.data) ?? new Uint8Array());
    upload.received = frame.part;
    this.#uploads.set(frame.attach, upload);
    if (frame.part < frame.parts) {
      answer({ outcome: "part", received: frame.part });
      return;
    }
    const bytes = new Uint8Array(Buffer.concat(upload.parts));
    this.#uploads.delete(frame.attach);
    this.attachments.set(frame.attach, { name: frame.name, mime: frame.mime, bytes });
    const kind = frame.mime.startsWith("image/") ? "image" : "file";
    answer({ outcome: "done", kind, mime: frame.mime, size: bytes.length, ...(kind === "image" ? { w: 640, h: 480 } : {}) });
  }

  /** A voice note's parts, put back together; once whole it becomes the person's message, told before it is acknowledged. */
  #voicePart(connection: FakeConnection, frame: VoiceFrame): void {
    const parts = this.#takes.get(frame.clientMessageId) ?? Array.from({ length: frame.parts }, (): Uint8Array | undefined => undefined);
    parts[frame.part - 1] = decodeBase64url(frame.data);
    this.#takes.set(frame.clientMessageId, parts);
    const whole = parts.filter((part): part is Uint8Array => part !== undefined);
    if (whole.length < parts.length) {
      return;
    }
    this.#takes.delete(frame.clientMessageId);
    if (this.voiceRefusal !== undefined) {
      connection.send(encodeServerFrame({ type: "voice_result", clientMessageId: frame.clientMessageId, code: this.voiceRefusal }, this.minor));
      return;
    }
    this.voices.set(frame.clientMessageId, { format: frame.format, ms: frame.ms, bytes: new Uint8Array(Buffer.concat(whole)) });
    const seq = this.transcript.length + 1;
    const message: MessageFrame = {
      type: "message",
      seq,
      at: FAKE_AT + seq,
      from: "person",
      text: this.voiceWords,
      clientMessageId: frame.clientMessageId,
      voice: { ms: frame.ms },
    };
    this.transcript.push(message);
    this.#broadcast(encodeServerFrame(message, this.minor));
    connection.send(encodeServerFrame({ type: "ack", clientMessageId: frame.clientMessageId, seq, at: message.at }));
  }

  /** A device's answer to an approval card (rules 97 to 99): checked as a test says, then approved and carried out, or declined. */
  #answerCard(connection: FakeConnection, frame: ApproveFrame | DeclineFrame): void {
    const card = this.approvals.get(frame.cardId);
    if (card === undefined) {
      connection.send(encodeServerFrame(errorFrame({ ok: false, code: "invalid_frame" }, this.minor), this.minor));
      return;
    }
    if (card.state !== "open") {
      connection.send(encodeServerFrame(card, this.minor));
      return;
    }
    const code = frame.type === "approve" ? this.checkApproval(frame, card) : undefined;
    if (code !== undefined) {
      connection.send(encodeServerFrame({ type: "approval_refused", cardId: card.cardId, code }, this.minor));
      return;
    }
    const settled: ApprovalCardFrame = { ...card, state: frame.type === "approve" ? "approved" : "declined" };
    this.approvals.set(card.cardId, settled);
    this.tell(settled);
    if (frame.type === "approve") {
      const done: ApprovalCardFrame = { ...settled, outcome: "done" };
      this.approvals.set(card.cardId, done);
      setTimeout(() => this.tell(done), 20);
    }
    const reply = this.replyAfterCard;
    if (reply !== undefined) {
      setTimeout(() => this.commit(`reply-${card.cardId}`, reply), 40);
    }
  }

  #broadcast(wire: string): void {
    for (const open of this.#connections.values()) {
      if (open.phase === "open") {
        open.send(wire);
      }
    }
  }
}

class FakeConnection {
  phase: Phase = "hello";
  readonly #socket: Duplex;
  #buffer: Buffer = Buffer.alloc(0);

  constructor(socket: Duplex, onText: (text: string) => void) {
    this.#socket = socket;
    socket.on("data", (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      for (let frame = readFrame(this.#buffer); frame !== undefined; frame = readFrame(this.#buffer)) {
        this.#buffer = this.#buffer.subarray(frame.size);
        if (frame.opcode === OPCODE_TEXT) {
          onText(frame.payload.toString("utf8"));
        } else if (frame.opcode === OPCODE_PING) {
          socket.write(encodeFrame(OPCODE_PONG, frame.payload));
        } else if (frame.opcode === OPCODE_CLOSE) {
          this.close(frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000);
        }
      }
    });
    socket.on("error", () => socket.destroy());
  }

  send(text: string): void {
    if (this.#socket.writable) {
      this.#socket.write(encodeFrame(OPCODE_TEXT, Buffer.from(text, "utf8")));
    }
  }

  close(code: number): void {
    this.phase = "hello";
    if (this.#socket.writable) {
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      this.#socket.end(encodeFrame(OPCODE_CLOSE, payload));
    }
  }
}

interface WireFrame {
  readonly opcode: number;
  readonly payload: Buffer;
  readonly size: number;
}

// A client's frames are masked (RFC 6455 section 5.3); a length of 126 or 127 means a 16- or 64-bit length follows, and test frames stay far under
// 2^32, so the 64-bit form's high half is skipped.
function readFrame(buffer: Buffer): WireFrame | undefined {
  if (buffer.length < 2) {
    return undefined;
  }
  const opcode = buffer.readUInt8(0) & 0x0f;
  const isMasked = (buffer.readUInt8(1) & 0x80) !== 0;
  let length = buffer.readUInt8(1) & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) {
      return undefined;
    }
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) {
      return undefined;
    }
    length = buffer.readUInt32BE(6);
    offset = 10;
  }
  const maskAt = offset;
  offset += isMasked ? 4 : 0;
  if (buffer.length < offset + length) {
    return undefined;
  }
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (isMasked) {
    for (let index = 0; index < length; index += 1) {
      payload.writeUInt8(payload.readUInt8(index) ^ buffer.readUInt8(maskAt + (index % 4)), index);
    }
  }
  return { opcode, payload, size: offset + length };
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  let head: Buffer;
  if (payload.length < 126) {
    head = Buffer.from([0x80 | opcode, payload.length]);
  } else if (payload.length < 65_536) {
    head = Buffer.alloc(4);
    head.writeUInt8(0x80 | opcode, 0);
    head.writeUInt8(126, 1);
    head.writeUInt16BE(payload.length, 2);
  } else {
    head = Buffer.alloc(10);
    head.writeUInt8(0x80 | opcode, 0);
    head.writeUInt8(127, 1);
    head.writeUInt32BE(payload.length, 6);
  }
  return Buffer.concat([head, payload]);
}
