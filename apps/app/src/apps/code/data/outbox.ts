// From sylo3-rs app/src/features/thread/outbox.ts @ fe58b765 (`request_id` becomes `key`; landing is a block that carries the key)
/**
 * The outbox: how a message you just sent (drawn at once, locally) is matched with the transcript's own copy of it. Pure (tested).
 *
 * The send's answer is only a courtesy; it is NOT the evidence that the message was written. The Mac writes the words the moment it takes the frame, and the
 * answer can be lost after that (a dropped link, a restarted relay, the app asleep), with the message already in the transcript and the program already working. So:
 *
 * - the key the send carries is the one stable client id: the Mac writes a key once (`said_keys.rs`), tags the user block with it, and answers a repeat without
 *   writing again;
 * - a local copy is dropped as soon as a block with its key shows up, however the answer ended;
 * - "Not sent" is only ever said when the Mac refused the send, or when it was asked and does not have the message.
 */
import { t } from "@lingui/core/macro";
import { sha256 } from "@/core/platform/sha256";
import type { Block } from "./wire";

/** What the thread needs to know about one message of yours that has not landed. */
export type OutboxEntry = { key: string; text: string };

export type Landing = "landed" | "unseen";

const HEX = "0123456789abcdef";
const blockKeys = new Map<string, string>();

/**
 * The key a block carries for a send: the hex SHA-256 of `remote-send:<requestId>`, which is what your Sylo gives the Mac for the request (device-host `host-send-once`)
 * and the Mac writes on the user block. `remote_send` carries the requestId (the outbox's `key`); the block carries this.
 */
export function blockKeyOf(requestId: string): string {
  const known = blockKeys.get(requestId);
  if (known !== undefined) return known;
  let out = "";
  for (const byte of sha256(new TextEncoder().encode(`remote-send:${requestId}`))) out += HEX[byte >> 4] + HEX[byte & 15];
  if (blockKeys.size > 256) blockKeys.clear();
  blockKeys.set(requestId, out);
  return out;
}

/** Whether the transcript has this message: a block that carries its key. */
export function landing(e: OutboxEntry, keys: ReadonlySet<string>): Landing {
  return keys.has(blockKeyOf(e.key)) ? "landed" : "unseen";
}

/** The keys the held blocks carry. */
export const keysOf = (blocks: readonly Block[]): Set<string> => new Set(blocks.flatMap((b) => (b.key ? [b.key] : [])));

/** How long before a send a block may be stamped and still be its landing: the phone's clock and the Mac's are not quite the same. */
export const LAND_SKEW_MS = 30_000;
/** How long before a send the turn that shows a written send may be stamped (the two clocks are not quite the same). */
const TAKEN_SKEW_MS = 1000;
const PREAMBLE = "Another Claude session sent a message:\n";
const TRAILER = "\n\nThis came from another Claude session";
const ENVELOPE = /^<cross-session-message\b[^>]*>([\s\S]*?)<\/cross-session-message>/;
/** What the program adds after the envelope: its own paragraphs, the last of which begins with the trailer. */
const AFTER_ENVELOPE = /^\s*(?:This came from another\b[\s\S]*)?$/;

/**
 * The words of a user block as the person typed them: out of the envelope or the lead-in the program wraps a message from outside in. Only a block that begins with
 * the lead-in or the envelope is read, and the cut is at the last trailer, so words that quote one are never cut short.
 */
export function wordsOf(text: string): string {
  let t = text.trim();
  if (t.startsWith(PREAMBLE)) {
    t = t.slice(PREAMBLE.length);
    const end = t.lastIndexOf(TRAILER);
    if (end >= 0) t = t.slice(0, end);
    t = t.trim();
  }
  const inside = ENVELOPE.exec(t);
  if (inside && AFTER_ENVELOPE.test(t.slice(inside[0].length))) return (inside[1] ?? "").trim();
  return t.trim();
}

/** The same words, or the same words with the lines the Mac adds after them (the pictures and files that went with them). */
const sameWords = (got: string, want: string): boolean => got === want || got.startsWith(`${want}\n`);

/**
 * The turn that can be a send the computer said it wrote when no key or words matched (a host that framed or cut them): a person's own words block, with no key
 * (a keyed block is some send's own, which would have landed by key), written after the send's first frame left (`sentAfter`), and an answer after it. Never a
 * tool result, a picture, a queued line or a sidechain: those are not this send's words, and landing on one makes the row leave while it is still taken.
 */
function turnAfter(at: number, sentAfter: string, blocks: readonly Block[], used: ReadonlySet<string>): Block | undefined {
  return blocks.find(
    (b) =>
      b.role === "user" &&
      b.kind === "text" &&
      b.sidechain !== true &&
      b.by !== "sylo" &&
      b.from === undefined &&
      b.key === undefined &&
      b.order > sentAfter &&
      // a thread whose history had not loaded when the frame left holds older turns later: those are stamped before the send
      Date.parse(b.ts) >= at - TAKEN_SKEW_MS &&
      !used.has(b.id) &&
      blocks.some((a) => a.role === "assistant" && a.order > b.order),
  );
}

/**
 * The sends of `entries` that have landed in `blocks`, each with the block that landed it: a block carries the send's key, or, where no key came back (a session whose
 * words the Mac could not tag), a user block written since the send holds the same words, or the send was taken and a words block of nobody's key stands after it with an
 * answer after that. Each block lands one send at most, the earliest first.
 */
export function landedSends(
  entries: readonly (OutboxEntry & { at: number; taken?: boolean | undefined; sentAfter?: string | undefined })[],
  blocks: readonly Block[],
): Map<string, string> {
  const byKey = new Map<string, string>();
  for (const b of blocks) if (b.key && !byKey.has(b.key)) byKey.set(b.key, b.id);
  const out = new Map<string, string>();
  const used = new Set<string>();
  const loose = blocks.filter((b) => b.role === "user" && b.key === undefined && b.by !== "sylo" && b.text !== undefined && b.text !== "");
  for (const e of [...entries].sort((a, b) => a.at - b.at)) {
    const keyed = byKey.get(blockKeyOf(e.key));
    if (keyed !== undefined) {
      out.set(e.key, keyed);
      continue;
    }
    const want = e.text.trim();
    const hit =
      want === "" ? undefined : loose.find((b) => !used.has(b.id) && Date.parse(b.ts) >= e.at - LAND_SKEW_MS && sameWords(wordsOf(b.text ?? ""), want));
    if (hit) {
      used.add(hit.id);
      out.set(e.key, hit.id);
      continue;
    }
    // a restored entry (no `sentAfter`) never lands this way: it lands by key or words, as after a reload
    const turn = e.taken === true && e.sentAfter !== undefined ? turnAfter(e.at, e.sentAfter, blocks, used) : undefined;
    if (turn) {
      used.add(turn.id);
      out.set(e.key, turn.id);
    }
  }
  return out;
}

/** How long the computer keeps a send's key (its day): a send it took that no block has landed after this is settled, whatever the thread holds. */
export const SETTLED_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * The sends of `entries` that can no longer land in the blocks held, because the computer took them and the transcript is past them: the held blocks begin after the send
 * (the thread's window moved on, so the block that landed it is an earlier page the person has not scrolled to), or the send is older than the computer keeps its key.
 * The message is in the session's record, drawn in its place when that page loads; a row for it at the bottom would stay for ever.
 */
export function passedSends(
  entries: readonly (OutboxEntry & { at: number; taken?: boolean | undefined })[],
  blocks: readonly Block[],
  hasOlder: boolean,
  now: number,
): Set<string> {
  let first = Number.POSITIVE_INFINITY;
  for (const b of blocks) {
    const at = Date.parse(b.ts);
    if (at < first) first = at;
  }
  const out = new Set<string>();
  for (const e of entries) {
    if (e.taken !== true) continue;
    if (now - e.at > SETTLED_AFTER_MS || (hasOlder && Number.isFinite(first) && first - e.at > LAND_SKEW_MS)) out.add(e.key);
  }
  return out;
}

/** Seconds to wait before asking the Mac again whether it has a message, when it could not be reached the last time (then gives up). */
export const RECHECK_AFTER = [2, 4, 8, 15, 30] as const;

/**
 * How long after a `written` answer the Mac may still be listening for the session's own receipt (a held or declined message) and scanning its transcript for the words.
 * The same numbers as the Mac's (`RECEIPT_WAIT_MS`, `TRANSCRIPT_LAG_MS` in its sessions code), and half a second more for the check to find the final word.
 */
export const RECEIPT_WAIT_MS = 3000;
export const TRANSCRIPT_LAG_MS = 2000;
export const VERIFY_AFTER_MS = RECEIPT_WAIT_MS + TRANSCRIPT_LAG_MS + 500;

/**
 * How many times a send that met no Mac (the link dropped, a relay restarted) is put on the wire again by itself, with the same key, once the Mac answers and
 * says it does not have it. The Mac writes a key once, so this can never double a message; it only spares the person a Retry.
 */
export const AUTO_RESEND = 3;

/** A message kept on the device until the transcript has it, so a force-stop while offline does not lose it. Sealed with the rest of Remote's cache. */
export type StoredSend = {
  key: string;
  text: string;
  /** The ids of the kept attachments that went with it (protocol rule 548). */
  attached?: string[];
  at: number;
  /** The picture or pictures of this message are still going up from this device: nothing of it goes, and nothing typed after it, until they are up (or have failed). */
  uploading?: true;
  /** The Mac refused this send: "Not sent" until Retry (the same key) or Discard; never resent by itself. */
  refused?: boolean;
  resends?: number;
  /** The first frame of this entry left (set, and kept, just before it does): from then on the computer may have it, and an unanswered try is asked about before it is sent again. */
  tried?: true;
  /** Claude holds this message for the session's own approval (a peer message): the person is offered Allow, and the same message goes again under its key once allowed. */
  held?: true;
};

/** Where a new session runs: the target of a thread the computer has not listed yet. The session id is the thread's own. */
export type StartSpec = { hostId: string; folder: string; model?: string | undefined };

/**
 * What a pass sends, in order: the order the words were typed in, one at a time, nothing behind an unconfirmed or refused entry. A held entry waits for Allow and is not in the order.
 * The first message of a new session is no exception: the thread's target decides the frame, never the message's place.
 */
export const passOrder = <T extends Pick<StoredSend, "at" | "refused" | "held">>(pending: readonly T[]): T[] => resendOrder(pending.filter((p) => !p.held));

/**
 * The order unconfirmed sends go on the wire again after the Mac comes back: the order they were sent in, one at a time. A refused send waits for a person (Retry or
 * Discard), and holds everything typed after it, so a later message never reaches the session before an earlier one that has not.
 */
export function resendOrder<T extends { at: number; refused?: boolean }>(pending: readonly T[]): T[] {
  const ordered = [...pending].sort((a, b) => a.at - b.at);
  const refused = ordered.findIndex((p) => p.refused);
  return refused < 0 ? ordered : ordered.slice(0, refused);
}

/**
 * Runs `step` over the items of `next()` strictly one after another, in the order `next` gives them, and, when asked again while running, goes on after the current
 * step rather than alongside it. `next` is read again after every step, so an item added while one is in flight goes in the same pass; an item that has had its step in
 * this pass is not visited again (`keyOf` names it). A step that answers `false` ends the pass: the item is unconfirmed, and nothing behind it goes before it is.
 */
export function serialPasses<T>(next: () => readonly T[], step: (item: T) => Promise<boolean | undefined>, keyOf: (item: T) => string): () => Promise<void> {
  let running = false;
  let again = false;
  return async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        const visited = new Set<string>();
        for (;;) {
          const item = next().find((candidate) => !visited.has(keyOf(candidate)));
          if (item === undefined) break;
          visited.add(keyOf(item));
          let go: boolean | undefined;
          try {
            go = await step(item);
          } catch {
            // a step that threw left its item unconfirmed: nothing behind it goes
            go = false;
          }
          if (go === false) break;
        }
      } while (again);
    } finally {
      running = false;
    }
  };
}

/** Whether a refusal's detail says Claude holds the message for the person's approval: `held` (the word a held delivery is told in) or `held_inbound` (its cause is the program's setting). */
export const isHeld = (detail: string | undefined): boolean => detail === "held" || detail === "held_inbound";

/** What a failed send says under the thread, in words (never a machine's). */
export function sendFailureText(code: string | undefined, hostName?: string, detail?: string): string {
  const host = hostName ?? t`your computer`;
  // the session holds words from outside and nothing where it runs can let them in (an app drives it), or the person there turned them down
  if (code === "not_allowed" && detail === "held")
    return t`That session is run by another app and skips permission prompts, so Claude holds messages sent from here and nothing there can let them in. Send it from the app that runs it.`;
  if (code === "not_allowed" && detail === "declined") return t`That session didn't take the message. Retry, or Delete it.`;
  // a refused start: an older Sylo on the computer is told to update, and nothing else is passed off as that
  if (code === "host_old") return t`Update Sylo on ${host} to start a session from here.`;
  if (code === "invalid_args" && detail === "session") return t`That session couldn't be started. Retry, or Delete it.`;
  switch (code) {
    case "offline":
      return t`${host} is idle, so that message was not sent. Retry, or Delete it.`;
    case "ended":
      return t`That session has ended, so the message was not sent. Retry, or Delete it.`;
    case "needs_permission":
      return t`${host} needs your say-so first. Open Sylo there and allow it.`;
    default:
      return t`Claude couldn't take that message. Retry, or Delete it.`;
  }
}

/** What a send says when its picture did not finish going up (the message is kept with its words and pictures: Retry puts the failed pictures up again and sends them together). */
export const uploadFailureText = () => t`The picture didn't finish sending. Retry, or Delete it.`;

/** The status line of a message that has not reached the Mac because it cannot be reached; it goes by itself when the Mac answers. */
export const WAITING = "Waiting for connection";

const isSpec = (v: unknown): v is StartSpec =>
  !!v && typeof v === "object" && typeof (v as StartSpec).hostId === "string" && typeof (v as StartSpec).folder === "string";

/** A stored outbox's sends read back (the v2 record, or the v1 array), tolerating anything malformed (it is device storage, written by older builds too). */
export function readStoredSends(raw: unknown): StoredSend[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? (raw as { sends?: unknown }).sends : undefined;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => !!s && typeof s === "object" && typeof s.key === "string" && s.key !== "" && typeof s.text === "string" && typeof s.at === "number")
    .map(({ start: _s, started: _d, ...rest }): StoredSend => rest);
}

/** One thread's stored outbox: the target it was made for (until the computer lists the session), whether the computer took any frame of it, and its sends. */
export type StoredRecord = { hostId?: string; session?: string; start?: StartSpec; born?: true; bornAt?: number; sends: StoredSend[] };

/** Reads the v2 record, or lifts the v1 array's `start` and `started` (which sat on the first entry) up to the thread. */
export function readStoredRecord(raw: unknown): StoredRecord {
  const sends = readStoredSends(raw);
  if (Array.isArray(raw)) {
    const first = raw.find((s) => !!s && typeof s === "object" && isSpec((s as { start?: unknown }).start)) as
      | { start: StartSpec; started?: unknown }
      | undefined;
    return { ...(first ? { start: first.start } : null), ...(first?.started === true ? { born: true as const } : null), sends };
  }
  const r = (raw && typeof raw === "object" ? raw : {}) as { hostId?: unknown; session?: unknown; start?: unknown; born?: unknown; bornAt?: unknown };
  return {
    ...(typeof r.hostId === "string" && r.hostId !== "" && typeof r.session === "string" && r.session !== "" ? { hostId: r.hostId, session: r.session } : null),
    ...(isSpec(r.start) ? { start: r.start } : null),
    ...(r.born === true ? { born: true as const } : null),
    ...(typeof r.bornAt === "number" ? { bornAt: r.bornAt } : null),
    sends,
  };
}

/** The sends worth keeping: every one not landed. A refused one stays too (a Retry may be pressed after a relaunch), but is never resent by itself. */
export function storedSends(pending: readonly StoredSend[]): StoredSend[] {
  return pending
    .filter((p) => p.key)
    .map(({ key, text, attached, at, uploading, refused, resends, tried, held }) => ({
      key,
      text,
      at,
      ...(attached?.length ? { attached } : null),
      ...(uploading ? { uploading: true as const } : null),
      ...(refused ? { refused: true } : null),
      ...(resends ? { resends } : null),
      ...(tried ? { tried: true as const } : null),
      ...(held ? { held: true as const } : null),
    }));
}
