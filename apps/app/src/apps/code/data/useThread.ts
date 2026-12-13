// From sylo3-rs app/src/features/thread/useThread.ts @ fe58b765 (the desktop path: lines 189-1286, trimmed to blocks, the outbox and pages).
// Differs: the long-poll loop (381-445) is a frame listener plus a 45 s liveness reopen with RS's backoff; the Pod's request id is the send `key`.
/**
 * One thread, live: what it says, whether the session works, and send. Everything about a thread lives in this hook (no store).
 *
 * - It opens from the device cache in its FIRST render (the newest rows of the last visit), then watches the stream: the Mac answers with the newest blocks
 *   and pushes each new one. A `reset` replaces what is held; every other frame is merged by id, in one place (`upsertBlocks`).
 * - The rows are one memo over the held blocks plus the sends still waiting; a row that says the same keeps its object, so a list draws the rows that changed.
 * - Older history is `remote_page` (one at a time, retried by itself, then Retry).
 * - A send is written to the outbox, sealed, before its frame goes; it is asked about and sent again with the same key until a block carries that key.
 */

import { DEFAULT_DATA_TAIL } from "@sylo/protocol/data-plane";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Uploading } from "@/features/chat/attachments/staging";
import { currentForeground } from "../store";
import { cachedThread, cacheIdOf, heldBlocks, isCodeCacheOpen, keepBlocks, onCodeCacheOpen, saveThreadSoon } from "./cache";
import { deepEqual } from "./deepEqual";
import type { Target } from "./deliver";
import { foldFrame } from "./fold";
import { createFrameWindow } from "./frameWindow";
import { keepNewest, LIVE_PAGE, MAX_BLOCKS, olderPaging, olderRetryAfter, upsertBlocks } from "./history";
import { blockKeyOf, landedSends, passedSends, WAITING } from "./outbox";
import {
  askPass,
  attachView,
  discard as discardEntry,
  dropLanded,
  enqueue,
  heldEntries,
  type Pending,
  release,
  resendHeld,
  retry as retryEntry,
  useOutbox,
} from "./outboxes";
import { ATTACHED, FAST_REFUSAL_TRIES, type ReadEvent, readHealth, reopenAfter, retriesRefusal } from "./readHealth";
import { blocksToRows, type Row, reuseRows, withStreaming } from "./rows";
import { copiesFor, withCopies } from "./sentCopies";
import { getTransport, type Transport } from "./transport";
import type { BlocksFrame, Cursor, StreamState, WatchKey } from "./wire";

/** How often a companion's held words are sent again to see whether Allow was given on a device (ms). */
export const HELD_RETRY_MS = 12_000;

/** A stream with no frame and no heartbeat for this long is opened again. */
export const LIVENESS_MS = 45_000;
/** How long a first open waits for any answer before it is made again; each later try waits twice as long as the one before. */
export const FIRST_ANSWER_MS = 8000;
/**
 * How many times an open nothing answers is made again (at 8, 24 and 56 s). The relay asks the computer again for a repeat past a few seconds, so an answer lost on
 * the way costs one of these and not the computer's 90 s channel lease.
 */
export const UNANSWERED_TRIES = 3;
/** The wait before the `tries`-th repeat of an unanswered open (0 for the first). */
export const unansweredAfter = (tries: number): number => FIRST_ANSWER_MS * 2 ** tries;
/** The most often a thread is drawn again for frames the stream pushes (ms): RS's own pace for a reply that streams. */
export const LIVE_WINDOW_MS = 80;
/** How many of the oldest held blocks a page ask may name in turn when the Mac cannot place one. */
const OLDER_ANCHORS = 8;

/** The most asks one user action (a scroll to the top, or Retry) may make across its walk and its retries. */
const OLDER_ASK_BUDGET = 12;

export { cacheIdOf, FAST_REFUSAL_TRIES, reopenAfter, retriesRefusal };

export type ThreadState = {
  rows: Row[];
  /** `loading`: nothing to draw yet (the list says "Loading" inside itself); `error`: the Mac refused and nothing is held. */
  phase: "loading" | "ready" | "error";
  refusal?: { code: string; detail?: string | undefined } | undefined;
  stream: StreamState | undefined;
  /** The rows are the device's kept ones: the stream has not answered yet, so they are not the session as it is now. */
  kept: boolean;
  /** The cursor the stream is at. */
  cursor: Cursor | undefined;
  hasOlder: boolean;
  loadingOlder: boolean;
  olderFailed: boolean;
  /** Stop was pressed and the session has not stopped yet. */
  stopping: boolean;
  /** `uploading`: the message's pictures that are still going up from this device; the entry goes first into the outbox and holds everything after it until they are up. */
  send(text: string, attached?: string[], uploading?: Uploading): Promise<void>;
  /** A message Claude holds for the session's own approval is waiting: the thread offers Allow for it (capability `remote_peer_allow`). */
  held: boolean;
  /** Lets the computer's Claude accept messages from other sessions (the person's passkey confirmation comes first), then sends the held message again under its key. */
  allow(): Promise<boolean>;
  /** Sends a message that did not go again, under the same key. */
  retry(id: string): void;
  discard(id: string): void;
  markStopping(): void;
  loadOlder(): void;
  /** The reader is back at the bottom: history held above the newest MAX_BLOCKS is let go. */
  trimToTail(): void;
  retryOlder(): void;
};

/** The one place the Code app puts a message into a thread's outbox: the hook's `send`, and the new-session screen's, are this. */
export function sendTo(id: string, target: Target, text: string, attached?: string[], uploading?: Uploading): string {
  return enqueue(id, target, { text, attached, uploading });
}

export function useThread(
  watchKey: WatchKey | undefined,
  options?: {
    transport?: Transport | undefined;
    host?: string | undefined;
    hostOnline?: boolean | undefined;
    live?: boolean | undefined;
    /** Lets the computer's Claude accept other sessions' messages, after the person's passkey confirmation (the caller makes it). True when it was written. */
    allow?: ((hostId: string) => Promise<boolean>) | undefined;
    /** A browser's login: it cannot Allow (the account's full devices alone can), so a held message waits and is tried again for Allow given elsewhere. */
    companion?: boolean | undefined;
    /** The person put away the only message of a session that was never started: the screen goes back to the new-session page. */
    onEmptied?: (() => void) | undefined;
  },
): ThreadState {
  const id = watchKey ? cacheIdOf(watchKey) : undefined;
  const transportOpt = options?.transport;
  const hostOnline = useRef(options?.hostOnline === true);
  hostOnline.current = options?.hostOnline === true;
  // not live: the thread is drawn from the device's kept rows ahead of the connection's welcome, and nothing is opened or sent until it is
  const transport = options?.live === false ? undefined : (transportOpt ?? getTransport());
  // the first frame already draws the cached rows
  const [initial] = useState(() => (id ? cachedThread(id) : null));
  // the blocks behind those rows, when this process still holds them (a thread opened again): the stream's answer from their cursor is merged into them as it lands
  const [blocksKept] = useState(() => (id ? heldBlocks(id) : undefined));
  const [seed, setSeed] = useState<Row[] | null>(initial?.rows ?? null);
  const [held, setHeld] = useState<readonly import("./wire").Block[]>(blocksKept?.blocks ?? []);
  // true from the kept rows until the stream's first answer: the rows are the last visit's, not the session as it is now
  const [kept, setKept] = useState(initial !== null || blocksKept !== undefined);
  const answered = useRef(false);
  const [phase, setPhase] = useState<ThreadState["phase"]>(initial || blocksKept ? "ready" : "loading");
  const [refusal, setRefusal] = useState<ThreadState["refusal"]>();
  const [stream, setStream] = useState<StreamState | undefined>(initial?.state);
  const [hasOlder, setHasOlder] = useState(blocksKept?.hasOlder ?? initial?.hasOlder ?? false);
  const [cursor, setCursor] = useState<Cursor | undefined>(blocksKept?.cursor ?? initial?.cursor);
  // the outbox is the store's from the tap: this hook reads it, and lends its transport and the blocks it holds to the one pass
  const outbox = useOutbox(id, watchKey);
  const pending: readonly Pending[] = outbox.entries;
  const [stopping, setStopping] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);

  const heldRef = useRef(held);
  heldRef.current = held;
  const cursorRef = useRef<Cursor | undefined>(blocksKept?.cursor ?? initial?.cursor);
  // the cursor is sent only with rows that it describes (the kept ones, or what the stream gave): with none, the stream opens from scratch
  const rowsHeld = useRef(initial !== null || blocksKept !== undefined);
  // the rows drawn are the device's kept ones and no block of the stream is held under them: a delta cannot be merged into rows, so it is not applied (see `onFrame`)
  const keptDrawn = useRef(initial !== null && blocksKept === undefined);
  const keyRef = useRef(watchKey);
  keyRef.current = watchKey;
  const hasOlderRef = useRef(hasOlder);
  hasOlderRef.current = hasOlder;

  // the cache opens after the first frame on a cold launch: the thread fills from it then, if the Mac has not already answered
  useEffect(() => {
    if (!id || initial || blocksKept) return;
    return onCodeCacheOpen(() => {
      const snap = cachedThread(id);
      if (!snap) return;
      if (heldRef.current.length === 0) {
        setSeed(snap.rows);
        if (!answered.current) setKept(true);
        setPhase("ready");
        setHasOlder(snap.hasOlder);
        setStream((s) => s ?? snap.state);
        cursorRef.current ??= snap.cursor;
        rowsHeld.current = true;
        keptDrawn.current = true;
      }
    });
  }, [id, initial, blocksKept]);

  // THE STREAM: watch on mount, merge each frame by id, reopen when it goes quiet. A session this device just made the id of is not opened before its computer has taken the start.
  const waitingOnStart = outbox.target.start !== undefined && !outbox.born;
  useEffect(() => {
    const k = keyRef.current;
    if (!k || !transport || waitingOnStart) return;
    const tr: Transport = transport;
    let alive = true;
    let failures = 0;
    let liveness: ReturnType<typeof setTimeout> | undefined;
    // an open nothing has answered is made again on a doubling wait, a few times (a frame lost on the way is never found out by the 45 s liveness, which a live
    // connection's pings keep from firing); never while Remote is not in front, and once on its return when still unanswered
    let firstTimer: ReturnType<typeof setTimeout> | undefined;
    let heard = false;
    let unanswered = 0;
    let askOnReturn = false;
    let unwatch: (() => void) | undefined;
    // the stream's read health owns the refusal retry and the note (readHealth.ts); this is its one scheduled reopen
    let health = ATTACHED;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const feed = (event: ReadEvent): string | undefined => {
      const step = readHealth(health, event);
      health = step.health;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      if (step.reopenIn !== null) {
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          if (!alive) return;
          // in the background nothing is asked: the return to the front feeds `foreground`, which reopens
          if (!currentForeground().active()) return;
          feed({ type: "timer" });
          reopen();
        }, step.reopenIn);
      }
      return step.note;
    };

    // 45 s with no message from the server is a dropped link (the connection pings every 30 s, so a live one is never that quiet): the stream opens again with `have`
    const arm = (ms: number) => {
      clearTimeout(liveness);
      liveness = setTimeout(() => {
        const quiet = transport?.silentFor();
        if (quiet !== undefined && quiet < LIVENESS_MS) arm(LIVENESS_MS - quiet);
        else reopen();
      }, ms);
    };
    // While Remote's tab is not in front nothing here sets React state (no render for a thread nobody sees): frames fold into `held`, and are applied once on focus.
    let held: BlocksFrame[] = [];
    let resyncing = false;
    const flush = () => {
      const frames = held;
      held = [];
      for (const f of frames) onFrame(f);
      if (frames.length === 0) feed({ type: "foreground" });
      if (askOnReturn && alive && !heard) {
        askOnReturn = false;
        unanswered += 1;
        reopen();
      }
    };
    const offActive = currentForeground().onActive(flush);
    // a session writing fast pushes a frame per line: the first goes at once, a burst after it together when the window ends (one render, not one per frame)
    const liveFrames = createFrameWindow<BlocksFrame>(LIVE_WINDOW_MS, (frames) => {
      for (const f of frames) apply(f);
    });
    const onFrame = (f: BlocksFrame) => {
      if (!alive) return;
      // only plain new blocks may wait: a refusal, a reset or a background frame goes in its order, after what waits
      if (f.reset || f.refused || f.blocks.length === 0 || resyncing || !currentForeground().active()) {
        liveFrames.flush();
        apply(f);
        return;
      }
      liveFrames.push(f);
    };
    const apply = (f: BlocksFrame) => {
      if (!alive) return;
      heard = true;
      clearTimeout(firstTimer);
      if (!currentForeground().active()) {
        // a frame is applied once on return; a refusal about to be retried is then counted once, in order
        if (!f.refused) failures = 0;
        arm(LIVENESS_MS);
        held = foldFrame(held, f);
        return;
      }
      if (f.refused) {
        // a refusal is not an answer: readHealth schedules the next open, so a thread is never left detached with a note and no timer
        // The read and presence travel separately. When the computer is already online, waiting for it to come back never repairs this channel.
        const refused = f.refused.code === "offline" && hostOnline.current ? { code: "no_answer" } : f.refused;
        const note = feed({ type: "refused", code: refused.code });
        if (health.kind === "retrying") clearTimeout(liveness);
        else arm(LIVENESS_MS);
        // a refusal about to be retried quickly is not shown (a session just started is refused until its transcript exists), over rows or none
        if (note === undefined) return;
        setRefusal(refused);
        if (heldRef.current.length === 0) setPhase((p) => (p === "ready" ? p : "error"));
        return;
      }
      failures = 0;
      arm(LIVENESS_MS);
      feed({ type: "frame" });
      // New blocks over the device's kept rows (which are rows, not blocks) would replace them with the delta alone: the kept rows stay drawn, and the stream is opened
      // again from scratch, whose full tail is drawn over them in place (a row that says the same keeps its object)
      if (resyncing) return;
      if (!f.reset && f.blocks.length > 0 && keptDrawn.current) {
        resyncing = true;
        rowsHeld.current = false;
        queueMicrotask(() => {
          if (!alive) return;
          resyncing = false;
          unwatch?.();
          unwatch = undefined;
          open();
        });
        return;
      }
      setRefusal(undefined);
      cursorRef.current = { epoch: f.epoch, seq: f.seq };
      setCursor(cursorRef.current);
      const first = heldRef.current.length === 0;
      rowsHeld.current = f.reset ? f.blocks.length > 0 : rowsHeld.current || f.blocks.length > 0;
      if (f.reset) {
        const trimmed = keepNewest([...f.blocks], MAX_BLOCKS);
        setHeld(upsertBlocks([], trimmed.items));
        if (trimmed.cut) setHasOlder(true);
      } else {
        setHeld((prev) => {
          const merged = upsertBlocks(prev, f.blocks);
          // a reader who has paged up keeps what they loaded: the cut is made when they return to the bottom (trimToTail)
          if (deepHistory.current) return merged;
          const trimmed = keepNewest(merged as import("./wire").Block[], MAX_BLOCKS);
          if (trimmed.cut) setHasOlder(true);
          return trimmed.cut ? trimmed.items : merged;
        });
      }
      // a stream's opening says no more than its blocks: a full tail may have history above (the first older page says), a short one has none; an answer
      // of nothing new over kept rows says nothing of history, which stays as the kept rows had it
      if (f.reset || (first && f.blocks.length > 0)) setHasOlder(f.hasMoreBefore ?? f.blocks.length >= DEFAULT_DATA_TAIL);
      else if (first && f.hasMoreBefore !== undefined) setHasOlder(f.hasMoreBefore);
      if (f.state) setStream((prev) => (deepEqual(prev, f.state) ? prev : f.state));
      answered.current = true;
      setKept(false);
      // an answer with no blocks and no reset (nothing new) leaves the kept rows as the session
      if (f.reset || f.blocks.length > 0) {
        setSeed(null);
        keptDrawn.current = false;
      }
      setPhase("ready");
    };
    const open = () => {
      unwatch = tr.watch(k, rowsHeld.current ? cursorRef.current : undefined, onFrame);
      arm(LIVENESS_MS);
      clearTimeout(firstTimer);
      if (!heard && unanswered < UNANSWERED_TRIES) {
        firstTimer = setTimeout(() => {
          if (!alive || heard) return;
          if (!currentForeground().active()) {
            askOnReturn = true;
            return;
          }
          unanswered += 1;
          reopen();
        }, unansweredAfter(unanswered));
      }
    };
    function reopen() {
      if (!alive) return;
      unwatch?.();
      unwatch = undefined;
      failures += 1;
      // not connected: wait out the backoff and try again; connected: the same cursor asks for exactly the gap
      if (!tr.connected()) {
        liveness = setTimeout(reopen, reopenAfter(failures));
        return;
      }
      open();
    }
    open();
    // the connection came back: the transport opens its streams again, and a thread that was refused asks once more after it, not at the 45 s liveness
    const offReconnect = tr.onReconnect(() => feed({ type: "reconnected" }));
    return () => {
      alive = false;
      liveFrames.cancel();
      offReconnect();
      clearTimeout(retryTimer);
      offActive();
      clearTimeout(liveness);
      clearTimeout(firstTimer);
      unwatch?.();
    };
    // the key of a thread never changes under a mounted hook (the view is keyed by the session); the transport may
  }, [id, transport, waitingOnStart]);

  // OLDER HISTORY: one page at a time, the ask made while one is on its way is held and made when it lands (history.ts olderPaging).
  const paging = useRef(false);
  const deepHistory = useRef(false);
  const olderAsked = useRef(false);
  const olderTries = useRef(0);
  const olderTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const loadOlderRef = useRef<() => void>(() => undefined);
  // a thread that is switched or unmounted ends the walk at once: each anchor ask checks this
  const walkEpoch = useRef(0);
  const askBudget = useRef(OLDER_ASK_BUDGET);
  // an ask made while the connection is down: nothing is sent and nothing fails; it is made once when the connection is back
  const olderWaiting = useRef(false);
  const run = useCallback(() => {
    const k = keyRef.current;
    if (!k || !hasOlderRef.current) return;
    if (!transport || !transport.connected()) {
      olderWaiting.current = true;
      return;
    }
    if (olderPaging(paging.current, olderAsked)) return;
    const anchors = heldRef.current.slice(0, OLDER_ANCHORS);
    if (anchors.length === 0) return;
    paging.current = true;
    setLoadingOlder(true);
    setOlderFailed(false);
    // A block the Mac cannot place (`not_found`) is not the end of the history: the next one is tried as the anchor, so a reader at the top is never stuck on one block
    const epoch = walkEpoch.current;
    const ask = async (): Promise<Awaited<ReturnType<Transport["page"]>>> => {
      let answer: Awaited<ReturnType<Transport["page"]>> = { ok: false, code: "not_found" };
      for (const anchor of anchors) {
        if (walkEpoch.current !== epoch || askBudget.current <= 0 || !transport.connected()) break;
        askBudget.current -= 1;
        answer = await transport.page(k, { before: anchor.id, limit: LIVE_PAGE });
        if (answer.ok || answer.code !== "not_found") break;
      }
      return answer;
    };
    void ask().then((answer) => {
      if (walkEpoch.current !== epoch) return;
      paging.current = false;
      setLoadingOlder(false);
      if (!answer.ok) {
        // a link that dropped under the page is not a failure to say: the ask is made again when it is back
        if (!transport.connected()) {
          olderWaiting.current = true;
          return;
        }
        // every anchor was placed nowhere, or the action's asks are spent: asking again gets the same answer, so it waits for Retry
        const wait = answer.code === "not_found" || askBudget.current <= 0 ? null : olderRetryAfter(olderTries.current);
        olderTries.current += 1;
        if (wait === null) setOlderFailed(true);
        else
          olderTimer.current = setTimeout(() => {
            olderTimer.current = undefined;
            run();
          }, wait);
        return;
      }
      olderTries.current = 0;
      deepHistory.current = true;
      setHeld((prev) => upsertBlocks(prev, answer.frame.blocks));
      setHasOlder(answer.frame.hasMoreBefore ?? false);
      if (olderAsked.current) {
        olderAsked.current = false;
        loadOlderRef.current();
      }
    });
  }, [transport]);
  // a user action (the scroller, Retry, the connection back) gets a fresh budget; a retry timer's own run does not
  const loadOlder = useCallback(() => {
    if (olderTimer.current) return;
    askBudget.current = OLDER_ASK_BUDGET;
    run();
  }, [run]);
  loadOlderRef.current = loadOlder;
  // the reader is back at the bottom: the history paged in above the tail is let go down to the newest MAX_BLOCKS
  const trimToTail = useCallback(() => {
    if (!deepHistory.current) return;
    deepHistory.current = false;
    setHeld((prev) => {
      const trimmed = keepNewest(prev as import("./wire").Block[], MAX_BLOCKS);
      if (!trimmed.cut) return prev;
      setHasOlder(true);
      return trimmed.items;
    });
  }, []);
  const retryOlder = useCallback(() => {
    clearTimeout(olderTimer.current);
    olderTimer.current = undefined;
    olderTries.current = 0;
    setOlderFailed(false);
    loadOlder();
  }, [loadOlder]);
  // unmount, or another session or transport: the walk in flight stops at its next anchor, and nothing waits to retry it
  useEffect(
    () => () => {
      walkEpoch.current += 1;
      paging.current = false;
      deepHistory.current = false;
      olderAsked.current = false;
      olderTries.current = 0;
      clearTimeout(olderTimer.current);
      olderTimer.current = undefined;
    },
    [id, transport],
  );
  useEffect(() => {
    const ask = () => {
      if (!olderWaiting.current || !transport?.connected()) return;
      olderWaiting.current = false;
      olderTries.current = 0;
      loadOlderRef.current();
    };
    ask();
    return transport?.onReconnect(ask);
  }, [transport]);

  // the one pass is the store's: it is lent this view's connection, the computer's name and the blocks held, for as long as the thread is open
  useEffect(
    () => (id && keyRef.current ? attachView(id, { key: keyRef.current, transport, host: options?.host, blocks: () => heldRef.current }) : undefined),
    [id, transport, options?.host],
  );
  // a launch (or a switch back) asks about every send the last visit left unconfirmed
  useEffect(() => {
    if (!id || !transport || pending.length === 0) return;
    askPass(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, transport, isCodeCacheOpen()]);
  // the connection came back: the same
  useEffect(() => (id ? transport?.onReconnect(() => askPass(id)) : undefined), [id, transport]);

  // landing: a block with the key drops the pending copy, however the send's answer ended
  // the rows the blocks draw: a send leaves `pending` only once one of them is its own, so a landing by a block that draws nothing (a keyed envelope, a sidechain) never takes the row away
  const drawn = useMemo(() => blocksToRows(held), [held]);
  const landed = useMemo(() => {
    const users = drawn.filter((r) => r.kind === "user");
    const ids = new Set(users.map((r) => r.id));
    const keys = new Set(users.flatMap((r) => (r.kind === "user" && r.key ? [r.key] : [])));
    const landing = [...landedSends(pending, held)].filter(([key, block]) => ids.has(block) || keys.has(blockKeyOf(key))).map(([key]) => key);
    // a send the computer took that the thread's window has moved past (or that is older than the computer's record of it) is in the session, not waiting
    return new Set([...landing, ...passedSends(pending, held, hasOlder, Date.now())]);
  }, [pending, held, drawn, hasOlder]);
  useEffect(() => {
    if (id) dropLanded(id, landed);
  }, [id, landed]);

  const send = useCallback(
    async (text: string, attached?: string[], uploading?: Uploading) => {
      const k = keyRef.current;
      if (id && k) sendTo(id, { hostId: k.hostId, session: k.session }, text, attached, uploading);
    },
    [id],
  );
  const retry = useCallback((key: string) => id && retryEntry(id, key), [id]);
  const allowNow = useRef(options?.allow);
  allowNow.current = options?.allow;
  const allow = useCallback(async (): Promise<boolean> => {
    const hostId = keyRef.current?.hostId;
    if (!id || !hostId || heldEntries(id).length === 0 || !allowNow.current) return false;
    if (!(await allowNow.current(hostId))) return false;
    return release(id);
  }, [id]);
  // A companion cannot Allow: the held words stay queued, and the oldest is sent again (its own key, answered once) until the computer takes it, which says Allow was given elsewhere.
  const companion = options?.companion === true;
  const holding = pending.some((p) => p.held === true);
  useEffect(() => {
    if (!id || !companion || !holding || !transport) return;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void resendHeld(id).finally(() => {
        busy = false;
      });
    }, HELD_RETRY_MS);
    return () => clearInterval(timer);
  }, [id, companion, holding, transport]);
  const onEmptied = useRef(options?.onEmptied);
  onEmptied.current = options?.onEmptied;
  const discard = useCallback(
    (key: string) => {
      if (id && discardEntry(id, key)) onEmptied.current?.();
    },
    [id],
  );

  // THE ROWS: one memo over the held blocks and the sends still waiting. A row that says the same keeps its object.
  const working = stream?.state === "working";
  const prevRows = useRef<readonly Row[]>([]);
  const rows = useMemo(() => {
    const base = held.length === 0 && seed ? seed : withCopies(withStreaming(drawn, working));
    const waiting: Row[] = pending
      .filter((p) => !landed.has(p.key))
      .map(
        (p): Row => ({
          kind: "user",
          id: `pending:${p.key}`,
          text: p.text,
          key: p.key,
          pending: true,
          ...(copiesFor(p.key) ? { atts: copiesFor(p.key) } : null),
          ...(p.refused && !p.held ? { failed: true as const } : null),
          ...(p.held ? { held: true as const } : null),
          ...(p.checking && !p.refused ? { doubt: "checking" as const, doubtSince: p.at } : null),
          // the computer said it has the words: "Delivered" until the block lands and says more (a receipt only rises)
          ...(p.taken && !p.refused && !p.held && !p.checking ? { receipt: "delivered" as const } : null),
        }),
      );
    const next = reuseRows(prevRows.current, waiting.length ? [...base, ...waiting] : base);
    prevRows.current = next;
    return next;
  }, [held, drawn, seed, pending, landed, working]);

  // what the Mac said (never the sends waiting) is what the device keeps
  const settled = held.length > 0 ? rows : null;
  useEffect(() => {
    if (id && settled && settled.length > 0)
      saveThreadSoon(id, settled, { ...(cursorRef.current ? { cursor: cursorRef.current } : null), hasOlder, ...(stream ? { state: stream } : null) });
    // the blocks are kept with the cursor that reaches them, never one a frame of nothing moved on past what was merged
    if (id && held.length > 0 && cursorRef.current && !keptDrawn.current) keepBlocks(id, { blocks: held, cursor: cursorRef.current, hasOlder });
  }, [id, settled, hasOlder, stream, held]);

  // the turn is over: nothing is being stopped any more
  useEffect(() => {
    if (!working) setStopping(false);
  }, [working]);
  const markStopping = useCallback(() => setStopping(true), []);

  return {
    rows: stopping ? rows.map(stopped) : rows,
    phase,
    refusal,
    stream: kept ? undefined : stream, // last visit's state is no word on the session now
    kept,
    cursor,
    hasOlder,
    loadingOlder,
    olderFailed,
    stopping,
    send,
    held: pending.some((p) => p.held === true),
    allow,
    retry,
    discard,
    markStopping,
    loadOlder,
    trimToTail,
    retryOlder,
  };
}

/** The rows the instant Stop is pressed: a step's spinner stops with the press instead of turning on until the record says so. */
function stopped(r: Row): Row {
  if (r.kind === "steps" && r.steps.some((s) => s.running)) return { ...r, steps: r.steps.map(({ running: _r, ...st }) => st) };
  if (r.kind === "assistant" && r.streaming) {
    const { streaming: _s, ...rest } = r;
    return rest;
  }
  return r;
}

export { foldFrame, WAITING };
