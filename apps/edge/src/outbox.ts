// The outbox's way to the backend: the records your Sylo sealed, and the deletes of those an erasure or a note's removal took back, go as
// changesets (backend API spec, rules 37 to 40), one at a time, each kept with its idempotency key and body until the backend answers it, so
// a retry sends the same bytes and never applies a change twice (rule 16). A note's change is never dropped by a refusal: a removal or a
// correction that didn't reach the backend would leave it the words the person took back, and so is a page's: a page cut when a note was
// forgotten, or removed, that didn't reach it would leave it the same words. Nor is a change of the person's setting for what
// your Sylo keeps, nor of their brief: one that didn't reach the backend would come back undone if this storage were lost, a removed line's
// words with it. Nor is an erasure's: the delete of a
// message it took out that didn't reach the backend would leave it the erased words, and without the erasure's own record a storage lost
// and read back would hold the erased thread again. And a changeset that carries a note's words is
// not sent again as it was once the person corrected or removed that note (or a page it carries changed): its body is made again under the
// same key, holding the note or the page as it is now, so the backend applies one body or the other and the words taken back are not posted
// after they were. Nor is one that carries a
// message whose thread was erased since: its body is made again under the same key without that message, and the message's delete follows.
// A changeset holds one lane's records alone, those the intent it is posted under names (rule 62): the conversation and `core` under the session's, `files` under one that
// names it. Each lane keeps its own order and its own changeset, so one that waits for its intent, or that the backend holds, holds up no other.
import { MAX_CHANGESET_BYTES } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type Log, logEvent } from "./log.ts";
import { changesetBody, type Outbox, type OutboxBatch, type OutboxLane, type Refused, SealedStoreLocked } from "./sealed-store.ts";
import type { BackendAnswer, Conflict } from "./sylo-backend.ts";
import { SealedOpenFailed } from "./sylo-keys.ts";

/** The most changes one changeset carries (rule 37). */
const MAX_CHANGES = 100;
/** The most changesets one call sends before it yields; the awake timer's next tick sends the rest. */
const MAX_BATCHES = 20;

/**
 * Refusals that say nothing about the changeset itself: the intent or the request's signature, the network, the backend or a home's drive. It waits,
 * as it was, for the next try under a live session. Any other refusal is for good: it drops the changeset's changes, since retrying would be
 * refused the same way, all but a note's, the setting's, the brief's and an erasure's, which are made again and sent apart (`Outbox.refuse`).
 * `wrong_epoch` drops nothing: what waited past a turn is sealed again, or waits while the turn isn't known here.
 * `quota_exceeded` is not retried in place, which would hold every later change behind one, and is not for good either: nothing is dropped for storage. What
 * fills the Drive is parked and offered again when room may have returned; what is living goes again at once (`Outbox.refuse`).
 */
const RETRIED: readonly string[] = Object.freeze([
  "unreachable",
  "unreadable",
  "internal",
  "unavailable",
  "unauthenticated",
  "service_auth_malformed",
  "unknown_service_key",
  "bad_signature",
  "stale_request",
  "replayed_request",
  "unknown_account",
  "no_bundle",
  "intent_required",
  "unknown_intent",
  "intent_refused",
  "activation_required",
  "activation_refused",
  "disk_full",
]);

export type PostChangeset = (body: Uint8Array) => Promise<BackendAnswer<unknown>>;

/** What a send left of its lane: nothing waiting, a changeset held for a later try, or more waiting than one call may send. */
export type OutboxOutcome = "drained" | "held" | "more";

/**
 * Sends what waits in one lane of the outbox, the changeset made earlier first, with `post` under an intent that names the lane's scopes. Returns once it's empty, a refusal says try later, or it has sent enough.
 * What waits for a time of its own (`Outbox.due`) is no part of that: it goes when `now` has reached it. `log` takes its events: Workers Logs and your Sylo's record (client protocol, rule 166).
 */
export async function sendOutbox(
  outbox: Outbox,
  post: PostChangeset,
  log: Log = logEvent,
  lane: OutboxLane = "session",
  now: number = Date.now(),
): Promise<OutboxOutcome> {
  for (let sent = 0; sent < MAX_BATCHES; sent++) {
    const batch = outbox.batch(lane) ?? makeBatch(outbox, lane, now);
    if (batch === undefined) {
      return "drained";
    }
    if (!taken(outbox, batch, await post(batch.body), log, now)) {
      return "held";
    }
  }
  return outbox.pending(lane) === 0 ? "drained" : "more";
}

/** Takes the backend's answer to a changeset. False when the changeset, or a change of it, waits for a later try. */
function taken(outbox: Outbox, batch: OutboxBatch, answer: BackendAnswer<unknown>, log: Log, now: number): boolean {
  // A note this changeset carries was corrected, removed or put back while this body was out, or a message it carried was erased: the body
  // kept now holds the note as it is, and no such message, under the same key, and the answer is to the body before.
  const remade = outbox.remade(batch);
  if (answer.ok && !remade) {
    outbox.settle(batch.id);
    log("outbox.sent", { changes: batch.changes.length });
    return true;
  }
  // The body before was applied, now or at a try whose answer never came (`id_reused` says so of a body made again: rule 39, step 1), so
  // the backend holds what each note changed since held then, and each message erased since, and takes no other body under this key: those
  // notes are written again, and those messages' deletes are already queued behind.
  if (answer.ok || (answer.code === "id_reused" && outbox.retaken(batch.id))) {
    return overtaken(outbox, batch, log);
  }
  // The backend couldn't write a removal or a correction in the person's Unlock Log (rule 39, step 7), which it does before either applies:
  // a note's waits for it, and so do a change of the setting for what your Sylo keeps or of the brief, and an erasure's deletes, with the
  // changeset each is in.
  if (RETRIED.includes(answer.code) || (answer.code === "log_unavailable" && outbox.holdsKept(batch.id))) {
    log("outbox.held", { code: answer.code, changes: batch.changes.length });
    return false;
  }
  // The body before was refused, applying nothing: the one made since goes next, and is answered for itself.
  if (remade) {
    return true;
  }
  const refused = refuse(outbox, batch, answer, log, now);
  // No key to seal a note, the setting or an erasure again, or a change sent apart refused again: nothing was dropped, and trying on now would
  // only repeat the refusal.
  if (refused === undefined || refused.again) {
    log("outbox.held", { code: refused === undefined ? "no_keys" : answer.code, changes: batch.changes.length });
    return false;
  }
  return true;
}

/**
 * Takes a changeset the backend applied with a body from before a note in it changed or a message in it was erased: its other changes are
 * done, each such note is queued again as it is now, and an erasure's record that took an erased message's place waits again. False, the
 * changeset staying as it is, when no key that seals a note again is held: its next try is answered `id_reused`, and comes back here.
 */
function overtaken(outbox: Outbox, batch: OutboxBatch, log: Log): boolean {
  try {
    const { kept } = outbox.overtaken(batch.id);
    log("outbox.sent", { changes: batch.changes.length, resent: kept });
    return true;
  } catch (error) {
    if (error instanceof SealedStoreLocked || error instanceof SealedOpenFailed) {
      log("outbox.held", { code: "no_keys", changes: batch.changes.length });
      return false;
    }
    throw error;
  }
}

/**
 * Takes a refusal that is about the changeset: a version conflict for the changes it names, or one for good. Undefined when a change that is
 * never dropped needed sealing again and no key that seals or opens it is held: the changeset then stays as it was. A changeset of nothing
 * but erased messages' deletes set apart, refused for the day's cap of Unlock Log entries (`quota_exceeded`) or for the intent
 * (`not_in_intent`), is let go whole: its deletes go together again at the next try, where any other refusal sends each alone.
 */
function refuse(
  outbox: Outbox,
  batch: OutboxBatch,
  answer: { readonly code: string; readonly conflicts?: readonly Conflict[] },
  log: Log,
  now: number,
): Refused | undefined {
  try {
    const conflicted = answer.code === "version_conflict" ? dropConflicts(outbox, batch, answer.conflicts ?? [], log, now) : undefined;
    if (conflicted !== undefined) {
      return conflicted;
    }
    // With the refusal's code: for the two that are about no delete of a changeset that only deletes, its deletes stay together.
    const refused = outbox.refuse(batch.id, answer.code);
    // Counts only. A refusal for room parks and drops nothing of what fills the Drive; one for another reason drops as it always did.
    if (refused.parked !== undefined && refused.parked > 0) {
      log("outbox.parked", { code: answer.code, parked: refused.parked, kept: refused.kept });
    }
    if (refused.parked === undefined || refused.dropped > 0) {
      log("outbox.dropped", { code: answer.code, changes: refused.dropped, kept: refused.kept });
    }
    return refused;
  } catch (error) {
    if (error instanceof SealedStoreLocked || error instanceof SealedOpenFailed) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Only the changes that conflict leave the outbox, and the rest go again in a new changeset, so one change can't take the others with it. A
 * delete conflicts when its record holds no envelope, never written (the put it follows was dropped) or deleted already, so nothing is left
 * for it to delete; a put, when the record has moved on without it (rule 38). A note's conflicting change is sealed again under the version
 * the backend's follows and sent again (`resent`), so the backend ends holding what the note is now; the setting's and an erasure's record
 * are too, and so is a desk's put where the desk makes it again; any delete whose version didn't follow is made again under the version that
 * does. Undefined when the answer names no change of the changeset.
 */
function dropConflicts(outbox: Outbox, batch: OutboxBatch, conflicts: readonly Conflict[], log: Log, now: number): Refused | undefined {
  const conflicted: { readonly change: number; readonly version: number }[] = [];
  for (const { index, version } of conflicts) {
    const change = batch.changes[index];
    if (change === undefined) {
      return undefined;
    }
    conflicted.push({ change, version });
  }
  if (conflicted.length === 0) {
    return undefined;
  }
  const refused = outbox.conflicted(batch.id, conflicted, now);
  log("outbox.conflicted", { changes: conflicted.length, kept: batch.changes.length - conflicted.length, resent: refused.kept });
  return refused;
}

/** A new changeset of the lane's oldest changes, kept with its key before it is first sent; undefined when nothing waits. */
function makeBatch(outbox: Outbox, lane: OutboxLane, now: number): OutboxBatch | undefined {
  // Base64url makes each envelope a third larger, and the route's body limit is 6 MiB: 4 MiB of envelopes fits with room for the rest.
  const changes = outbox.next(MAX_CHANGES, MAX_CHANGESET_BYTES, lane, now);
  if (changes.length === 0) {
    return undefined;
  }
  const id = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
  const body = changesetBody(id, changes);
  const ids = changes.map((change) => change.id);
  outbox.hold(id, body, ids);
  return { id, body, changes: ids };
}
