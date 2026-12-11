/**
 * Every thread's outbox, owned by the module from the moment the person presses send, whatever is mounted: the entries, the thread's target (a new session is a thread whose
 * target is "start in this folder"), the one pass that sends them and the timers that look again. It is memory-authoritative and written through to the sealed cache; the cache,
 * when it opens, only fills in what memory does not hold. A route replace, a remount or a second view of one thread changes nothing for an entry.
 *
 * `enqueue` is the only minter of an entry and `deliver` (./deliver.ts) the only sender: a message is never handled differently because it is the first of its session.
 */
import { useSyncExternalStore } from "react";
import { newId } from "@/core/platform/random";
import type { Uploading } from "@/features/chat/attachments/staging";
import { NOT_SENT_AFTER_MS } from "@/features/chat/send-foot";
import type { Session } from "../model";
import { useCode } from "../store";
import { cachedOutbox, cachedOutboxes, cacheIdOf, heldBlocks, onCodeCacheOpen, onCodeCacheWipe, saveOutbox } from "./cache";
import { type Attempt, deliver, type Target } from "./deliver";
import {
  AUTO_RESEND,
  isHeld,
  landedSends,
  passOrder,
  RECHECK_AFTER,
  readStoredRecord,
  type StartSpec,
  type StoredSend,
  sendFailureText,
  serialPasses,
  storedSends,
  uploadFailureText,
  VERIFY_AFTER_MS,
} from "./outbox";
import type { Att } from "./rows";
import { copiesOf, keepCopies } from "./sentCopies";
import { getTransport, type SendAnswer, type Transport } from "./transport";
import { holdUploads, releaseUploads, retryUploads, uploadsOf } from "./uploads";
import type { Block, WatchKey } from "./wire";

/** `taken`: the computer's answer to the send was `written`. Memory only (never stored): a reload asks the computer, whose block settles the word. */
export type Pending = StoredSend & { problem?: string | undefined; checking?: boolean | undefined; taken?: true; verify?: true; sentAfter?: string };

/** What a view of the thread (the mounted hook) lends the store while it is mounted. */
export type View = { key: WatchKey; transport: Transport | undefined; host: string | undefined; blocks(): readonly Block[] };

export type OutboxSnapshot = { target: Target; entries: readonly Pending[]; born: boolean; bornAt: number | undefined };

type Box = {
  id: string;
  target: Target;
  /** Whether a caller that knows the computer and the session (or the stored record) has given the address: an unaddressed box sends nothing. */
  addressed: boolean;
  entries: Pending[];
  born: boolean;
  bornAt: number | undefined;
  snap: OutboxSnapshot;
  unborn: Session | undefined;
  view: View | undefined;
  pass: () => Promise<void>;
  recheck: Map<string, ReturnType<typeof setTimeout>>;
  /** The clock of each send that has gone out and not been taken: when it runs out the row says "Not sent" (`NOT_SENT_AFTER_MS`). */
  bounds: Map<string, ReturnType<typeof setTimeout>>;
  verifying: Map<string, ReturnType<typeof setTimeout>>;
  watching: Set<string>;
};

/** Whether this device has no link to your Sylo (so words wait for it rather than being unsent). */
const linkIsAway = (): boolean => useCode.getState().snapshot.unavailable === true;

const boxes = new Map<string, Box>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

const NONE: OutboxSnapshot = { target: { hostId: "", session: "" }, entries: [], born: false, bornAt: undefined };

/** An entry read back from the device may have left before the last visit ended: it is asked about before it is sent again, whatever it says. An uploading one never left. */
const restored = (entry: StoredSend): Pending => (entry.uploading === true ? unfinished(entry) : { ...entry, tried: true });

/** An entry stored as uploading that this process holds no uploads for (a restart, a reload): its picture did not finish, so it is refused, with its words kept, never resent as new. */
function unfinished(entry: Pending): Pending {
  if (entry.uploading !== true || uploadsOf(entry.key) !== undefined) return entry;
  const { uploading: _u, ...rest } = entry;
  return { ...rest, refused: true, problem: uploadFailureText() };
}

/** The unlisted session's row: what the thread's target and first entry say, for as long as the record holds an entry and the computer has not listed it. */
function unbornOf(box: Box): Session | undefined {
  const first = box.entries[0];
  if (box.target.start === undefined || first === undefined) return undefined;
  return {
    key: box.target.session,
    hostId: box.target.hostId,
    run: undefined,
    session: box.target.session,
    folder: box.target.start.folder,
    title: first.text.trim().slice(0, 80),
    state: "waiting",
    at: first.at,
    harness: "claude",
  };
}

function commit(box: Box, save = true, notify = true): void {
  box.snap = { target: box.target, entries: box.entries, born: box.born, bornAt: box.bornAt };
  // the row outlives its entries: the first message lands in the stream (its entry leaves) before the sessions store mirrors in the computer's list, and a thread
  // that names no session in that gap draws a blank page. It goes only when the computer lists the session (`listed` takes the start away).
  box.unborn = unbornOf(box) ?? (box.target.start === undefined ? undefined : box.unborn);
  if (save) persist(box);
  watchUploads(box);
  if (notify) changed();
}

function persist(box: Box): void {
  const sends = storedSends(box.entries);
  saveOutbox(
    box.id,
    sends.length === 0
      ? []
      : {
          v: 2,
          ...(box.addressed ? { hostId: box.target.hostId, session: box.target.session } : null),
          ...(box.target.start ? { start: box.target.start } : null),
          ...(box.born ? { born: true, ...(box.bornAt === undefined ? null : { bornAt: box.bornAt }) } : null),
          sends,
        },
  );
}

/**
 * The thread's box: made on first ask, filled from the device's cache when it is open. The address (computer and session) is only ever a caller's, who knows it, or the stored record's:
 * a box made from the id alone is unaddressed and sends nothing, and a caller that has the key addresses it (a given target's `start` fills in what the box did not know).
 */
export function ensureBox(id: string, target?: Target): Box {
  let box = boxes.get(id);
  if (box === undefined) {
    const record = readStoredRecord(cachedOutbox(id));
    const given = target ?? (record.hostId !== undefined && record.session !== undefined ? { hostId: record.hostId, session: record.session } : undefined);
    // a record of a session made here (it names its start) knows its address too, as the id is the host and the session
    const born = given ?? (record.start ? { hostId: record.start.hostId, session: id.slice(record.start.hostId.length + 1) } : undefined);
    const start = target?.start ?? record.start;
    const made: Box = {
      id,
      target: born ?? { hostId: "", session: id },
      addressed: born !== undefined,
      entries: record.sends.map(restored),
      born: record.born === true,
      bornAt: record.bornAt,
      snap: NONE,
      unborn: undefined,
      view: undefined,
      pass: async () => undefined,
      recheck: new Map(),
      bounds: new Map(),
      verifying: new Map(),
      watching: new Set(),
    };
    if (start !== undefined) made.target = { ...made.target, start };
    made.pass = makePass(made);
    boxes.set(id, made);
    commit(made, false, false);
    box = made;
  } else if (target !== undefined) {
    // the caller's address is the address: whoever read the box first did not know it
    if (!box.addressed || box.target.hostId !== target.hostId || box.target.session !== target.session) {
      box.target = { ...box.target, hostId: target.hostId, session: target.session };
      box.addressed = true;
      commit(box, false, false);
    }
    if (target.start !== undefined && !box.born && JSON.stringify(target.start) !== JSON.stringify(box.target.start)) {
      // the target of a thread no frame of which has left may still be changed (the place or the model picked again); a view that names no place leaves it be
      if (!box.entries.some((e) => e.tried === true)) {
        box.target = target;
        commit(box, false, false);
      }
    }
  }
  return box;
}

/** Hydrates every record the device holds when its cache opens, and writes through what memory held before it did. Memory wins by key. */
function onOpen(): void {
  for (const [id, raw] of Object.entries(cachedOutboxes())) {
    const record = readStoredRecord(raw);
    if (record.start === undefined && record.sends.length === 0) continue;
    const box = ensureBox(id);
    const have = new Set(box.entries.map((e) => e.key));
    const fresh = record.sends.filter((s) => !have.has(s.key)).map(restored);
    if (fresh.length > 0) {
      box.entries = [...box.entries, ...fresh].sort((a, b) => a.at - b.at);
      if (record.born === true && !box.born) box.born = true;
      commit(box, false);
      void box.pass();
    }
  }
  for (const box of boxes.values()) if (box.entries.length > 0) persist(box);
}
onCodeCacheOpen(onOpen);

/** Forgets everything: only a test, or signing out, has reason to. */
export function resetOutboxes(): void {
  for (const box of boxes.values()) {
    for (const t of box.recheck.values()) clearTimeout(t);
    for (const t of box.bounds.values()) clearTimeout(t);
    for (const t of box.verifying.values()) clearTimeout(t);
  }
  boxes.clear();
  changed();
}
onCodeCacheWipe(resetOutboxes);

// ---- reading

export function useOutbox(id: string | undefined, key?: WatchKey): OutboxSnapshot {
  const read = () => (id === undefined ? NONE : ensureBox(id, key).snap);
  return useSyncExternalStore(subscribe, read, read);
}

/** The session this device made the id of and the computer has not listed: drawn from the thread's own target and first words. */
export function useUnborn(session: string): Session | undefined {
  const read = () => boxByTarget(session)?.unborn;
  return useSyncExternalStore(subscribe, read, read);
}
/** The thread record of the session with this id (the screen's key for it; the store's own is the cache id, host and session). */
const boxByTarget = (session: string): Box | undefined => {
  for (const box of boxes.values()) if (box.target.session === session) return box;
  return undefined;
};
export const unbornFor = (session: string): Session | undefined => boxByTarget(session)?.unborn;
export const unbornSession = (id: string): Session | undefined => boxes.get(id)?.unborn;

/** Whether the thread has a record: an entry is kept from the tap, whatever is mounted. */
export const hasOutbox = (id: string): boolean => (boxes.get(id)?.entries.length ?? 0) > 0;

/** The computer listed the session (or the person put it away): the unborn row is no more. */
export function listed(session: string): void {
  const box = boxByTarget(session);
  if (box === undefined || box.target.start === undefined) return;
  const { start: _s, ...rest } = box.target;
  box.target = rest;
  box.born = true;
  commit(box);
}

/** A view of the thread is mounted: it lends its transport, the computer's name and the blocks it holds, until it lets go. */
export function attachView(id: string, view: View): () => void {
  const box = ensureBox(id, view.key);
  box.view = view;
  void box.pass();
  return () => {
    if (box.view === view) box.view = undefined;
  };
}

// ---- the one minter

/** THE ONE MINTER of an outbox entry: its key and time, its kept copies, its upload hold and the sealed write, in one call, then the pass. Returns the key. */
export function enqueue(id: string, target: Target, args: { text: string; attached?: string[] | undefined; uploading?: Uploading | undefined }): string {
  const box = ensureBox(id, target);
  // pictures still going up leave with the message: it is in the outbox now, and goes when they are up
  const waits = args.uploading !== undefined && args.uploading.refs().length < args.uploading.chips.length;
  const entry: Pending = {
    key: newId(),
    text: args.text,
    at: Date.now(),
    ...(args.attached?.length ? { attached: args.attached } : null),
    ...(waits ? { uploading: true as const } : null),
  };
  if (args.uploading !== undefined) {
    keepCopies(
      entry.key,
      args.uploading.chips.map(
        (chip): Att => ({ name: chip.name, contentType: chip.mime, bytes: chip.size, ...(chip.preview === undefined ? {} : { uri: chip.preview }) }),
      ),
    );
    if (waits) holdUploads(entry.key, args.uploading);
  } else if (args.attached?.length) keepCopies(entry.key, copiesOf(args.attached));
  box.entries = [...box.entries, entry];
  commit(box);
  // no connection to send into yet: kept, and the pass that runs when one is there sends it
  if (transportOf(box) === undefined) patch(box, entry.key, { checking: true });
  else void box.pass();
  return entry.key;
}

// ---- keeping and patching

function patch(box: Box, key: string, change: Partial<Pending>): void {
  box.entries = box.entries.map((p) => (p.key === key ? { ...p, ...change } : p));
  commit(box);
}

const transportOf = (box: Box): Transport | undefined => (box.view !== undefined ? box.view.transport : getTransport());
const blocksOf = (box: Box): readonly Block[] => box.view?.blocks() ?? heldBlocks(box.id)?.blocks ?? [];
const newestOrder = (blocks: readonly Block[]): string => blocks.reduce((m, b) => (b.order > m ? b.order : m), "");

/** A block with the key has landed: its entries leave, however the send's answer ended. */
export function dropLanded(id: string, landed: ReadonlySet<string>): void {
  const box = boxes.get(id);
  if (box === undefined || box.entries.length === 0) return;
  const rest = box.entries.filter((p) => !landed.has(p.key));
  if (rest.length === box.entries.length) return;
  for (const p of box.entries)
    if (!rest.includes(p)) {
      clearTimeout(box.recheck.get(p.key));
      clearTimeout(box.bounds.get(p.key));
      clearTimeout(box.verifying.get(p.key));
    }
  box.entries = rest;
  commit(box);
}

export function retry(id: string, key: string): void {
  const box = boxes.get(id);
  if (box === undefined) return;
  // a message whose picture failed to go up puts the picture up again and goes with it (words and pictures together); with nothing held to put up (after a restart) it is the words alone
  const again = box.entries.find((p) => p.key === key)?.refused === true ? retryUploads(key) : undefined;
  if (again !== undefined) {
    patch(box, key, { refused: false, problem: undefined, resends: 0, uploading: true });
    watchUploads(box);
    return;
  }
  patch(box, key, { refused: false, problem: undefined, resends: 0 });
  void box.pass();
}

/** Takes an entry out. The next entry is first in the order and goes as the thread's target says; the last of an unborn thread takes the record with it (true). */
export function discard(id: string, key: string): boolean {
  const box = boxes.get(id);
  if (box === undefined) return false;
  box.entries = box.entries.filter((p) => p.key !== key);
  releaseUploads(key);
  clearTimeout(box.recheck.get(key));
  clearTimeout(box.bounds.get(key));
  clearTimeout(box.verifying.get(key));
  commit(box);
  if (box.entries.length === 0 && box.target.start !== undefined && !box.born) {
    boxes.delete(id);
    changed();
    return true;
  }
  void box.pass();
  return false;
}

/** The person allowed the program's peer messages: the held entries go again under their keys, in the order written. */
export function release(id: string): boolean {
  const box = boxes.get(id);
  const heldNow = box?.entries.filter((p) => p.held) ?? [];
  if (box === undefined || heldNow.length === 0) return false;
  for (const p of heldNow) patch(box, p.key, { refused: false, held: undefined, resends: 0, problem: undefined });
  void box.pass();
  return true;
}

export const heldEntries = (id: string): readonly Pending[] => boxes.get(id)?.entries.filter((p) => p.held) ?? [];
export const askPass = (id: string): void => void boxes.get(id)?.pass();

/** A companion cannot Allow: the oldest held entry goes again under its own key until the computer takes it. Returns whether it was taken. */
export async function resendHeld(id: string): Promise<boolean> {
  const box = boxes.get(id);
  const first = box?.entries.filter((p) => p.held).sort((a, b) => a.at - b.at)[0];
  const transport = box === undefined ? undefined : transportOf(box);
  if (box === undefined || first === undefined || transport === undefined || !box.addressed) return false;
  const a = await deliver({ target: box.target, born: box.born, transport }, first, "again");
  if (a.state !== "written") return false;
  release(id);
  return true;
}

// ---- the pictures of a message on its way

function watchUploads(box: Box): void {
  for (const p of box.entries) {
    if (p.uploading !== true) continue;
    const up = uploadsOf(p.key);
    if (up === undefined) {
      // nothing is uploading behind it (the bundle was let go): refused with its words kept, never left at "Sending"
      patch(box, p.key, { uploading: undefined, refused: true, problem: uploadFailureText() });
      return;
    }
    if (box.watching.has(p.key)) continue;
    box.watching.add(p.key);
    void up.settled.then(({ refs, failed }) => {
      box.watching.delete(p.key);
      const now = box.entries.find((q) => q.key === p.key);
      if (now === undefined) return;
      // `refs` holds every picture that is up, those already attached at the tap among them: one id never twice
      const ids = [...new Set([...(now.attached ?? []), ...refs.map((ref) => ref.id)])];
      if (failed > 0) {
        // the failed pictures stay held for Retry, and the row keeps drawing every picture it was sent with: they go with the message when Retry puts them up
        patch(box, p.key, { uploading: undefined, attached: ids, refused: true, problem: uploadFailureText() });
      } else {
        if (ids.length > 0) keepCopies(p.key, copiesOf(ids));
        releaseUploads(p.key);
        patch(box, p.key, { uploading: undefined, attached: ids });
      }
      void box.pass();
    });
  }
}

// ---- the one pass

/**
 * Words that have gone out and are not taken are never left "Checking" for ever: `NOT_SENT_AFTER_MS` after the frame left, the row says "Not sent" with Retry and Delete, whatever
 * the computer is doing (a host that dropped with no close frame answers nothing, and the edge's own give-up comes much later). The words may still be on the computer, so the
 * key is kept: Retry goes under it and the computer answers from its record, and a block that carries the key still lands the row. While this device has no link to your Sylo
 * the words are waiting for it, not unsent, so the clock starts over.
 */
function boundLater(box: Box, key: string): void {
  clearTimeout(box.bounds.get(key));
  box.bounds.set(
    key,
    setTimeout(() => {
      box.bounds.delete(key);
      const still = box.entries.find((p) => p.key === key);
      if (still === undefined || still.taken === true || still.refused === true || still.held === true || still.uploading === true) return;
      if (landedSends([still], blocksOf(box)).has(key)) return;
      if (linkIsAway()) return boundLater(box, key);
      clearTimeout(box.recheck.get(key));
      patch(box, key, { refused: true, checking: false, problem: sendFailureText("offline", box.view?.host) });
    }, NOT_SENT_AFTER_MS),
  );
}

function verifyLater(box: Box, key: string): void {
  clearTimeout(box.verifying.get(key));
  box.verifying.set(
    key,
    setTimeout(() => {
      box.verifying.delete(key);
      const still = box.entries.find((p) => p.key === key);
      if (!still || still.taken !== true || landedSends([still], blocksOf(box)).has(key)) return;
      patch(box, key, { verify: true });
      void box.pass();
    }, VERIFY_AFTER_MS),
  );
}

/** What an answer means for the entry (and, once the computer has taken a frame of a new thread, for the thread). Returns whether the pass may go on past it. */
function answerOf(box: Box, entry: Pending, a: SendAnswer, tries: number): boolean {
  const still = box.entries.find((p) => p.key === entry.key);
  if (!still) return true;
  const host = box.view?.host;
  if (a.state === "written") {
    if (box.target.start !== undefined && !box.born) {
      box.born = true;
      box.bornAt = Date.now();
    }
    // the computer's answer came after the clock ran out: the words went, whatever the row said meanwhile
    clearTimeout(box.bounds.get(entry.key));
    patch(box, entry.key, { checking: false, refused: false, problem: undefined, taken: true });
    // the computer answers at the write: a held or declined word from the session arrives after its receipt window, and one check then finds it
    if (entry.verify !== true) verifyLater(box, entry.key);
    return true;
  }
  if (a.state === "refused" && a.code === "not_allowed" && isHeld(a.detail)) {
    // Claude holds a message from another session for the program's own approval: not sent, and offered Allow (never a silent Retry)
    patch(box, entry.key, { refused: true, held: true, checking: false, problem: undefined, taken: undefined, verify: undefined });
    return true;
  }
  if (a.state === "refused") {
    patch(box, entry.key, { refused: true, checking: false, problem: sendFailureText(a.code, host, a.detail), taken: undefined, verify: undefined });
    return true;
  }
  // the Mac was not reached, or answered that it does not have the message: ask again, and past the automatic resends wait for a person
  if (a.state === "not_written" && (still.resends ?? 0) >= AUTO_RESEND) {
    patch(box, entry.key, { refused: true, checking: false, problem: sendFailureText(a.code, host, a.detail) });
    return true;
  }
  const wait = RECHECK_AFTER[Math.min(tries, RECHECK_AFTER.length - 1)] as number;
  patch(box, entry.key, { checking: true });
  clearTimeout(box.recheck.get(entry.key));
  box.recheck.set(
    entry.key,
    setTimeout(() => void box.pass(), wait * 1000),
  );
  // unconfirmed: nothing sent after it goes before it is (the order the words were typed in holds across a retry)
  return false;
}

/** One entry at a time, in the order the words were typed, whatever its place in its thread. An entry is sent plain the first time and asked about only after a try that was never answered. */
function makePass(box: Box): () => Promise<void> {
  return serialPasses<Pending>(
    () => passOrder(box.entries),
    async (entry) => {
      // its picture is still going up: nothing of it goes, and so nothing typed after it
      if (entry.uploading === true) return false;
      const transport = transportOf(box);
      // no caller has said where this thread is: nothing goes, and nothing typed after it
      if (!transport || !box.addressed) return false;
      const frame = (attempt: Attempt) => deliver({ target: box.target, born: box.born, transport }, entry, attempt);
      // a block carrying the key has landed since
      if (landedSends([entry], blocksOf(box)).has(entry.key)) return true;
      // the computer's answer is in: nothing more goes for this entry but the one look after its receipt window, which only a held or declined word changes
      if (entry.taken && !entry.checking) {
        if (entry.verify !== true) return true;
        patch(box, entry.key, { verify: undefined });
        const looked = await frame("check");
        // anything but a held or declined word leaves the row Delivered
        // (a missing session, an unsupported frame or any other refusal of the look says nothing about the words the computer took)
        if (looked.state === "refused" && looked.code === "not_allowed" && (isHeld(looked.detail) || looked.detail === "declined"))
          return answerOf(box, { ...entry, verify: true }, looked, 0);
        return true;
      }
      if (entry.tried !== true) {
        patch(box, entry.key, { tried: true, sentAfter: newestOrder(blocksOf(box)) });
        boundLater(box, entry.key);
        return answerOf(box, entry, await frame("plain"), entry.resends ?? 0);
      }
      if (box.bounds.has(entry.key) === false) boundLater(box, entry.key);
      const checked = await frame("check");
      if (checked.state === "not_written") {
        patch(box, entry.key, { resends: (entry.resends ?? 0) + 1 });
        const sent = await frame("again");
        return answerOf(box, { ...entry, resends: (entry.resends ?? 0) + 1 }, sent, entry.resends ?? 0);
      }
      return answerOf(box, entry, checked, entry.resends ?? 0);
    },
    (entry) => entry.key,
  );
}

export type { StartSpec };
export { cacheIdOf };
