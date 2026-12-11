/**
 * Binds the client session's data plane (capability `data_plane`) to per-thread listeners and the sessions store. Nothing goes through the chat store, nothing
 * is JSON-stringified per change, and no frame is read twice: a `data_blocks` frame is handed to the listener of its channel as it is.
 *
 * This file owns the channels: it chooses a `chan` for every `data_open`, routes every JSON frame and every binary part by that `chan`, grants byte credit as
 * parts are consumed, and opens the streams again (from the cursor each holds) when the connection comes back. A message is NOT sent on the data plane: `remote_send`
 * is unchanged (the tool plane, under the key the words went with), and arrives here as an injected `SendVia`.
 */

import { benchData } from "../bench";
import { keepPlane } from "./cache";
import { foldFrame } from "./fold";
import { createIpcLink, IPC_CHAN_BASE, type IpcLink, type LocalOffer } from "./ipc-link";
import { createPrefetch } from "./prefetch";
import { useSessions } from "./sessions";
import type { PageAsk } from "./wire";
import { type BinaryPart, type BlobRef, type Block, type BlocksFrame, type Cursor, type DataFrame, type DataOpen, decodePart, type WatchKey } from "./wire";

export interface StreamLink {
  /** Sends a JSON frame; false when the connection is not open. */
  send(frame: Record<string, unknown>): boolean;
  /** The server's data-plane JSON frames, as they come. */
  onFrame(listener: (frame: DataFrame) => void): () => void;
  /** The server's binary messages (data-plane parts), as they come. */
  onBinary(listener: (data: Uint8Array) => void): () => void;
  /** The connection to your Sylo came back after it had been open before. */
  onReconnect?(listener: () => void): () => void;
  /** The connection speaks `data_plane` (the app said it in its hello and your Sylo in its welcome). */
  takesStream(): boolean;
  /** When the server last said anything on this connection, in ms since the epoch (its ping is answered every 30 s, so a live link is never silent for 45 s). */
  heardAt?(): number;
  /** The linked computers' ids: each gets a `remote_list` channel. */
  hostIds?(): readonly string[];
  /** The computer advertised the data plane. Absent: taken as it did. */
  hostTakesStream?(hostId: string): boolean;
}

export type PageAnswer =
  | { readonly ok: true; readonly frame: BlocksFrame }
  | { readonly ok: false; readonly code: string; readonly detail?: string | undefined };
export type BlobAnswer =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mediaType?: string | undefined }
  | { readonly ok: false; readonly code: string; readonly detail?: string | undefined };

/** What a send's answer means for the outbox: `written` (the Mac has the words), `not_written` (it said it has nothing for the key), `refused` (certain: it was turned down), anything else unknown. */
export type SendAnswer = {
  readonly state: "written" | "not_written" | "refused" | "unknown" | "unreachable";
  readonly code?: string | undefined;
  readonly detail?: string | undefined;
};

/** The tool plane's keyed send (`remote_send`, `again: "send" | "check"`): injected, so this file never builds that frame. */
export type SendVia = (
  key: WatchKey,
  args: { key: string; text: string; attached?: readonly string[] | undefined; again?: "send" | "check" | undefined },
) => Promise<SendAnswer>;

/** How long a page or a blob waits before it is called unreachable. The liveness rule is the stream's; this only bounds one ask. */
export const ASK_WAIT_MS = 30_000;
/** The bytes a channel may have in flight before the opener tops it up (audit HOST-2). */
export const CREDIT_BYTES = 4 * 1024 * 1024;
/** How long a stream opened ahead of its thread waits to be joined before it is closed. */
export const WARM_MS = 5000;
/** How long a read made ahead of a tap waits for its first answer before it is closed and forgotten. */
export const PREFETCH_WAIT_MS = 8000;
/** How long a file asked for whole waits for the computer's first answer before the parts path serves it instead; once it answers, the wait is for silence (`ASK_WAIT_MS` twice). */
export const BLOB_FIRST_MS = 8000;
/** The silence a file being received may keep before it is called unreachable. */
export const BLOB_WAIT_MS = ASK_WAIT_MS * 2;

export interface Transport {
  /** Opens (or joins) the stream of one session; `have` is the cursor the listener already holds. Returns the way to stop watching. */
  watch(key: WatchKey, have: Cursor | undefined, on: (frame: BlocksFrame) => void): () => void;
  page(key: WatchKey, ask: PageAsk): Promise<PageAnswer>;
  /** One picture or file by ref, as binary parts; `progress` hears the bytes so far. */
  blob(key: WatchKey, ref: BlobRef, progress?: (bytes: number, of: number | undefined) => void, signal?: AbortSignal): Promise<BlobAnswer>;
  send: SendVia;
  connected(): boolean;
  /** Milliseconds since the server last said anything on this connection (a pong included), or undefined where the link does not tell. */
  silentFor(): number | undefined;
  /** Hears the connection come back after a drop. */
  onReconnect(listener: () => void): () => void;
  /**
   * Opens a session's stream at a sidebar tap, so the round trip runs under the render; frames are held until `watch` joins (no second open), or `WARM_MS` closes it.
   * Nothing happens while the connection does not speak the data plane.
   */
  warm(key: WatchKey, have: Cursor | undefined): void;
  /** Opens the session list of each of these computers (once each per connection), now or as soon as the connection speaks the data plane. */
  listHosts(ids: readonly string[]): void;
  /** One session's newest blocks, as its thread's open would ask for them, closed at the first answer (nothing is watched); undefined when it did not answer. */
  read(key: WatchKey, have?: Cursor): Promise<BlocksFrame | undefined>;
  /**
   * The first words of a session the device made the id of, over the window's own path when this window is that computer; undefined when it did not answer (or is not that
   * computer) and the edge's `remote_start` should, under the same key.
   */
  start(args: {
    hostId: string;
    key: string;
    session: string;
    folder: string;
    text: string;
    model?: string | undefined;
    attached?: readonly string[] | undefined;
  }): Promise<SendAnswer | undefined>;
}

const keyOf = (k: WatchKey): string => `${k.hostId}\u0000${k.session}\u0000${k.task ?? ""}`;
const taskOf = (k: WatchKey) => (k.task ? { task: k.task } : null);

export function createTransport(link: StreamLink, sendVia: SendVia, local?: IpcLink): Transport & { dispose(): void } {
  let nextChan = 1;
  let nextLocal = IPC_CHAN_BASE;
  const chan = (): number => nextChan++;
  // the desktop window's own path (./ipc-link.ts) serves this window's own computer while it is attached; every other computer goes through the edge. The choice is made at each open and never flips under a stream, except when the path fails.
  const pathFor = (hostId: string): IpcLink | undefined => {
    if (local === undefined) return undefined;
    if (!local.ready()) {
      local.tryAttach();
      return undefined;
    }
    return local.hostId() === hostId ? local : undefined;
  };
  const chanOn = (via: IpcLink | undefined): number => (via ? nextLocal++ : chan());

  type Watch = {
    key: WatchKey;
    chan: number;
    /** The window's own path, when the stream was opened on it; the edge otherwise. */
    via?: IpcLink | undefined;
    cursor: Cursor | undefined;
    /** The stream has said something (its first answer has come). */
    answered?: boolean;
    /** The listener holds rows the cursor describes: only then is the cursor sent (a cursor with no rows behind it is answered "nothing new", and the thread stays blank). */
    rows: boolean;
    /** The open did not go (the socket was not open): it is sent again when the connection is heard from, so a watch is never "watching" with nothing asked. */
    unsent?: boolean;
    listeners: Set<(f: BlocksFrame) => void>;
    /** Opened ahead of its thread: the frames heard so far, folded, and the timer that closes it if nobody joins. */
    warm?: { held: BlocksFrame[]; timer: ReturnType<typeof setTimeout> } | undefined;
  };
  const watches = new Map<string, Watch>();
  const byChan = new Map<number, Watch>();
  type Ask = {
    onFrame(f: DataFrame): void;
    onPart?(p: BinaryPart): void;
  };
  const asks = new Map<number, Ask>();

  const openWatch = (w: Watch): void => {
    byChan.delete(w.chan);
    w.via = pathFor(w.key.hostId);
    w.chan = chanOn(w.via);
    byChan.set(w.chan, w);
    benchData("dataOpen");
    w.unsent = !(w.via ?? link).send({
      type: "data_open",
      chan: w.chan,
      kind: "remote_session",
      hostId: w.key.hostId,
      session: w.key.session,
      ...taskOf(w.key),
      ...(w.cursor && w.rows ? { have: w.cursor } : null),
      credit: CREDIT_BYTES,
    } satisfies DataOpen);
  };

  // the session list, pushed: one channel for the whole connection
  const lists = new Map<number, string>();
  const openList = (hostId: string): boolean => {
    const via = pathFor(hostId);
    const c = chanOn(via);
    lists.set(c, hostId);
    if ((via ?? link).send({ type: "data_open", chan: c, kind: "remote_list", hostId, credit: CREDIT_BYTES } satisfies DataOpen)) return true;
    lists.delete(c);
    return false;
  };
  // every computer a list was asked for is kept, so one asked before the link spoke the plane (a warm cache knows its computers before the welcome) is listed once it does
  const wantedHosts = new Set<string>();
  const listedHosts = new Set<string>();
  const openLists = (): void => {
    if (!link.takesStream() && local?.ready() !== true) return;
    // a list whose open did not go is asked for again on the next frame
    for (const id of wantedHosts) if (!listedHosts.has(id) && openList(id)) listedHosts.add(id);
  };
  const listHosts = (ids: readonly string[]): void => {
    for (const id of ids) wantedHosts.add(id);
    openLists();
  };

  const onFrame = (frame: DataFrame): void => {
    // anything heard says the socket is open: the opens that did not go are made now
    for (const u of [...watches.values()]) if (u.unsent) openWatch(u);
    openLists();
    const listOf = lists.get(frame.chan);
    if (frame.type === "data_sessions" && listOf !== undefined) {
      keepPlane(listOf, true);
      useSessions.getState().applyDelta(frame, listOf);
      prefetch.listed(listOf);
      return;
    }
    if (frame.type === "data_refused" && listOf !== undefined && frame.code === "unsupported") {
      markNoPlane(listOf);
      return;
    }
    const w = byChan.get(frame.chan);
    if (w) {
      if (frame.type === "data_blocks") {
        benchData("firstBlocks");
        w.answered = true;
        w.cursor = { epoch: frame.epoch, seq: frame.seq };
        // a reset replaces what is held: it leaves rows only if it carries some
        w.rows = frame.reset ? frame.blocks.length > 0 : w.rows || frame.blocks.length > 0;
        const event: BlocksFrame = {
          epoch: frame.epoch,
          seq: frame.seq,
          blocks: frame.blocks,
          ...(frame.reset ? { reset: true as const } : null),
          ...(frame.state ? { state: frame.state } : null),
          // only a page's last frame says whether blocks remain above (`more` means the batch goes on, not that history does)
          ...(frame.hasMoreBefore === undefined ? null : { hasMoreBefore: frame.hasMoreBefore }),
        };
        keepPlane(w.key.hostId, true);
        if (w.warm) w.warm.held = foldFrame(w.warm.held, event);
        for (const l of [...w.listeners]) l(event);
      } else if (frame.type === "data_refused") {
        // a computer without the data plane: this session goes back to the old path, once (no watch is reopened for it)
        if (frame.code === "unsupported") markNoPlane(w.key.hostId);
        const event: BlocksFrame = { epoch: w.cursor?.epoch ?? 0, seq: w.cursor?.seq ?? 0, blocks: [], refused: { code: frame.code } };
        if (w.warm) w.warm.held = foldFrame(w.warm.held, event);
        for (const l of [...w.listeners]) l(event);
      }
      return;
    }
    asks.get(frame.chan)?.onFrame(frame);
  };
  const stopFrames = link.onFrame(onFrame);
  const stopLocalFrames = local?.onFrame(onFrame);
  const onBinary = (data: Uint8Array): void => {
    const part = decodePart(data);
    if (part) asks.get(part.chan)?.onPart?.(part);
  };
  const stopBinary = link.onBinary(onBinary);
  const stopLocalBinary = local?.onBinary(onBinary);

  // the connection came back: every open stream resumes from the cursor it holds and gets exactly the gap, under a channel of the new socket
  const stopReconnect = link.onReconnect?.(() => {
    // what the window's own path holds is not the socket's: it stays where it is
    for (const c of [...asks.keys()]) if (c < IPC_CHAN_BASE) asks.delete(c);
    for (const w of watches.values()) if (w.via === undefined) openWatch(w);
    for (const [c, hostId] of [...lists]) {
      if (c >= IPC_CHAN_BASE) continue;
      lists.delete(c);
      listedHosts.delete(hostId);
    }
    openLists();
  });
  // the window's own path failed: each stream it held is opened again on the edge from its cursor (the way a link drop is mended), a read waiting on it ends, and the
  // next open tries the path again
  const stopFail = local?.onFail(() => {
    for (const c of [...asks.keys()]) if (c >= IPC_CHAN_BASE) asks.get(c)?.onFrame({ type: "data_refused", chan: c, code: "unavailable" });
    for (const [c, hostId] of [...lists]) {
      if (c < IPC_CHAN_BASE) continue;
      lists.delete(c);
      listedHosts.delete(hostId);
    }
    for (const w of watches.values()) if (w.via !== undefined) openWatch(w);
    openLists();
  });
  listHosts(link.hostIds?.() ?? []);

  // `ms` is how long the ask may wait; `touch` (given to `start`) begins it again, for a transfer that is alive while its parts come
  const timed = <T>(
    unreachable: T,
    hostId: string,
    start: (done: (a: T) => void, c: number, out: StreamLink, touch: (next?: number) => void) => boolean,
    ms = ASK_WAIT_MS,
    signal?: AbortSignal,
  ): Promise<T> =>
    new Promise<T>((resolve) => {
      const via = pathFor(hostId);
      const out: StreamLink = via ?? link;
      const c = chanOn(via);
      const finish = (a: T) => {
        clearTimeout(timer);
        asks.delete(c);
        signal?.removeEventListener("abort", onAbort);
        resolve(a);
      };
      // an abandoned ask closes its channel, so the Mac stops sending, and drops what the ask held
      const onAbort = () => {
        out.send({ type: "data_close", chan: c });
        finish(unreachable);
      };
      let span = ms;
      const wait = () =>
        setTimeout(() => {
          out.send({ type: "data_close", chan: c });
          finish(unreachable);
        }, span);
      let timer = wait();
      const touch = (next?: number) => {
        clearTimeout(timer);
        span = next ?? span;
        timer = wait();
      };
      if (signal?.aborted) return finish(unreachable);
      if (!start(finish, c, out, touch)) return finish(unreachable);
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  const closeWatch = (id: string, w: Watch): void => {
    if (w.warm) clearTimeout(w.warm.timer);
    watches.delete(id);
    byChan.delete(w.chan);
    (w.via ?? link).send({ type: "data_close", chan: w.chan });
  };
  // at most one stream is warm: a tap on another session closes the one nobody joined
  let warmed: string | undefined;
  const dropWarm = (): void => {
    if (warmed === undefined) return;
    const w = watches.get(warmed);
    if (w?.warm && w.listeners.size === 0) closeWatch(warmed, w);
    warmed = undefined;
  };

  const read = (key: WatchKey, have?: Cursor): Promise<BlocksFrame | undefined> =>
    timed<BlocksFrame | undefined>(
      undefined,
      key.hostId,
      (done, c, out) => {
        let batch: BlocksFrame[] = [];
        asks.set(c, {
          onFrame: (f) => {
            if (f.type === "data_blocks") {
              batch = foldFrame(batch, {
                epoch: f.epoch,
                seq: f.seq,
                blocks: f.blocks,
                ...(f.reset ? { reset: true as const } : null),
                ...(f.state ? { state: f.state } : null),
                ...(f.hasMoreBefore === undefined ? null : { hasMoreBefore: f.hasMoreBefore }),
              });
              if (f.more === true) return;
              // the answer is all that was wanted: the stream is closed, not watched
              out.send({ type: "data_close", chan: c });
              done(batch[0]);
            } else if (f.type === "data_refused") done(undefined);
          },
        });
        return out.send({
          type: "data_open",
          chan: c,
          kind: "remote_session",
          hostId: key.hostId,
          session: key.session,
          ...taskOf(key),
          ...(have ? { have } : null),
          credit: CREDIT_BYTES,
        } satisfies DataOpen);
      },
      PREFETCH_WAIT_MS,
    );
  const prefetch = createPrefetch({
    connected: () => link.takesStream(),
    read,
    watching: (key) => watches.has(keyOf(key)),
    settled: () => [...watches.values()].every((w) => w.answered === true || w.listeners.size === 0),
  });

  return {
    read,
    warm: (key, have) => {
      if (!link.takesStream()) return;
      const id = keyOf(key);
      if (watches.has(id)) return;
      dropWarm();
      const w: Watch = {
        key,
        chan: 0,
        cursor: have,
        rows: have !== undefined,
        listeners: new Set(),
        warm: {
          held: [],
          timer: setTimeout(() => {
            if (warmed === id) warmed = undefined;
            if (w.listeners.size === 0) closeWatch(id, w);
          }, WARM_MS),
        },
      };
      watches.set(id, w);
      warmed = id;
      openWatch(w);
    },
    watch: (key, have, on) => {
      const id = keyOf(key);
      let w = watches.get(id);
      if (w?.warm) {
        // joins the stream opened at the tap: no second open, and what it heard meanwhile is handed over first
        clearTimeout(w.warm.timer);
        const held = w.warm.held;
        w.warm = undefined;
        if (warmed === id) warmed = undefined;
        w.listeners.add(on);
        for (const f of held) on(f);
      } else if (!w) {
        w = { key, chan: 0, cursor: have, rows: have !== undefined, listeners: new Set([on]) };
        watches.set(id, w);
        openWatch(w);
      } else {
        // a second listener joins the stream already open: a fresh open from the cursor it holds is answered from the ring
        w.listeners.add(on);
        if (have) {
          w.cursor = have;
          w.rows = true;
        }
        openWatch(w);
      }
      const watch = w;
      return () => {
        watch.listeners.delete(on);
        if (watch.listeners.size > 0) return;
        closeWatch(id, watch);
      };
    },
    page: (key, ask) =>
      timed<PageAnswer>({ ok: false, code: "unreachable" }, key.hostId, (done, c, out) => {
        // a page is one or more frames, `more` on all but the last, which also says whether blocks remain either side
        const batch: Block[] = [];
        asks.set(c, {
          onFrame: (f) => {
            if (f.type === "data_blocks") {
              batch.push(...f.blocks);
              if (f.more === true) return;
              done({
                ok: true,
                frame: { epoch: f.epoch, seq: f.seq, blocks: batch, hasMoreBefore: f.hasMoreBefore ?? false, hasMoreAfter: f.hasMoreAfter ?? false },
              });
            } else if (f.type === "data_refused") done({ ok: false, code: f.code });
          },
        });
        return out.send({
          type: "data_open",
          chan: c,
          kind: "remote_page",
          hostId: key.hostId,
          session: key.session,
          ...taskOf(key),
          ...ask,
        } satisfies DataOpen);
      }),
    blob: (key, ref, progress, signal) =>
      timed<BlobAnswer>(
        { ok: false, code: "unreachable" },
        key.hostId,
        (done, c, out, touch) => {
          const parts: Uint8Array[] = [];
          let size: number | undefined;
          let mediaType: string | undefined;
          let got = 0;
          asks.set(c, {
            onFrame: (f) => {
              if (f.type === "data_ok") {
                touch(BLOB_WAIT_MS);
                size = f.bytes;
                mediaType = f.mediaType;
                // the bar can start at once: the size is known before the first byte
                if (size !== undefined) progress?.(0, size);
              } else if (f.type === "data_refused") done({ ok: false, code: f.code });
            },
            onPart: (p) => {
              touch();
              parts[p.part - 1] = p.bytes;
              got += p.bytes.length;
              progress?.(got, size);
              // the opener tops the channel up as it consumes, so the Mac never waits on a byte already taken
              out.send({ type: "data_credit", chan: c, bytes: p.bytes.length });
              if (!p.last) return;
              const bytes = new Uint8Array(got);
              let at = 0;
              for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                if (!part) return done({ ok: false, code: "failed" });
                bytes.set(part, at);
                at += part.length;
              }
              done({ ok: true, bytes, mediaType });
            },
          });
          return out.send({
            type: "data_open",
            chan: c,
            kind: "remote_blob",
            hostId: key.hostId,
            session: key.session,
            ref: ref.id,
            credit: CREDIT_BYTES,
          } satisfies DataOpen);
        },
        // the first answer is waited for briefly (the parts path serves a file whose computer does not answer); a file of 64 MB then comes in minutes on a slow
        // line, so after it the wait is for silence (a part), not for the whole
        BLOB_FIRST_MS,
        signal,
      ),
    // a send goes on the path of its session's stream, and one the window's path could not answer is asked again through the edge under the same key: the computer's
    // one record of the key writes the words once whichever path asked
    send: async (key, args) => {
      // pictures and files are held at the edge: a send that carries some goes there
      if (local !== undefined && (args.attached?.length ?? 0) === 0 && watches.get(keyOf(key))?.via === local) {
        const answer = await local.words(key, args);
        if (answer !== undefined && answer.state !== "unreachable") return answer;
      }
      return sendVia(key, args);
    },
    start: async (args) => {
      if (local === undefined || (args.attached?.length ?? 0) > 0 || !local.ready() || local.hostId() !== args.hostId) return undefined;
      const answer = await local.begin(args);
      return answer !== undefined && answer.state !== "unreachable" ? answer : undefined;
    },
    connected: () => link.takesStream(),
    silentFor: () => {
      const at = link.heardAt?.();
      return at === undefined ? undefined : Math.max(0, Date.now() - at);
    },
    onReconnect: (l) => link.onReconnect?.(l) ?? (() => undefined),
    listHosts,
    dispose: () => {
      prefetch.stop();
      stopFrames();
      stopBinary();
      stopLocalFrames?.();
      stopLocalBinary?.();
      stopFail?.();
      local?.dispose();
      stopReconnect?.();
      for (const w of watches.values()) if (w.warm) clearTimeout(w.warm.timer);
      watches.clear();
      lists.clear();
      byChan.clear();
      asks.clear();
    },
  };
}

// The transport the app uses: bound while the connection speaks `data_plane`.
let current: (Transport & { dispose(): void }) | undefined;
let currentLink: StreamLink | undefined;
const listeners = new Set<() => void>();

// Computers that answered `unsupported` to a data channel: the `hosts` frame does not advertise the plane, so the phone tries it and learns here.
const noPlane = new Set<string>();
function markNoPlane(hostId: string): void {
  // an answer of `unsupported` is the only thing that takes the kept flag away
  keepPlane(hostId, false);
  if (noPlane.has(hostId)) return;
  noPlane.add(hostId);
  for (const l of listeners) l();
}

export function bindTransport(link: StreamLink | undefined, sendVia?: SendVia, local?: LocalOffer): void {
  if (currentLink === link && (link === undefined || current !== undefined)) return;
  noPlane.clear();
  current?.dispose();
  currentLink = link;
  current = link && sendVia ? createTransport(link, sendVia, local && createIpcLink(local)) : undefined;
  for (const l of listeners) l();
}

/** Tells the screen the connection's state moved: the welcome came (`speaks`) or came without the data plane. The chat's own change does not reach `onTransportChange`. */
export function transportChanged(welcome?: { speaks: boolean }): void {
  // the lists asked for before the welcome named the plane are opened now
  if (welcome?.speaks) current?.listHosts([]);
  for (const l of listeners) l();
}

export function getTransport(): Transport | undefined {
  return current;
}

/** The one question the screen asks to choose its path: does this connection speak the data plane, and did this session's computer advertise it. */
export function streamPathFor(hostId: string | undefined): boolean {
  if (currentLink === undefined || !currentLink.takesStream()) return false;
  return hostId === undefined || (!noPlane.has(hostId) && currentLink.hostTakesStream?.(hostId) !== false);
}

export function onTransportChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
