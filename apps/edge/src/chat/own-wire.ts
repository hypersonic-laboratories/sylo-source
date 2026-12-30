// The routes a device asks its person's own object about their chats, as the Worker and the object both read them (docs/specs/chats/v1.md, rule 37).

import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHATS_PROOF_HEADER, OWN_CHATS_PATH_PREFIX, type OwnChatRefusal, type OwnChatRefused, ownChatRefusals } from "@sylo/protocol/chat";
import { chatAnswer } from "./chat-wire.ts";

/** What a request asks of the own object; logs name it, and never the account. */
export type OwnChatRouteName = "pass" | "list" | "set" | "live";

const METHODS: Readonly<Record<OwnChatRouteName, string>> = Object.freeze({ pass: "POST", list: "GET", set: "POST", live: "GET" });
/** A request proof's longest form in its header (the backend API spec, rule 85): 2048 bytes. */
const PROOF = /^[A-Za-z0-9_-]{1,2731}$/;

export function isOwnChatRoute(pathname: string): boolean {
  return pathname.startsWith(OWN_CHATS_PATH_PREFIX);
}

/** The account and the route a request names, or nothing for any other path or method. */
export function ownChatRouteOf(method: string, pathname: string): { readonly account: string; readonly route: OwnChatRouteName } | undefined {
  const [account = "", part = "", ...rest] = isOwnChatRoute(pathname) ? pathname.slice(OWN_CHATS_PATH_PREFIX.length).split("/") : [];
  const named = rest.length === 0 && decodeBase64url(account)?.length === 32 && Object.hasOwn(METHODS, part);
  return named && METHODS[part as OwnChatRouteName] === method ? { account, route: part as OwnChatRouteName } : undefined;
}

/** The bytes of the proof a request shows, or nothing for none and for one of another form, which no object has to be asked about. */
export function shownProof(request: Request): Uint8Array | undefined {
  return proofOf(request.headers.get(CHATS_PROOF_HEADER) ?? "");
}

/** The bytes of a proof as its header holds it, or nothing for one of another form. */
export function proofOf(text: string): Uint8Array | undefined {
  return PROOF.test(text) ? decodeBase64url(text) : undefined;
}

/** A refusal: its code, why a proof didn't pass, and for one that ends by itself, in how many seconds. */
export function ownChatRefusal(code: OwnChatRefusal, detail?: string, waitMs?: number): Response {
  const headers = waitMs === undefined ? {} : { "retry-after": String(Math.max(1, Math.ceil(waitMs / 1000))) };
  return chatAnswer(ownChatRefusals[code], { error: code, ...(detail === undefined ? {} : { detail }) } satisfies OwnChatRefused, headers);
}
