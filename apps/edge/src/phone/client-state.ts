// How the line's events find their call, and how the media stream proves it is the one we asked for. Both are MACs under `CALL_TOKEN_KEY`,
// each under a label of its own so one can never stand in for the other or for a per-call token.
//
// The routing tag is Telnyx's `client_state`: set on the dial and every command, echoed in every webhook. It is `s1.<call>.<slot>.<mac>` in
// base64 (Telnyx takes only base64 there): the call's id, the account slot that routes to the person's Sylo, and an HMAC-SHA-256 over both.
// A webhook is routed only by a tag whose MAC checks, after its signature has: a tag copied from another call routes only to that call.
//
// The stream secret is the last part of the media stream's address, `/phone/media/<call>/<secret>`: an HMAC over the call's id, so the edge
// checks it with no state and refuses a wrong one before anything is reached. The call's `PhoneCall` derives the same secret when it asks the
// line to start the stream.
//
// The listen secret is the last part of the address listen-in's media server connects to for the call's audio,
// `/phone/listen/<call>/<feed>/<secret>`: an HMAC over the call's id and the feed's id, a random id each time `PhoneCall` opens a feed, so a
// feed it closed can't be reached again with its old address.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** A call as the line's events and turns name it: our call id and the slot of the person's Sylo. */
export interface CallTarget {
  readonly call: string;
  readonly slot: string;
}

const STATE_VERSION = "s1";
const STATE_LABEL = "sylo/call-state/v1";
const STREAM_LABEL = "sylo/call-stream/v1";
const LISTEN_LABEL = "sylo/call-listen/v1";
/** A listen-in feed's id: base64url of 16 random bytes. */
const FEED_ID = /^[A-Za-z0-9_-]{22}$/u;
/** As the per-call token takes them: a call id is base64url of 16 to 64 characters, a slot base64url of 1 to 128. */
const CALL_ID = /^[A-Za-z0-9_-]{16,64}$/u;
const SLOT = /^[A-Za-z0-9_-]{1,128}$/u;
/** The longest routing tag read: its base64 of the longest call id and slot and a MAC is under 400 characters. */
const STATE_MAX = 512;

function hmacKey(key: Uint8Array, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

const encoder = new TextEncoder();

async function mac(key: Uint8Array, text: string): Promise<string> {
  return encodeBase64url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(key, "sign"), encoder.encode(text))));
}

/** Web Crypto compares a MAC in constant time; a malformed one is simply not it. */
async function macMatches(key: Uint8Array, text: string, presented: string): Promise<boolean> {
  const bytes = decodeBase64url(presented);
  return bytes?.length === 32 && (await crypto.subtle.verify("HMAC", await hmacKey(key, "verify"), bytes, encoder.encode(text)));
}

/** Whether a call id has the shape ours have. */
export function isCallId(value: string): boolean {
  return CALL_ID.test(value);
}

/** The routing tag for a call, as Telnyx's `client_state` takes it. Throws on an id or slot of the wrong shape: a bug, not an input. */
export async function mintClientState(key: Uint8Array, target: CallTarget): Promise<string> {
  if (!CALL_ID.test(target.call) || !SLOT.test(target.slot)) {
    throw new Error("a routing tag needs a call id and a slot of the right shape");
  }
  const tag = await mac(key, `${STATE_LABEL}\n${target.call}\n${target.slot}`);
  return btoa(`${STATE_VERSION}.${target.call}.${target.slot}.${tag}`);
}

/** The call a routing tag names, or undefined for anything that isn't one of ours with a MAC that checks. */
export async function readClientState(key: Uint8Array, value: unknown): Promise<CallTarget | undefined> {
  if (typeof value !== "string" || value.length === 0 || value.length > STATE_MAX || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) {
    return undefined;
  }
  let text: string;
  try {
    text = atob(value);
  } catch {
    return undefined;
  }
  const parts = text.split(".");
  const [version, call = "", slot = "", tag = ""] = parts;
  if (parts.length !== 4 || version !== STATE_VERSION || !CALL_ID.test(call) || !SLOT.test(slot)) {
    return undefined;
  }
  return (await macMatches(key, `${STATE_LABEL}\n${call}\n${slot}`, tag)) ? { call, slot } : undefined;
}

/** The secret in a call's media stream address. */
export function streamSecret(key: Uint8Array, call: string): Promise<string> {
  if (!CALL_ID.test(call)) {
    throw new Error("a stream secret needs a call id of the right shape");
  }
  return mac(key, `${STREAM_LABEL}\n${call}`);
}

/** Whether a media stream's address carries its call's secret. */
export function checkStreamSecret(key: Uint8Array, call: string, secret: string): Promise<boolean> {
  return CALL_ID.test(call) ? macMatches(key, `${STREAM_LABEL}\n${call}`, secret) : Promise.resolve(false);
}

/** Whether a listen-in feed's id has the shape `PhoneCall` makes. */
export function isFeedId(value: string): boolean {
  return FEED_ID.test(value);
}

/** The secret in the address listen-in's media server reaches a call's feed at. Throws on an id of the wrong shape: a bug, not an input. */
export async function listenSecret(key: Uint8Array, call: string, feed: string): Promise<string> {
  if (!(CALL_ID.test(call) && FEED_ID.test(feed))) {
    throw new Error("a listen secret needs a call id and a feed id of the right shape");
  }
  return mac(key, `${LISTEN_LABEL}\n${call}\n${feed}`);
}

/** Whether a listen-in address carries its call's and feed's secret. */
export function checkListenSecret(key: Uint8Array, call: string, feed: string, secret: string): Promise<boolean> {
  return CALL_ID.test(call) && FEED_ID.test(feed) ? macMatches(key, `${LISTEN_LABEL}\n${call}\n${feed}`, secret) : Promise.resolve(false);
}
