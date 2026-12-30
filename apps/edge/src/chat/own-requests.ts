// A device's requests to its person's own object about their chats (docs/specs/chats/v1.md, rules 6, 37 and 53), each by a request proof and nothing else. The proof
// is checked here, against the chain this object pinned, whatever the Worker let through.
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHATS_GROUP_KIND,
  CHATS_KINDS_QUERY,
  type ChatAnyRowSet,
  chatFreshAskSchema,
  chatPassAskSchema,
  chatSetAskSchema,
  MAX_CHATS_BODY,
} from "@sylo/protocol/chat";
import { isWebSocketUpgrade } from "../connect.ts";
import { chatAnswer } from "./chat-wire.ts";
import type { Asker, OwnChats, OwnChatsHost } from "./own-chats.ts";
import { type OwnChatRouteName, ownChatRefusal, ownChatRouteOf, shownProof } from "./own-wire.ts";

/** How far a proof's time may be from this object's (the backend API spec, rule 86). */
const PROOF_SKEW_MS = 60_000;

/** A body's value, or nothing for one that isn't JSON. */
function jsonOf(body: Uint8Array): unknown {
  try {
    // biome-ignore lint/style/useNamingConvention: the decoder's own option names
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body));
  } catch {
    // (no body of ours is `undefined`, so its check refuses it)
    return undefined;
  }
}

/** The device a request's proof names, once the proof passed; or the refusal. */
async function proved(request: Request, target: string, body: Uint8Array, chats: OwnChats, host: OwnChatsHost): Promise<Asker | Response> {
  const { keys } = host;
  const proof = shownProof(request);
  if (proof === undefined) {
    return ownChatRefusal("unauthenticated");
  }
  // The body's own hash, which the request digest covers; not Sylo protocol crypto.
  const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  if (!(await keys.loadChain(host.heads()))) {
    return ownChatRefusal(keys.accountUnknown ? "unauthenticated" : "unavailable");
  }
  const check = () => keys.verifyRequestProof({ proof, method: request.method, target, bodyDigest });
  let passed = check();
  if (!passed.ok && passed.code === "unknown_bundle_head" && (await keys.loadChain(host.heads(), true))) {
    passed = check();
  }
  if (!passed.ok) {
    return ownChatRefusal("unauthenticated", passed.code);
  }
  const rotations = keys.rotations();
  if (Math.abs(passed.at - host.now()) > PROOF_SKEW_MS) {
    return ownChatRefusal("unauthenticated", "stale_request");
  }
  // The proof may name an earlier head: a device the newest one doesn't list is nobody's.
  const device = encodeBase64url(passed.device);
  if (!keys.listedDevices().some((listed) => encodeBase64url(listed) === device)) {
    return ownChatRefusal("unauthenticated", "unknown_key");
  }
  // From 1.7 a web device goes on as a full device does (rule 6, step 4), while its entry stands: before its `until`, and no retire recorded. Past either its
  // keys are no known keys here (the crypto objects spec, rules 251 and 258), on each of the four routes.
  if (!chats.standing(device)) {
    return ownChatRefusal("unauthenticated", "unknown_key");
  }
  if (chats.proofUsed(passed.nonce)) {
    return ownChatRefusal("unauthenticated", "replayed_request");
  }
  return { device, rotations };
}

async function passFor(asker: Asker, body: unknown, chats: OwnChats): Promise<Response> {
  const waitMs = chats.passAsked();
  if (waitMs !== undefined) {
    return ownChatRefusal("rate_limited", undefined, waitMs);
  }
  const asked = chatPassAskSchema.safeParse(body);
  if (!asked.success) {
    return ownChatRefusal("invalid_request");
  }
  const { data } = asked;
  const given = "with" in data ? await chats.pass(asker, encodeBase64url(data.with)) : await chats.groupPass(asker, data.chat, data.make === true);
  if (!("code" in given)) {
    return chatAnswer(200, given);
  }
  // Why there is none says something of the person too, as whether two are linked: a proof from before a lock-out is told nothing of it (rule 8).
  return ownChatRefusal(chats.turnedSince(asker) ? "unauthenticated" : given.code);
}

async function setBy(body: unknown, chats: OwnChats): Promise<Response> {
  // A nudge (rule 25): it names nobody, and nothing is taken from it but that the backend is asked again. A full device sends it; from 1.7 a web device isn't
  // refused it (rule 6, step 4), though it blocks and removes nobody and so has nothing to send it for.
  if (chatFreshAskSchema.safeParse(body).success) {
    chats.fresh();
    return chatAnswer(200, {});
  }
  const asked = chatSetAskSchema.safeParse(body);
  if (!asked.success) {
    return ownChatRefusal("invalid_request");
  }
  const row = await chats.set(asked.data);
  return typeof row === "string" ? ownChatRefusal(row) : chatAnswer(200, { row } satisfies ChatAnyRowSet);
}

/** Whether a query names nothing but these, each once at most, and `kinds` only as `group`: undefined for one that does otherwise. */
function queryOf(query: URLSearchParams, names: readonly string[]): { readonly groups: boolean } | undefined {
  const known = [...query.keys()].every((key) => names.includes(key)) && names.every((name) => query.getAll(name).length <= 1);
  const kinds = query.get(CHATS_KINDS_QUERY);
  return known && (kinds === null || kinds === CHATS_GROUP_KIND) ? { groups: kinds !== null } : undefined;
}

function listFor(query: URLSearchParams, chats: OwnChats): Response {
  const known = queryOf(query, ["after", CHATS_KINDS_QUERY]);
  const page = known === undefined ? undefined : chats.list(query.get("after") ?? undefined, known.groups);
  return page === undefined ? ownChatRefusal("invalid_request") : chatAnswer(200, page);
}

function liveFor(request: Request, query: URLSearchParams, asker: Asker, chats: OwnChats): Response {
  const known = queryOf(query, [CHATS_KINDS_QUERY]);
  return isWebSocketUpgrade(request) && known !== undefined ? chats.live(asker.device, known.groups) : ownChatRefusal("invalid_request");
}

/** Answers a request to `/chats/{account}/…`, whose account this object is. */
export async function ownChatsFetch(request: Request, chats: OwnChats, host: OwnChatsHost): Promise<Response> {
  const url = new URL(request.url);
  const named = ownChatRouteOf(request.method, url.pathname);
  if (named === undefined || named.account !== encodeBase64url(host.keys.account)) {
    return ownChatRefusal("not_found");
  }
  const body = request.method === "POST" ? new Uint8Array(await request.arrayBuffer()) : new Uint8Array();
  if (body.length > MAX_CHATS_BODY) {
    return ownChatRefusal("too_large");
  }
  const asker = await proved(request, `${url.pathname}${url.search}`, body, chats, host);
  if (asker instanceof Response) {
    return asker;
  }
  return chats.turnedSince(asker) ? ownChatRefusal("unauthenticated") : await answered(named.route, { request, url, asker, body }, chats);
}

async function answered(
  route: OwnChatRouteName,
  { request, url, asker, body }: { readonly request: Request; readonly url: URL; readonly asker: Asker; readonly body: Uint8Array },
  chats: OwnChats,
): Promise<Response> {
  switch (route) {
    case "pass":
      return await passFor(asker, jsonOf(body), chats);
    case "set":
      return await setBy(jsonOf(body), chats);
    case "list":
      return listFor(url.searchParams, chats);
    case "live":
      return liveFor(request, url.searchParams, asker, chats);
  }
}
