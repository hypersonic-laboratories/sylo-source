// `PhoneCall`: one call's own Durable Object, beside the line in North America, created by the person's Sylo when the business answers and
// named by the call's id. It takes the call's one-way media stream (both tracks) from the line, seals the recording as it arrives and feeds
// listen-in while someone listens. It holds that one call's state and nothing that opens the person's data: each recording part's key is
// made here, wrapped to the person's `conversation` public key in the part's header and dropped when the part ends, so what it stores it
// can never read again (the contract: @sylo/call/contract).
//
// - **Recording.** Each message of the stream goes through `CallStream` (@sylo/call/stream): tracks aligned into stereo, cut into 5-second
//   segments, each sealed at once and written to SQLite with its part's running length. At most one segment of audio is held unsealed.
// - **Restarts.** A deploy or restart drops the stream and the open part's key. The segments stored stay complete and sealed; the part is
//   closed where its last stored segment ends. The stream starts again from the line's `streaming.stopped` webhook or this object's 5-second
//   alarm (`streaming_start`), into a new part with a new key, and the gap between the two parts is reported to the person's Sylo, which
//   names it in the transcript. A memory lost without a deploy (the stream still connected) closes the part the same way, and the next message
//   opens a new one.
// - **Listen-in.** While your Sylo holds a listener (and renews the lease), the stereo is raised to 48 kHz PCM and sent to Realtime SFU's
//   WebSocket adapter, which connects to this object at an address only this feed has. The SFU doesn't reconnect: after a restart, or once
//   the adapter drops, a new feed is opened and your Sylo told, so it ends the old listen-ins and the person may listen again.
// - **Handing over.** When the call ends your Sylo copies the parts out (`parts`, `segments`), checks each against what it was told, keeps
//   them, and calls `purge`; this object then deletes everything. Parts nobody takes are deleted a day after the end.
//
// Logs carry the call's id, part numbers, counts, codes and durations: never a number, a word or a sound.

import { DurableObject } from "cloudflare:workers";
import {
  LISTEN_LEASE_MS,
  type ListenFeed,
  MAX_SEGMENTS_BATCH,
  type PartRecord,
  type PhoneCallApi,
  type PhoneCallEvent,
  type PhoneCallSetup,
  type SealedSegment,
  syloOfSlot,
} from "@sylo/call/contract";
import { audioMs, PART_SEGMENTS } from "@sylo/call/recording";
import { CallStream } from "@sylo/call/stream";
import { type RecordingPart, type Result, SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_CALL_AT, MAX_CALL_PARTS } from "@sylo/protocol/client/call";
import { cryptoEnvironment, readDeployment } from "../env.ts";
import { errorName, logEvent } from "../log.ts";
import { serverIdentityFor } from "../services/choose.ts";
import { instanceOptions } from "../services/services.ts";
import { answeringCloseCode } from "../sockets.ts";
import { syloNamespace } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import { isCallId, isFeedId, listenSecret, mintClientState, streamSecret } from "./client-state.ts";
import { PHONE_PATHS } from "./config.ts";
import { phoneLine } from "./line.ts";
import { RealtimeSfu } from "./sfu.ts";
import { TelnyxError } from "./telnyx.ts";

/** How often the alarm checks the stream and the feed while the call is live. */
export const WATCH_MS = 5000;
/** A stream that has sent nothing for this long is taken as lost and started again. */
export const STALL_MS = 10_000;
/** How long after asking for a stream the alarm waits for it before asking again. */
export const STREAM_WAIT_MS = 5000;
/** How long an opened feed may wait for the SFU to connect before it is opened again. */
export const FEED_WAIT_MS = 10_000;
/** Parts nobody took are deleted this long after the call ended. */
export const UNCLAIMED_MS = 24 * 60 * 60_000;
/** Past the longest call and this much, a call nobody ended ends itself. */
const OVERRUN_MS = 60_000;
/** How recently audio must have come for listen-in to start: a stream that isn't flowing has nothing to feed. */
const FLOWING_MS = 5000;
const LINE_TAG = "line";
const FEED_TAG = "feed";
const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/u;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS call (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    setup TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('live', 'ended')),
    streams INTEGER NOT NULL DEFAULT 0,
    stream_asked INTEGER,
    lost INTEGER NOT NULL DEFAULT 0 CHECK (lost IN (0, 1)),
    listen_until INTEGER NOT NULL DEFAULT 0,
    feed TEXT,
    ended_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS parts (
    id TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL UNIQUE,
    offset_ms INTEGER NOT NULL,
    length_ms INTEGER NOT NULL DEFAULT 0,
    segments INTEGER NOT NULL DEFAULT 0,
    header BLOB NOT NULL,
    open INTEGER NOT NULL CHECK (open IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS segments (
    part TEXT NOT NULL REFERENCES parts (id),
    idx INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    audio_bytes INTEGER NOT NULL,
    PRIMARY KEY (part, idx)
  );
`;

/** The feed as stored: its id (in its address), the SFU's adapter, and the session and track a listener pulls. */
interface StoredFeed {
  readonly id: string;
  readonly adapter: string;
  readonly session: string;
  readonly track: string;
  readonly at: number;
}

interface CallRow {
  readonly setup: PhoneCallSetup;
  readonly state: "live" | "ended";
  readonly streams: number;
  readonly streamAsked: number | undefined;
  readonly lost: boolean;
  readonly listenUntil: number;
  readonly feed: StoredFeed | undefined;
  readonly endedAt: number | undefined;
}

/** The part being written: its place, the core's open part (which holds its key) and the stream that feeds it. */
interface OpenPart {
  readonly id: string;
  readonly sequence: number;
  readonly offsetMs: number;
  readonly sealer: RecordingPart;
  readonly stream: CallStream;
  streamId: string | undefined;
  segments: number;
  audioBytes: number;
}

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new SyloCryptoError(`the core refused: ${outcome.code}`);
  }
  return outcome;
}

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number") {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function bytes(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

function isSetup(value: unknown): value is PhoneCallSetup {
  const setup = value as Partial<PhoneCallSetup> | null;
  return (
    typeof setup?.call === "string" &&
    isCallId(setup.call) &&
    typeof setup.slot === "string" &&
    syloOfSlot(setup.slot) !== undefined &&
    typeof setup.record === "boolean" &&
    typeof setup.kem === "number" &&
    typeof setup.conversationKey === "string" &&
    decodeBase64url(setup.conversationKey)?.length === 32 &&
    typeof setup.callControlId === "string" &&
    /^[\x21-\x7e]{1,256}$/u.test(setup.callControlId) &&
    typeof setup.answeredAt === "number" &&
    Number.isSafeInteger(setup.answeredAt)
  );
}

function readFeed(value: SqlStorageValue | undefined): StoredFeed | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const feed = JSON.parse(value) as StoredFeed;
  return isFeedId(feed.id) && SESSION_RE.test(feed.session) ? feed : undefined;
}

/** One call's own object (see the file's comment). Its methods are the contract's `PhoneCallApi`, called by the person's Sylo. */
export class PhoneCall extends DurableObject<SyloEnv> implements PhoneCallApi {
  #crypto: SyloCrypto | undefined;
  #row: CallRow | undefined;
  #open: OpenPart | undefined;
  #lastMediaAt = 0;
  #feedSocket: WebSocket | undefined;
  /** When this life of the object began: a stream still connected from an earlier life counts as quiet from then. */
  readonly #wokeAt = Date.now();
  #telling: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: SyloEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(SCHEMA);
  }

  async setup(setup: PhoneCallSetup): Promise<void> {
    if (!isSetup(setup)) {
      throw new TypeError("a call's setup of the wrong shape");
    }
    const held = this.#read();
    if (held !== undefined) {
      if (held.setup.call !== setup.call) {
        throw new Error("this object is another call's");
      }
      return;
    }
    this.ctx.storage.sql.exec("INSERT INTO call (id, setup, state) VALUES (1, ?, 'live')", JSON.stringify(setup));
    this.#row = undefined;
    logEvent("phone.call", { call: setup.call, op: "setup", record: setup.record });
    await this.ctx.storage.setAlarm(this.#nextWatch(setup));
    if (setup.record) {
      await this.#startStream();
    }
  }

  async streamStopped(stream?: string): Promise<void> {
    const row = this.#read();
    if (row?.state !== "live" || !row.setup.record) {
      return;
    }
    const open = this.#open;
    // A webhook for a stream already replaced, or one heard while the stream asked for after it is on its way, changes nothing: Telnyx
    // sends a webhook more than once, and it can come after the alarm started the next stream.
    if (stream !== undefined && open?.streamId !== undefined && open.streamId !== stream) {
      return;
    }
    if (open === undefined && row.streamAsked !== undefined && Date.now() - row.streamAsked < STREAM_WAIT_MS) {
      return;
    }
    await this.#restart();
  }

  /** The stream is gone: its part ends where it stopped, and the line is asked for a new one. */
  async #restart(): Promise<void> {
    this.#closePart("stopped");
    for (const socket of this.ctx.getWebSockets(LINE_TAG)) {
      socket.close(1000, "stream stopped");
    }
    await this.#startStream();
  }

  async listen(on: boolean): Promise<ListenFeed | undefined> {
    const row = this.#read();
    if (!on) {
      if (row !== undefined) {
        this.ctx.storage.sql.exec("UPDATE call SET listen_until = 0");
        this.#row = undefined;
        await this.#closeFeed("unheard");
      }
      return undefined;
    }
    if (row?.state !== "live" || !row.setup.record || Date.now() - this.#lastMediaAt > FLOWING_MS) {
      return undefined;
    }
    this.ctx.storage.sql.exec("UPDATE call SET listen_until = ?", Date.now() + LISTEN_LEASE_MS);
    this.#row = undefined;
    const feed = row.feed ?? (await this.#openFeed(row));
    return feed === undefined ? undefined : { session: feed.session, track: feed.track };
  }

  async end(): Promise<void> {
    const row = this.#read();
    if (row === undefined || row.state === "ended") {
      return;
    }
    this.#closePart("ended");
    await this.#closeFeed("ended");
    for (const socket of this.ctx.getWebSockets(LINE_TAG)) {
      socket.close(1000, "call ended");
    }
    const now = Date.now();
    this.ctx.storage.sql.exec("UPDATE call SET state = 'ended', ended_at = ?, listen_until = 0", now);
    this.#row = undefined;
    await this.ctx.storage.setAlarm(now + UNCLAIMED_MS);
    logEvent("phone.call", { call: row.setup.call, op: "end", parts: this.#partCount() });
  }

  parts(): Promise<readonly PartRecord[]> {
    const rows = this.ctx.storage.sql.exec("SELECT id, sequence, offset_ms, length_ms, segments, header, open FROM parts ORDER BY sequence").toArray();
    return Promise.resolve(
      rows.map((row) => ({
        id: text(row.id),
        sequence: integer(row.sequence),
        offsetMs: integer(row.offset_ms),
        lengthMs: integer(row.length_ms),
        segments: integer(row.segments),
        header: encodeBase64url(bytes(row.header)),
        open: row.open === 1,
      })),
    );
  }

  segments(part: string, from: number, limit: number): Promise<readonly SealedSegment[]> {
    if (!(Number.isSafeInteger(from) && from >= 0 && Number.isSafeInteger(limit) && limit >= 1)) {
      throw new RangeError("segments are asked for from an index, in batches of at least one");
    }
    const rows = this.ctx.storage.sql
      .exec("SELECT idx, sealed, audio_bytes FROM segments WHERE part = ? AND idx >= ? ORDER BY idx LIMIT ?", part, from, Math.min(limit, MAX_SEGMENTS_BATCH))
      .toArray();
    return Promise.resolve(
      rows.map((row) => ({ part, index: integer(row.idx), sealed: encodeBase64url(bytes(row.sealed)), audioBytes: integer(row.audio_bytes) })),
    );
  }

  async purge(): Promise<void> {
    const call = this.#read()?.setup.call;
    this.#dropOpen();
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(1000, "purged");
    }
    this.#feedSocket = undefined;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.ctx.storage.sql.exec(SCHEMA);
    this.#row = undefined;
    if (call !== undefined) {
      logEvent("phone.call", { call, op: "purge" });
    }
  }

  /** The line's stream (`/media`) and the SFU's connection to a feed (`/listen/<feed>`), each a WebSocket the edge's routes checked. */
  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const row = this.#read();
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket" || row?.state !== "live" || !row.setup.record) {
      return new Response("Not found\n", { status: 404 });
    }
    if (pathname === "/media") {
      // One stream a call: a new connection replaces the old, whose part ends where it stopped.
      for (const socket of this.ctx.getWebSockets(LINE_TAG)) {
        socket.close(1000, "replaced");
      }
      this.#closePart("replaced");
      return this.#accept(LINE_TAG);
    }
    // A typed null: most paths aren't a feed's.
    const match: RegExpExecArray | null = /^\/listen\/([A-Za-z0-9_-]{22})$/u.exec(pathname);
    const feed = match?.[1];
    if (feed !== undefined && row.feed?.id === feed) {
      for (const socket of this.ctx.getWebSockets(FEED_TAG)) {
        socket.close(1000, "replaced");
      }
      const response = this.#accept(FEED_TAG);
      logEvent("phone.feed", { call: row.setup.call, op: "connected" });
      return response;
    }
    return new Response("Not found\n", { status: 404 });
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string" || !this.ctx.getTags(socket).includes(LINE_TAG)) {
      return;
    }
    const now = Date.now();
    const open = this.#open ?? this.#beginPartOrLose(now);
    if (open === undefined) {
      return;
    }
    const step = open.stream.receive(message, now);
    if (step.event === "media") {
      this.#lastMediaAt = now;
    } else if (step.event === "start") {
      open.streamId = step.stream;
      return;
    } else if (step.event === "stop") {
      this.#closePart("stopped");
      return;
    }
    if (step.packets.length > 0) {
      this.#send(step.packets);
    }
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    const tags = this.ctx.getTags(socket);
    socket.close(answeringCloseCode(code), "closed");
    if (tags.includes(LINE_TAG) && this.ctx.getWebSockets(LINE_TAG).every((other) => other === socket)) {
      this.#closePart("closed");
    }
    if (tags.includes(FEED_TAG) && this.#feedSocket === socket) {
      this.#feedSocket = undefined;
    }
  }

  override webSocketError(socket: WebSocket): void {
    this.webSocketClose(socket, 1011);
  }

  /** While live, every 5 seconds: the stream started again if it was lost, the feed kept to the lease, and a call nobody ended ended. */
  override async alarm(): Promise<void> {
    const row = this.#read();
    if (row === undefined) {
      return;
    }
    const now = Date.now();
    if (row.state === "ended") {
      if (now >= (row.endedAt ?? 0) + UNCLAIMED_MS) {
        logEvent("phone.call", { call: row.setup.call, op: "unclaimed", parts: this.#partCount() });
        await this.purge();
      } else {
        await this.ctx.storage.setAlarm((row.endedAt ?? now) + UNCLAIMED_MS);
      }
      return;
    }
    if (now > row.setup.answeredAt + MAX_CALL_AT + OVERRUN_MS) {
      logEvent("phone.call", { call: row.setup.call, op: "overrun" });
      await this.end();
      return;
    }
    try {
      await this.#watchStream(row, now);
      await this.#watchFeed(now);
    } finally {
      await this.ctx.storage.setAlarm(this.#nextWatch(row.setup));
    }
  }

  /** A recorded call is watched every 5 seconds; one that keeps no audio has nothing to watch but its end. */
  #nextWatch(setup: PhoneCallSetup): number {
    return setup.record ? Date.now() + WATCH_MS : setup.answeredAt + MAX_CALL_AT + OVERRUN_MS + 1;
  }

  async #watchStream(row: CallRow, now: number): Promise<void> {
    if (!row.setup.record || row.lost) {
      return;
    }
    const connected = this.ctx.getWebSockets(LINE_TAG).length > 0;
    const waited = row.streamAsked === undefined || now - row.streamAsked >= STREAM_WAIT_MS;
    const stalled = connected && now - Math.max(this.#lastMediaAt, row.streamAsked ?? 0, this.#wokeAt) >= STALL_MS;
    if ((!connected && waited) || stalled) {
      logEvent("phone.stream", { call: row.setup.call, op: "lost", connected, stalled });
      await this.#restart();
    }
  }

  async #watchFeed(now: number): Promise<void> {
    const row = this.#read();
    if (row === undefined) {
      return;
    }
    if (row.listenUntil <= now) {
      await this.#closeFeed("lease");
      return;
    }
    const feed = row.feed;
    const socket = this.#feedSocket ?? this.ctx.getWebSockets(FEED_TAG)[0];
    this.#feedSocket = socket;
    if (feed !== undefined && socket === undefined && now - feed.at >= FEED_WAIT_MS) {
      // The SFU's adapter never connected, or dropped (it doesn't reconnect): a new feed, which your Sylo hears of.
      await this.#closeFeed("dropped");
      if (now - this.#lastMediaAt <= FLOWING_MS) {
        await this.#openFeed(this.#read() ?? row);
      }
    }
  }

  #read(): CallRow | undefined {
    if (this.#row !== undefined) {
      return this.#row;
    }
    const row = this.ctx.storage.sql.exec("SELECT * FROM call WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const setup: unknown = JSON.parse(text(row.setup));
    if (!isSetup(setup)) {
      throw new TypeError("a stored setup of the wrong shape");
    }
    this.#row = {
      setup,
      state: row.state === "ended" ? "ended" : "live",
      streams: integer(row.streams),
      streamAsked: typeof row.stream_asked === "number" ? row.stream_asked : undefined,
      lost: row.lost === 1,
      listenUntil: integer(row.listen_until),
      feed: readFeed(row.feed),
      endedAt: typeof row.ended_at === "number" ? row.ended_at : undefined,
    };
    return this.#row;
  }

  #core(): SyloCrypto {
    // A standalone server binds no call object; were one made there, its instance would be made for the server as every other is.
    this.#crypto ??= SyloCrypto.instantiate(
      cryptoModule,
      instanceOptions(cryptoEnvironment(readDeployment(this.env.SYLO_ENV), this.env) ?? "local", { serverIdentity: serverIdentityFor(this.env) }),
    );
    return this.#crypto;
  }

  #partCount(): number {
    return integer(this.ctx.storage.sql.exec("SELECT count(*) AS n FROM parts").one().n);
  }

  /**
   * Opens the next part as the stream's audio arrives: a part left open by an earlier life of this object (whose key went with it) is closed
   * first where its stored segments end. Placed on the call's timeline now, never before the last part's end. None past the parts a call has.
   */
  #beginPart(now: number): OpenPart | undefined {
    const row = this.#read();
    if (row?.state !== "live" || !row.setup.record || row.lost || now - row.setup.answeredAt >= MAX_CALL_AT) {
      return undefined;
    }
    this.#closeStale();
    const sql = this.ctx.storage.sql;
    const last = sql.exec("SELECT sequence, offset_ms + length_ms AS end FROM parts ORDER BY sequence DESC LIMIT 1").toArray()[0];
    const sequence = last === undefined ? 0 : integer(last.sequence) + 1;
    const previousEnd = last === undefined ? 0 : integer(last.end);
    if (sequence >= MAX_CALL_PARTS) {
      this.#lose(row, "parts");
      return undefined;
    }
    const offsetMs = Math.max(previousEnd, now - row.setup.answeredAt);
    if (offsetMs >= MAX_CALL_AT) {
      return undefined;
    }
    const stream = new CallStream({ sealer: { seal: (audio) => this.#sealSegment(audio) }, partSegments: PART_SEGMENTS, maxMs: MAX_CALL_AT - offsetMs });
    stream.listen(row.feed !== undefined && row.listenUntil > now);
    return this.#openPart(row, { sequence, offsetMs, gapMs: offsetMs - previousEnd, stream, streamId: undefined });
  }

  /** Opens a part under a key of its own, at its place on the call's timeline, fed by `stream`. */
  #openPart(row: CallRow, place: Pick<OpenPart, "sequence" | "offsetMs" | "stream" | "streamId"> & { readonly gapMs: number }): OpenPart {
    const { gapMs, ...at } = place;
    const pk = decodeBase64url(row.setup.conversationKey) ?? new Uint8Array(0);
    const begun = ok(this.#core().beginRecordingPart({ kem: row.setup.kem, pk, call: row.setup.call }));
    const id = encodeBase64url(begun.part);
    this.ctx.storage.sql.exec("INSERT INTO parts (id, sequence, offset_ms, header, open) VALUES (?, ?, ?, ?, 1)", id, at.sequence, at.offsetMs, begun.header);
    const open: OpenPart = { id, ...at, sealer: begun.recordingPart, segments: 0, audioBytes: 0 };
    this.#open = open;
    logEvent("phone.part", { call: row.setup.call, op: "begin", sequence: at.sequence, offset_ms: at.offsetMs, gap_ms: gapMs });
    this.#tell({ type: "part_started", call: row.setup.call, part: id, sequence: at.sequence, offsetMs: at.offsetMs, gapMs });
    return open;
  }

  /** Seals and stores one segment in the open part, or in the next one when that is full; undefined once the call has no part left to take it. */
  #sealSegment(audio: Uint8Array): { readonly segment: Uint8Array; readonly index: number } | undefined {
    const held = this.#open;
    const open = held !== undefined && held.segments >= PART_SEGMENTS ? this.#partAfter(held) : held;
    if (open === undefined) {
      return undefined;
    }
    const sealed = ok(open.sealer.seal(audio));
    this.#store(open, { ...sealed, audioBytes: audio.length });
    return sealed;
  }

  /** Ends a full part and opens the next where it ends, on the same stream, so no audio is lost between them; none past the parts a call has. */
  #partAfter(full: OpenPart): OpenPart | undefined {
    const row = this.#read();
    this.#open = undefined;
    this.#finishPart(full, "full");
    if (row === undefined) {
      return undefined;
    }
    const sequence = full.sequence + 1;
    if (sequence >= MAX_CALL_PARTS) {
      this.#lose(row, "parts");
      return undefined;
    }
    const { stream, streamId } = full;
    return this.#openPart(row, { sequence, offsetMs: full.offsetMs + audioMs(full.audioBytes), gapMs: 0, stream, streamId });
  }

  /** A part begun, or when the core can't begin one (a public key it refuses), the rest of the call left unrecorded, not tried per message. */
  #beginPartOrLose(now: number): OpenPart | undefined {
    try {
      return this.#beginPart(now);
    } catch (error) {
      const row = this.#read();
      if (row !== undefined) {
        logEvent("phone.part", { call: row.setup.call, op: "begin", outcome: "failed", error: errorName(error) });
        this.#lose(row, "seal_failed");
      }
      return undefined;
    }
  }

  /** Writes a sealed segment and the part's running length together, so a restart finds the part as long as its stored segments. */
  #store(open: OpenPart, piece: { readonly index: number; readonly segment: Uint8Array; readonly audioBytes: number }): void {
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT INTO segments (part, idx, sealed, audio_bytes) VALUES (?, ?, ?, ?)", open.id, piece.index, piece.segment, piece.audioBytes);
    open.segments += 1;
    open.audioBytes += piece.audioBytes;
    sql.exec("UPDATE parts SET segments = ?, length_ms = ? WHERE id = ?", open.segments, audioMs(open.audioBytes), open.id);
  }

  /** Ends the open part: what is held aligned, cut and sealed, its key dropped, and your Sylo told its length. */
  #closePart(why: string): void {
    if (this.#open === undefined) {
      this.#closeStale();
      return;
    }
    try {
      // What the stream still holds may fill this part and open the next, so the part that ends here is the one open once it is sealed.
      this.#open.stream.close();
    } catch (error) {
      this.#dropOpen();
      throw error;
    }
    const last = this.#open;
    this.#open = undefined;
    if (last !== undefined) {
      this.#finishPart(last, why);
    }
  }

  /** A part takes no more: its key dropped, and your Sylo told its length. */
  #finishPart(part: OpenPart, why: string): void {
    part.sealer.drop();
    this.ctx.storage.sql.exec("UPDATE parts SET open = 0 WHERE id = ?", part.id);
    this.#ended(part.id, part.sequence, audioMs(part.audioBytes), part.segments, why);
  }

  /** A part an earlier life of this object left open: its key is gone, so it ends at its last stored segment. */
  #closeStale(): void {
    const stale = this.ctx.storage.sql.exec("UPDATE parts SET open = 0 WHERE open = 1 RETURNING id, sequence, length_ms, segments").toArray();
    for (const row of stale) {
      this.#ended(text(row.id), integer(row.sequence), integer(row.length_ms), integer(row.segments), "restarted");
    }
  }

  #ended(part: string, sequence: number, length: number, segments: number, why: string): void {
    const call = this.#read()?.setup.call;
    if (call === undefined) {
      return;
    }
    logEvent("phone.part", { call, op: "end", sequence, length_ms: length, segments, why });
    this.#tell({ type: "part_ended", call, part, sequence, lengthMs: length, segments });
  }

  /** Drops the open part's key without keeping what it holds: only when everything goes. */
  #dropOpen(): void {
    this.#open?.sealer.drop();
    this.#open = undefined;
  }

  /** Asks the line to stream to this call again (both tracks, one way); past the parts a call has, the rest goes unrecorded. */
  async #startStream(): Promise<void> {
    const row = this.#read();
    if (row?.state !== "live" || !row.setup.record || row.lost) {
      return;
    }
    if (row.streams >= MAX_CALL_PARTS) {
      this.#lose(row, "streams");
      return;
    }
    const phone = phoneLine(this.env);
    if (phone === undefined) {
      this.#lose(row, "calls_off");
      return;
    }
    const { call, slot, callControlId } = row.setup;
    const streams = row.streams + 1;
    this.ctx.storage.sql.exec("UPDATE call SET streams = ?, stream_asked = ?", streams, Date.now());
    this.#row = undefined;
    const origin = phone.config.edgeOrigin.replace(/^https:/u, "wss:");
    const url = `${origin}${PHONE_PATHS.media}/${call}/${await streamSecret(phone.config.tokenKey, call)}`;
    try {
      const clientState = await mintClientState(phone.config.tokenKey, { call, slot });
      await phone.line.startStreaming(callControlId, url, { clientState, commandId: `${call}-stream-${streams}` });
      logEvent("phone.stream", { call, op: "start", n: streams });
    } catch (error) {
      const gone = error instanceof TelnyxError && error.status === 422 && error.code === "90018";
      logEvent("phone.stream", { call, op: "start", n: streams, outcome: gone ? "call_gone" : "failed", error: errorName(error) });
      if (gone) {
        this.#lose(row, "call_gone");
      }
    }
  }

  /**
   * The stream can't be had again: the rest of the call has no recording, and your Sylo is told so; unless the line says the call itself is
   * gone, which its stream's last webhook can say before the hang-up's does, and which is no loss of the recording.
   */
  #lose(row: CallRow, why: string): void {
    if (row.lost) {
      return;
    }
    this.ctx.storage.sql.exec("UPDATE call SET lost = 1");
    this.#row = undefined;
    logEvent("phone.stream", { call: row.setup.call, op: "lost_for_good", why });
    if (why !== "call_gone") {
      this.#tell({ type: "stream_lost", call: row.setup.call });
    }
  }

  /** Opens a feed at the SFU, whose adapter connects back to this object at an address of this feed's own. */
  async #openFeed(row: CallRow): Promise<StoredFeed | undefined> {
    const phone = phoneLine(this.env);
    const sfu = RealtimeSfu.of(this.env);
    if (phone === undefined || sfu === undefined) {
      return undefined;
    }
    const call = row.setup.call;
    const id = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const origin = phone.config.edgeOrigin.replace(/^https:/u, "wss:");
    const endpoint = `${origin}${PHONE_PATHS.listen}/${call}/${id}/${await listenSecret(phone.config.tokenKey, call, id)}`;
    try {
      const opened = await sfu.openFeed(endpoint, `call-${id}`);
      const feed: StoredFeed = { id, adapter: opened.adapter, session: opened.session, track: opened.track, at: Date.now() };
      this.ctx.storage.sql.exec("UPDATE call SET feed = ?", JSON.stringify(feed));
      this.#row = undefined;
      this.#open?.stream.listen(true);
      logEvent("phone.feed", { call, op: "open" });
      this.#tell({ type: "listen_feed", call, session: feed.session, track: feed.track });
      return feed;
    } catch (error) {
      logEvent("phone.feed", { call, op: "open", outcome: "failed", error: errorName(error) });
      return undefined;
    }
  }

  /** Closes the feed, if one is open: the SFU's adapter, the connection, and your Sylo told it is down. */
  async #closeFeed(why: string): Promise<void> {
    const row = this.#read();
    const feed = row?.feed;
    this.#open?.stream.listen(false);
    if (row === undefined || feed === undefined) {
      return;
    }
    this.ctx.storage.sql.exec("UPDATE call SET feed = NULL");
    this.#row = undefined;
    for (const socket of this.ctx.getWebSockets(FEED_TAG)) {
      socket.close(1000, "feed closed");
    }
    this.#feedSocket = undefined;
    try {
      await RealtimeSfu.of(this.env)?.closeFeed(feed.adapter);
    } catch (error) {
      logEvent("phone.feed", { call: row.setup.call, op: "close", outcome: "failed", error: errorName(error) });
    }
    logEvent("phone.feed", { call: row.setup.call, op: "close", why });
    this.#tell({ type: "listen_feed", call: row.setup.call });
  }

  /** Sends listen-in's packets to the SFU's connection, when it is there; a packet it can't take is dropped, as live audio is. */
  #send(packets: readonly Uint8Array[]): void {
    const socket = this.#feedSocket ?? this.ctx.getWebSockets(FEED_TAG)[0];
    this.#feedSocket = socket;
    if (socket === undefined) {
      return;
    }
    try {
      for (const packet of packets) {
        socket.send(packet);
      }
    } catch {
      this.#feedSocket = undefined;
    }
  }

  #accept(tag: string): Response {
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [tag]);
    if (tag === FEED_TAG) {
      this.#feedSocket = server;
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Tells the person's Sylo, in order; a Sylo that can't be reached loses only the news, as the parts stay here until it takes them. */
  #tell(event: PhoneCallEvent): void {
    const row = this.#read();
    const name = row === undefined ? undefined : syloOfSlot(row.setup.slot);
    if (name === undefined) {
      return;
    }
    const namespace = syloNamespace(this.env, name);
    const stub = namespace.get(namespace.idFromName(name));
    this.#telling = this.#telling
      .then(() => stub.phoneCallEvent(event))
      .catch((error: unknown) => logEvent("phone.call", { call: event.call, op: "tell", type: event.type, outcome: "failed", error: errorName(error) }));
    this.ctx.waitUntil(this.#telling);
  }
}
