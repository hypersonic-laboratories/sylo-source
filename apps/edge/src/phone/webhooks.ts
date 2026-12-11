// The line's webhooks: what happens on a call (answered, a machine, the stream stopped, the hang-up), posted by Telnyx to `/phone/events`.
// Each one is checked before anything reads it, in this order, and refused with a plain 401 otherwise:
// 1. Its Ed25519 signature, made by Telnyx over `<telnyx-timestamp>|<raw body>` and checked with its public key (`TELNYX_PUBLIC_KEY`).
// 2. Its timestamp, within five minutes of our clock either way, so a captured webhook can't be replayed later.
// Then it is routed by its routing tag (`client_state`, MACed by us: `client-state.ts`). A signed event without a tag of ours, such as a
// call to one of our numbers, is acknowledged and goes nowhere: answering anything but 200 would only make Telnyx send it again.
//
// Telnyx may send an event twice, late or out of order; the desk that takes it dedupes by the event's id. Nothing of an event is logged but
// its type and the outcome code: its payload holds numbers.

import { type CallTarget, readClientState } from "./client-state.ts";

/** How far a webhook's timestamp may be from our clock, seconds: the replay window Telnyx's own libraries use. */
export const WEBHOOK_WINDOW_SECONDS = 300;
/** The largest webhook body read: a call's events are a few kilobytes; a conversation's history update is the largest. */
export const WEBHOOK_MAX_BYTES = 256 * 1024;

export const SIGNATURE_HEADER = "telnyx-signature-ed25519";
export const TIMESTAMP_HEADER = "telnyx-timestamp";

/** A checked event, routed to its call. */
export interface PhoneEvent {
  /** Telnyx's id for the event: the same on every delivery of it. */
  readonly id: string;
  /** `call.answered`, `call.hangup`, `streaming.stopped`, `call.machine.premium.detection.ended`... */
  readonly type: string;
  readonly occurredAt?: string;
  readonly callControlId: string;
  readonly target: CallTarget;
  /** The event's payload as Telnyx sent it; holds numbers, so never logged. */
  readonly payload: Readonly<Record<string, unknown>>;
}

export type SignatureVerdict = "ok" | "unsigned" | "stale" | "forged";

function decodeBase64(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) {
    return undefined;
  }
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/**
 * Checks a webhook's signature and timestamp against its raw body, as received: never a re-serialized one. The timestamp is checked after the
 * signature, so a forger learns nothing from which of the two failed.
 */
export async function verifyWebhook(publicKey: Uint8Array, headers: Headers, body: string, now: number): Promise<SignatureVerdict> {
  const timestamp = headers.get(TIMESTAMP_HEADER) ?? "";
  const signature = decodeBase64(headers.get(SIGNATURE_HEADER) ?? "");
  if (!/^[1-9]\d{0,11}$/u.test(timestamp) || signature?.length !== 64) {
    return "unsigned";
  }
  const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${timestamp}|${body}`);
  if (!(await crypto.subtle.verify({ name: "Ed25519" }, key, signature, signed))) {
    return "forged";
  }
  return Math.abs(Math.floor(now / 1000) - Number(timestamp)) > WEBHOOK_WINDOW_SECONDS ? "stale" : "ok";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A Call Control webhook's envelope: `{data: {record_type: "event", id, event_type, occurred_at, payload}, meta}`. */
export interface Envelope {
  readonly id: string;
  readonly type: string;
  readonly occurredAt?: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Reads the envelope of a signed body, or undefined when it isn't one. */
export function readEnvelope(body: string): Envelope | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const data = isRecord(parsed) ? parsed.data : undefined;
  if (!isRecord(data) || typeof data.id !== "string" || typeof data.event_type !== "string" || !isRecord(data.payload)) {
    return undefined;
  }
  if (data.id.length > 128 || !/^[a-z0-9_.]{1,96}$/u.test(data.event_type)) {
    return undefined;
  }
  const occurredAt = typeof data.occurred_at === "string" ? data.occurred_at : undefined;
  return { id: data.id, type: data.event_type, ...(occurredAt === undefined ? {} : { occurredAt }), payload: data.payload };
}

/** Why a webhook went nowhere or was refused: content-free, for the log line. */
export type EventOutcome = "routed" | "untagged" | "unreadable" | SignatureVerdict;

/** A checked, readable event with a tag of ours, or why not. */
export async function readPhoneEvent(
  keys: { readonly publicKey: Uint8Array; readonly tokenKey: Uint8Array },
  headers: Headers,
  body: string,
  now: number,
): Promise<{ readonly event: PhoneEvent } | { readonly outcome: Exclude<EventOutcome, "routed"> }> {
  const verdict = await verifyWebhook(keys.publicKey, headers, body, now);
  if (verdict !== "ok") {
    return { outcome: verdict };
  }
  const envelope = readEnvelope(body);
  if (envelope === undefined) {
    return { outcome: "unreadable" };
  }
  const callControlId = envelope.payload.call_control_id;
  const target = await readClientState(keys.tokenKey, envelope.payload.client_state);
  if (target === undefined || typeof callControlId !== "string" || callControlId === "" || callControlId.length > 256) {
    return { outcome: "untagged" };
  }
  return { event: { ...envelope, callControlId, target } };
}
