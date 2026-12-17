// Helpers for the people routes' tests (backend API rules 178 to 185): people with an account and a listed device, their app requests, and the
// review page's requests, signed with its key and naming the zero account. Every account here is a fake head's id: no real person's.
import { randomBytes } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { bearer, devSignIn, json, type RawAnswer, type RawRequest, type SignedIn, type TestBackend } from "./backend.ts";
import { appWrite, deviceId, enroll, type ServiceInit, serviceRequest } from "./fake-requests.ts";

/** A signed-in dev user with an account whose genesis lists one device. */
export interface Person extends SignedIn {
  readonly name: string;
  readonly device: string;
  readonly account: Uint8Array;
  /** The account id as a path or body carries it: b64u of 32 bytes. */
  readonly id: string;
}

let devices = 0;

/** Signs `name` in and stores a genesis listing a device of its own. */
export async function person(backend: TestBackend, name: string): Promise<Person> {
  const signed = await devSignIn(backend, name);
  devices += 1;
  const device = deviceId(devices % 250);
  const account = await enroll(backend, signed, [device], name);
  return { ...signed, name, device, account, id: encodeBase64url(account) };
}

/** The person with a backend token renewed now: a test that moves the clock past a token's 15 minutes renews it. */
export async function renewed(backend: TestBackend, who: Person): Promise<Person> {
  const answer = await backend.send(json("POST", "/auth/token", { session: who.session }));
  return { ...who, token: String(answer.json?.backendToken) };
}

/** An app read, with the person's token. */
export function read(backend: TestBackend, who: Person, target: string): Promise<RawAnswer> {
  return backend.send({ method: "GET", target, headers: [bearer(who.token)] });
}

/** An app write by the person's listed device, with its request proof. */
export function write(backend: TestBackend, who: Person, method: string, target: string, body?: unknown): Promise<RawAnswer> {
  const request: RawRequest = body === undefined ? { method, target } : json(method, target, body);
  return backend.send(appWrite(backend, who.token, who.device, request));
}

/** A report to the team, which takes no request proof (rule 113). */
export function report(backend: TestBackend, who: Person, body: unknown): Promise<RawAnswer> {
  return backend.send(json("POST", "/v1/feedback", body, [bearer(who.token)]));
}

/** A person report about `about`'s account: the target `person`, and the reason and note given. */
export function personReport(about: Person | string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "person", target: "person", reason: "harassment", account: typeof about === "string" ? about : about.id, ...extra };
}

/** The account a review request names (rule 180): 32 zero bytes, which is no account. */
export const NO_ACCOUNT = new Uint8Array(32);

/** A review request, signed with the review page's key `review` unless `init` names another. */
export function review(backend: TestBackend, method: string, target: string, body?: unknown, init: Partial<ServiceInit> = {}): Promise<RawAnswer> {
  return backend.send(
    serviceRequest(backend, { method, target, account: NO_ACCOUNT, key: "review", ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...init }),
  );
}

/** The reviewer `get_evidence`'s query names in the tests (rule 208): b64u of the address's UTF-8. */
export const READER = encodeBase64url(new TextEncoder().encode("reviewer@example.com"));

/** A reviewer's action on a report, by the reviewer the access check named. */
export function act(backend: TestBackend, reportId: string, action: string, reason = "harassment", extra: Record<string, unknown> = {}): Promise<RawAnswer> {
  return review(backend, "POST", `/v1/ops/reports/${reportId}/review`, { action, reason, reviewer: "reviewer@example.com", ...extra });
}

/** A report as `list_reports` answers it (rule 181). */
export interface ListedReport {
  readonly id: string;
  readonly entries: readonly { readonly target: string; readonly reason: string; readonly note?: string; readonly at: number }[];
  readonly escalated?: { readonly reviewer: string; readonly at: number };
}

/** The reports a `list_reports` answer holds. */
export function reportsOf(answer: RawAnswer): readonly ListedReport[] {
  return (answer.json?.reports ?? []) as readonly ListedReport[];
}

/**
 * Gives `who`'s account a line (rule 209), as a stored first statement would: the invite routes refuse an account with none from 1.76
 * (`line_required`). The bytes are no real statement: nothing here reads them but `get_person`, which serves them as they are.
 */
export async function giveLine(backend: TestBackend, who: Pick<Person, "user">): Promise<Uint8Array> {
  const statement = new Uint8Array(randomBytes(64));
  await backend.pool.query("INSERT INTO api.peer_lines (user_id, gen, n, id, statement, stored) VALUES ($1, 0, 0, $2, $3, $4)", [
    who.user,
    new Uint8Array(randomBytes(32)),
    statement,
    backend.clock.now,
  ]);
  return statement;
}

/** The rows a table holds for a user. */
export async function rowsOf(backend: TestBackend, table: string, user: string): Promise<number> {
  const { rows } = await backend.pool.query(`SELECT count(*)::int AS n FROM api.${table} WHERE user_id = $1`, [user]);
  return Number(rows[0]?.n ?? 0);
}
