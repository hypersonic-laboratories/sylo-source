// The Locked folder's password in the per-person object (docs/specs/key-release/v1.md, rules 73 to 75): what it keeps for each lock, how a try is counted and answered, and how a
// signed enrolment sets, changes or removes it. Everything here runs inside one request of the object, with no step that waits between reading a row and writing it.
import type { KeyRelease } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { LOCK_PW_LIMITS, type LockPwBody, type LockPwSetBody } from "@sylo/protocol/keyrelease/binding";
import { logEvent } from "./log.ts";

/** The object's tables for the password: one row per lock (rule 73), and the requests seen lately. */
export const LOCK_PW_SCHEMA = [
  // `verifier` is `H(t)`, which tells a right try from a wrong one and, without the Worker's key, tests no guess; `seq` the last enrolment taken (a statement is used once); `fails` the wrong
  // tries since the last right one, `wait_until` when the next try may be made, `off` set after the last.
  "CREATE TABLE IF NOT EXISTS lockpw (lock BLOB PRIMARY KEY, kid BLOB NOT NULL, gen INTEGER NOT NULL, verifier BLOB, seq INTEGER NOT NULL, " +
    "fails INTEGER NOT NULL, wait_until INTEGER NOT NULL, off INTEGER NOT NULL)",
  // The hash of each request tried within its freshness, so one captured from a right try can't be sent again to start the count over.
  "CREATE TABLE IF NOT EXISTS lockpw_seen (id BLOB PRIMARY KEY, at INTEGER NOT NULL)",
] as const;

/** How far a request's own time may be from the object's clock: a request older than this, or from this far ahead, is `stale` and counts for nothing (rule 74). */
export const LOCK_PW_FRESH_MS = 300_000;

interface Row {
  readonly kid: Uint8Array;
  readonly generation: number;
  readonly verifier: Uint8Array | undefined;
  readonly seq: number;
  readonly fails: number;
  readonly waitUntil: number;
  readonly off: boolean;
}

function bytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new Error("a stored value that isn't bytes");
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);

function rowOf(sql: SqlStorage, lock: Uint8Array): Row | undefined {
  const [row] = [...sql.exec("SELECT kid, gen, verifier, seq, fails, wait_until, off FROM lockpw WHERE lock = ?", lock)];
  return row === undefined
    ? undefined
    : {
        kid: bytes(row.kid),
        generation: Number(row.gen),
        verifier: row.verifier === null ? undefined : bytes(row.verifier),
        seq: Number(row.seq),
        fails: Number(row.fails),
        waitUntil: Number(row.wait_until),
        off: Number(row.off) === 1,
      };
}

/** The number the next enrolment for a lock carries (rule 75): the one after the last it took, kept across a change of the lock's key id. */
export function nextSeq(sql: SqlStorage, lock: Uint8Array): number {
  return (rowOf(sql, lock)?.seq ?? 0) + 1;
}

/** Whether the lock has a password the Worker will test, the number the next statement carries, its generation, whether it is off, and any wait (rule 75). */
export function lockPwState(sql: SqlStorage, lock: Uint8Array, kid: Uint8Array, now: number): Record<string, unknown> {
  const row = rowOf(sql, lock);
  const set = row?.verifier !== undefined && same(row.kid, kid);
  const seconds = row === undefined ? 0 : Math.ceil(Math.max(0, row.waitUntil - now) / 1000);
  return {
    set,
    seq: nextSeq(sql, lock),
    off: set && row?.off === true,
    ...(set && row !== undefined ? { generation: row.generation } : {}),
    ...(seconds > 0 ? { seconds } : {}),
  };
}

/** The wait the count of wrong tries brings, in milliseconds (rule 74): none for the first four, a minute from the fifth, an hour from the tenth. */
function waitAfter(fails: number): number {
  if (fails >= LOCK_PW_LIMITS.secondWait) {
    return LOCK_PW_LIMITS.secondWaitMs;
  }
  return fails >= LOCK_PW_LIMITS.firstWait ? LOCK_PW_LIMITS.firstWaitMs : 0;
}

/** What a try came to: an answer to the binding's caller, or why there is none. */
export type TryDone = { readonly kind: "answer"; readonly body: Record<string, unknown> } | { readonly kind: "unavailable" } | { readonly kind: "invalid" };

const said = (outcome: string, body: Record<string, unknown>, fails?: number): TryDone => {
  logEvent("keyrelease.lock_pw", { outcome, fails });
  return { kind: "answer", body: { outcome, ...body } };
};

/** Whether a request is fresh and not seen: then it is noted as seen, and nothing is counted yet. Rows older than twice the freshness are dropped first. */
function takeFresh(sql: SqlStorage, seen: { readonly at: number; readonly id: Uint8Array }, now: number): boolean {
  sql.exec("DELETE FROM lockpw_seen WHERE at < ?", now - 2 * LOCK_PW_FRESH_MS);
  const [again] = [...sql.exec("SELECT 1 FROM lockpw_seen WHERE id = ?", seen.id)];
  if (Math.abs(now - seen.at) > LOCK_PW_FRESH_MS || again !== undefined) {
    return false;
  }
  sql.exec("INSERT INTO lockpw_seen (id, at) VALUES (?, ?)", seen.id, now);
  return true;
}

/**
 * One try at the password (rule 74). A lock with no password, a password that is off and a wait still running are answered with nothing computed and nothing counted. A request whose own
 * time is out of its freshness, or that was seen already, is `stale` and counts for nothing either way: it neither spends a try nor starts the count over. Every other try is counted, with
 * the wait that count brings, before anything is worked out; one that does not open at all is `invalid` and counts for nothing.
 */
export function tryPassword(
  sql: SqlStorage,
  generations: ReadonlyMap<number, KeyRelease> | undefined,
  account: Uint8Array | undefined,
  body: LockPwBody,
  now: number,
): TryDone {
  const row = rowOf(sql, body.lock);
  if (account === undefined || row?.verifier === undefined || !same(row.kid, body.kid)) {
    return said("not_set", {});
  }
  if (row.off) {
    return said("off", {});
  }
  if (now < row.waitUntil) {
    return said("wait", { seconds: Math.ceil((row.waitUntil - now) / 1000) });
  }
  const worker = generations?.get(row.generation);
  if (worker === undefined) {
    return { kind: "unavailable" };
  }
  if (row.generation !== body.generation) {
    return { kind: "invalid" };
  }
  const lock = { account, lock: body.lock, kid: body.kid, request: body.request };
  const seen = worker.lockPwPeek(lock);
  // a request that does not open far enough was sealed by no one who holds the public key: it spends no try, or a relay's garbage could turn the password off
  if (!seen.ok) {
    return { kind: "invalid" };
  }
  if (!takeFresh(sql, seen, now)) {
    return said("stale", {});
  }
  const fails = row.fails + 1;
  const off = fails >= LOCK_PW_LIMITS.off;
  const waitUntil = now + waitAfter(fails);
  sql.exec("UPDATE lockpw SET fails = ?, wait_until = ?, off = ? WHERE lock = ?", fails, waitUntil, off ? 1 : 0, body.lock);
  const tried = worker.lockPwAttempt({ ...lock, verifier: row.verifier });
  if (tried.ok && tried.matched && tried.answer !== undefined) {
    sql.exec("UPDATE lockpw SET fails = 0, wait_until = 0, off = 0 WHERE lock = ?", body.lock);
    return said("ok", { answer: encodeBase64url(tried.answer) });
  }
  if (off) {
    return said("off", {}, fails);
  }
  return said("wrong", { left: LOCK_PW_LIMITS.off - fails, ...(waitUntil > now ? { seconds: Math.ceil((waitUntil - now) / 1000) } : {}) }, fails);
}

/**
 * Takes a statement the chain verified (rule 75): the generation it names is the one the request names, a set names this very request by its hash, and the object makes `t`, keeps
 * `H(t)` with the count at nought and the password on, and gives the answer for the device to wrap the lock's secret with; a removal keeps no verifier. Either way the enrolment's
 * number is taken, so the statement is used once.
 */
export function enrolPassword(
  sql: SqlStorage,
  worker: KeyRelease,
  account: Uint8Array,
  body: LockPwSetBody,
  verified: { readonly op: "set" | "remove"; readonly generation: number; readonly request?: Uint8Array },
  requested: Uint8Array | undefined,
): { readonly ok: true; readonly answer?: string } | { readonly ok: false; readonly detail: string } {
  if (verified.generation !== body.generation) {
    return { ok: false, detail: "wrong_item" };
  }
  const seq = nextSeq(sql, body.lock);
  const keep = "INSERT OR REPLACE INTO lockpw (lock, kid, gen, verifier, seq, fails, wait_until, off) VALUES (?, ?, ?, ?, ?, 0, 0, 0)";
  if (verified.op === "remove") {
    if (body.request !== undefined) {
      return { ok: false, detail: "invalid_object" };
    }
    sql.exec(keep, body.lock, body.kid, body.generation, null, seq);
    logEvent("keyrelease.lock_pw", { outcome: "removed" });
    return { ok: true };
  }
  if (body.request === undefined || requested === undefined || verified.request === undefined || !same(requested, verified.request)) {
    return { ok: false, detail: "wrong_item" };
  }
  const enrolled = worker.lockPwEnrol({ account, lock: body.lock, kid: body.kid, request: body.request });
  if (!enrolled.ok) {
    return { ok: false, detail: enrolled.code };
  }
  sql.exec(keep, body.lock, body.kid, body.generation, enrolled.verifier, seq);
  logEvent("keyrelease.lock_pw", { outcome: "set" });
  return { ok: true, answer: encodeBase64url(enrolled.answer) };
}
