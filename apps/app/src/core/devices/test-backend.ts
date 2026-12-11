// For tests only: one account's backend and edge as the device list and a removal meet them, each request decided by the spec with the
// crypto core, as the backend and both objects check it. The backend (backend API spec): the chain and a head stored (rule 22) with what a
// removal does (rule 140: the registration gone, the sessions it came with ended, the logins it approved ended as `removed`), registrations
// bound to the sessions they came with (rule 24), the device list's half (rules 25 and 138), the records and their changesets (rules 32 to
// 45), each write's request proof (rule 86). The edge (rules 90 to 94): a head taken by your Sylo and the per-person object only when it
// extends what each pinned or is a head it holds, and the per-person object's heads, both with no credential. What it answers a head can change mid-test.
// On a home account (`livesAtHome`) the backend refuses the records and their changesets `home_account` (rule 161), and `computer` answers
// them from the same store, as the person's computer does through a channel (client protocol, rule 956): a write's proof, no token.
import type { SyloCrypto } from "@sylo/crypto";
import { type Decoded, sameValue } from "@sylo/protocol/api/rules";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { FetchFn } from "../device/enroll.ts";

export const ORIGIN = "https://api.example.com";
export const EDGE = "https://edge.example.com";
const HOUR = 3_600_000;

interface Registration {
  readonly platform: string;
  readonly at: number;
  seen?: number;
  added?: number;
  by?: string;
}

interface Login {
  readonly grant: string;
  readonly by: string;
  readonly at: number;
  readonly exp: number;
  readonly kind?: "hands";
  seen?: number;
  ended?: number;
  end?: string;
}

/** One of the two objects the edge's cancel route takes heads to: the heads it pinned, from the genesis. */
export interface KeptObject {
  readonly heads: Uint8Array[];
  /** Whether it takes heads at all: false stands for an object that can't be reached. */
  reachable: boolean;
}

/** How the backend answers a head now: as the spec says, with a status and nothing stored, or storing it and losing the answer. */
export type HeadAnswer = "spec" | { readonly status: number } | "lost";

export interface DevicesWorld {
  readonly fetch: FetchFn;
  /** The account's chain as the backend stores it. */
  readonly heads: Uint8Array[];
  readonly registrations: Map<string, Registration>;
  /** Each record's newest version, by `kind/id`: its envelope, or undefined for a deletion. */
  readonly records: Map<string, { version: number; envelope: string | undefined }>;
  readonly logins: Login[];
  readonly sylo: KeptObject;
  readonly keyrelease: KeptObject;
  /** Every request, as `METHOD path status code`. */
  readonly asked: string[];
  headAnswer: HeadAnswer;
  /** The scope wraps stored (backend API spec, rule 149), by `device/scope/epoch` (device in base64url): each one's envelope, base64url. */
  readonly scopeWraps: Map<string, string>;
  /** How the backend answers a scope wrap now: as the spec says, or with a status and nothing stored. */
  wrapAnswer: "spec" | { readonly status: number };
  /** Whether the account's Sylo lives on the person's computer: the backend then refuses the records, which `computer` answers. */
  livesAtHome: boolean;
  /** The person's computer, answering the records and their changesets as the backend's routes would (logged in `asked` as `home ...`). */
  readonly computer: FetchFn;
  /** A session for the person, bound to the device whose registration it makes, and live until a removal of that device ends it. */
  session(): string;
  isLive(token: string): boolean;
  /** A web login a device of the account approved (rule 136), as the backend keeps it. */
  addLogin(login: {
    readonly grant: Uint8Array;
    readonly by: Uint8Array;
    readonly at: number;
    readonly exp: number;
    readonly kind?: "hands";
    readonly seen?: number;
    readonly ended?: number;
    readonly end?: string;
  }): void;
  /** The chain one of the objects pinned, opened in the checker's instance. */
  pinned(object: KeptObject): ReturnType<SyloCrypto["openChain"]>;
}

/** A change of a changeset, as its body carries it (rule 37). */
interface Change {
  readonly op: string;
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: string;
}

/** The routes the backend refuses a home account's app (rule 161) that the device list makes: they are the computer's. */
const HOME_ROUTES: ReadonlySet<string> = new Set(["GET /v1/records/{scope}/{kind}", "POST /v1/changesets"]);

/** A path as the routes table names it, its parameters in braces. */
function routeShape(pathname: string): string {
  if (pathname.startsWith("/v1/devices/")) {
    return "/v1/devices/{device}";
  }
  if (pathname.startsWith("/v1/scope-wraps/")) {
    return "/v1/scope-wraps/{device}/{scope}/{epoch}";
  }
  return pathname.startsWith("/v1/records/") ? "/v1/records/{scope}/{kind}" : pathname;
}

function ok(route: string, asked: string[], body: Record<string, unknown>): Response {
  asked.push(`${route} 200`);
  return Response.json(body);
}

function refuse(route: string, asked: string[], status: number, body: Record<string, unknown>): Response {
  asked.push(`${route} ${status} ${String(body.error)}`);
  return Response.json(body, { status });
}

/** The backend and edge of the account whose genesis is `genesis`, checked with `checker` (an instance of its own) on clock `now`. */
export function devicesWorld(checker: SyloCrypto, genesis: Uint8Array, now: () => number): DevicesWorld {
  const heads = [genesis];
  const registrations = new Map<string, Registration>();
  const records = new Map<string, { version: number; envelope: string | undefined }>();
  const logins: Login[] = [];
  const sessions = new Map<string, { device: string | undefined; live: boolean }>();
  const asked: string[] = [];
  const sylo: KeptObject = { heads: [genesis], reachable: true };
  const keyrelease: KeptObject = { heads: [genesis], reachable: true };
  const state: { headAnswer: HeadAnswer; wrapAnswer: "spec" | { readonly status: number }; livesAtHome: boolean } = {
    headAnswer: "spec",
    wrapAnswer: "spec",
    livesAtHome: false,
  };
  const scopeWraps = new Map<string, string>();
  let issued = 0;

  const listedIn = (chain: readonly Uint8Array[]): Set<string> => {
    const opened = checker.openChain({ heads: [...chain], pinned: null });
    if (!opened.ok) {
      throw new Error(`the stand-in's own chain doesn't open: ${opened.code}`);
    }
    const listed = new Set(opened.chain.last().devices.map((entry) => encodeBase64url(entry.id)));
    opened.chain.drop();
    return listed;
  };

  /** The device whose request proof covers exactly this request, base64url, by the chain's newest head (rule 86); undefined otherwise. */
  const proven = (request: { readonly method: string; readonly target: string; readonly body: string }, proof: string | null): string | undefined => {
    const opened = checker.openChain({ heads: [...heads], pinned: null });
    if (!opened.ok || proof === null) {
      return undefined;
    }
    const digest = checker.requestDigest({ method: request.method, target: request.target, body: new TextEncoder().encode(request.body) });
    const verified = opened.chain.verifyRequestProof({ proof: decodeBase64url(proof) ?? new Uint8Array(), request: digest, presence: false });
    opened.chain.drop();
    return verified.ok ? encodeBase64url(verified.device) : undefined;
  };

  /** Rule 140 for one device: its registration goes, with the sessions it came with, and the logins it approved end as `removed`. */
  const removeOne = (device: string): void => {
    registrations.delete(device);
    for (const key of [...scopeWraps.keys()].filter((each) => each.startsWith(`${device}/`))) {
      scopeWraps.delete(key);
    }
    for (const session of [...sessions.values()].filter((each) => each.device === device)) {
      session.live = false;
    }
    for (const login of logins.filter((each) => each.by === device && each.ended === undefined && each.exp > now())) {
      login.ended = now();
      login.end = "removed";
    }
  };

  /** Rule 140: what a stored head no longer lists goes. */
  const removed = (before: ReadonlySet<string>, after: ReadonlySet<string>): void => {
    for (const device of [...before].filter((each) => !after.has(each))) {
      removeOne(device);
    }
  };

  /** Rule 22, in its order. */
  const postHead = (route: string, head: Uint8Array): Response => {
    const decoded = checker.decodeObject("bundle", head);
    if (!decoded.ok) {
      return refuse(route, asked, 400, { error: "bundle_refused", detail: decoded.code });
    }
    const seq = Number(decoded.object.seq);
    const stored = heads[seq];
    if (stored !== undefined && sameValue(stored, head)) {
      return ok(route, asked, { seq, id: encodeBase64url(decoded.id) });
    }
    if (seq < heads.length) {
      return refuse(route, asked, 409, { error: "head_conflict" });
    }
    if (seq !== heads.length) {
      return refuse(route, asked, 400, { error: "bundle_refused", detail: "chain_broken" });
    }
    const opened = checker.openChain({ heads: [...heads, head], pinned: null });
    if (!opened.ok) {
      return refuse(route, asked, 400, { error: "bundle_refused", detail: opened.code });
    }
    opened.chain.drop();
    const answer = state.headAnswer;
    if (typeof answer === "object") {
      return refuse(route, asked, answer.status, { error: "unavailable" });
    }
    const before = listedIn(heads);
    heads.push(head);
    removed(before, listedIn(heads));
    return answer === "lost" ? refuse(route, asked, 503, { error: "unavailable" }) : ok(route, asked, { seq, id: encodeBase64url(decoded.id) });
  };

  const putDevice = (
    route: string,
    request: { readonly method: string; readonly target: string; readonly body: string },
    proof: string | null,
    token: string,
  ) => {
    const device = request.target.split("/").at(-1) ?? "";
    if (!listedIn(heads).has(device)) {
      return refuse(route, asked, 404, { error: "unknown_device" });
    }
    if (proven(request, proof) !== device) {
      return refuse(route, asked, 403, { error: "wrong_device" });
    }
    const platform = String(JSON.parse(request.body).platform);
    registrations.set(device, { ...registrations.get(device), platform, at: registrations.get(device)?.at ?? now() });
    const session = sessions.get(token);
    if (session !== undefined) {
      session.device = device;
    }
    return ok(route, asked, { device, platform, at: now() });
  };

  const getDevices = (route: string) => {
    const listed = listedIn(heads);
    const devices = [...registrations.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([device, registration]) => ({ device, ...registration, listed: listed.has(device) }));
    const answered = logins.map((login) => ({
      ...login,
      ...(login.ended === undefined && login.exp <= now() ? { ended: login.exp, end: "expired" } : {}),
    }));
    return ok(route, asked, { devices, logins: answered });
  };

  const listRecords = (route: string, kind: string) => {
    const live = [...records.entries()]
      .filter(([key, record]) => key.startsWith(`${kind}/`) && record.envelope !== undefined)
      .map(([key, record]) => ({ scope: "core", kind, id: key.slice(kind.length + 1), version: record.version, at: now(), envelope: record.envelope }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return ok(route, asked, { records: live });
  };

  /** Rule 35's checks of a put's envelope: an envelope, sealed with its record's context, authenticated. */
  const envelopeProblem = (change: { kind: string; id: string; version: number; envelope: string }): string | undefined => {
    const decoded = checker.decodeObject("envelope", decodeBase64url(change.envelope) ?? new Uint8Array());
    if (!decoded.ok) {
      return "invalid_envelope";
    }
    const context = { use: "record", scope: "core", kind: change.kind, id: change.id, version: change.version };
    if (!sameValue(decoded.object.ctx as Decoded, context)) {
      return "wrong_context";
    }
    return decoded.object.auth === true ? undefined : "not_authenticated";
  };

  /** Rule 38: each change whose version doesn't follow its record's newest, with that newest; a delete needs an envelope to delete. */
  const conflictsOf = (changes: readonly Change[]) =>
    changes.flatMap((change, index) => {
      const held = records.get(`${change.kind}/${change.id}`);
      const newest = held?.version ?? 0;
      const follows = change.version === newest + 1 && (change.op !== "delete" || held?.envelope !== undefined);
      return follows ? [] : [{ index, version: newest }];
    });

  /** Rules 37 to 40: a proven changeset, its envelopes checked, then compare-and-set over all of it, applied at once or not at all. */
  const postChangeset = (route: string, request: { readonly method: string; readonly target: string; readonly body: string }, proof: string | null) => {
    if (proven(request, proof) === undefined) {
      return refuse(route, asked, 401, { error: "proof_refused" });
    }
    const changes = JSON.parse(request.body).changes as Change[];
    const problem = changes.map((change) => (change.op === "put" ? envelopeProblem({ ...change, envelope: change.envelope ?? "" }) : undefined)).find(Boolean);
    if (problem !== undefined) {
      return refuse(route, asked, 400, { error: problem });
    }
    const conflicts = conflictsOf(changes);
    if (conflicts.length > 0) {
      return refuse(route, asked, 409, { error: "version_conflict", conflicts });
    }
    for (const change of changes) {
      records.set(`${change.kind}/${change.id}`, { version: change.version, envelope: change.op === "put" ? change.envelope : undefined });
    }
    return ok(route, asked, { cursor: 1, at: now() });
  };

  /** Rule 149, in its order, as far as the stand-in goes: a full device's proof, a web entry of the newest head, a scope of the six, an epoch it lists. */
  const putScopeWrap = (route: string, request: { readonly method: string; readonly target: string; readonly body: string }, proof: string | null) => {
    const [device = "", scope = "", epoch = ""] = request.target.split("/").slice(3);
    const caller = proven(request, proof);
    if (caller === undefined) {
      return refuse(route, asked, 401, { error: "proof_refused" });
    }
    const answer = state.wrapAnswer;
    if (typeof answer === "object") {
      return refuse(route, asked, answer.status, { error: "unavailable" });
    }
    const opened = checker.openChain({ heads: [...heads], pinned: null });
    if (!opened.ok) {
      return refuse(route, asked, 400, { error: "bundle_refused" });
    }
    const last = opened.chain.last();
    const decodedHead = checker.decodeObject("bundle", heads.at(-1) ?? new Uint8Array());
    const isWeb =
      decodedHead.ok &&
      ((decodedHead.object.devices ?? []) as unknown as { id: Uint8Array; web?: boolean }[]).some(
        (entry) => entry.web === true && encodeBase64url(entry.id) === device,
      );
    const lists = last.scopes.some((entry) => entry.scope === decodeURIComponent(scope) && entry.epoch === Number(epoch));
    opened.chain.drop();
    if (!isWeb || !registrations.has(device)) {
      return refuse(route, asked, 404, { error: "unknown_device" });
    }
    if (!lists) {
      return refuse(route, asked, 400, { error: "invalid_request" });
    }
    scopeWraps.set(`${device}/${decodeURIComponent(scope)}/${epoch}`, String(JSON.parse(request.body).envelope));
    return ok(route, asked, {});
  };

  /** The routes that take the person's backend token; a removed device's sessions are ended (rule 140). */
  const backend = (route: string, request: { readonly method: string; readonly target: string; readonly body: string }, headers: Headers) => {
    const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "");
    const session = sessions.get(token);
    if (session === undefined || !session.live) {
      return refuse(route, asked, 401, { error: "unauthenticated" });
    }
    const registration = session.device === undefined ? undefined : registrations.get(session.device);
    if (registration !== undefined) {
      registration.seen = Math.floor(now() / HOUR) * HOUR;
    }
    const proof = headers.get("sylo-proof");
    const path = request.target.split("?")[0] ?? "";
    switch (route) {
      case "GET /v1/bundle": {
        const from = Number(new URLSearchParams(request.target.split("?")[1] ?? "").get("from") ?? "0");
        return ok(route, asked, { heads: heads.slice(from).map(encodeBase64url) });
      }
      case "POST /v1/bundle":
        return postHead(route, decodeBase64url(JSON.parse(request.body).head) ?? new Uint8Array());
      case "PUT /v1/devices/{device}":
        return putDevice(route, request, proof, token);
      case "GET /v1/devices":
        return getDevices(route);
      case "GET /v1/records/{scope}/{kind}":
        return listRecords(route, path.split("/").at(-1) ?? "");
      case "POST /v1/changesets":
        return postChangeset(route, request, proof);
      case "PUT /v1/scope-wraps/{device}/{scope}/{epoch}":
        return putScopeWrap(route, request, proof);
      default:
        return refuse(route, asked, 404, { error: "not_found" });
    }
  };

  /**
   * Each object takes a head that extends what it pinned, checked against its own heads and never the backend's (crypto objects rule 66); one
   * at a `seq` it holds, only when it holds that very head, and `bundle_fork` otherwise, as both objects answer.
   */
  const takes = (object: KeptObject, head: Uint8Array): string => {
    const decoded = checker.decodeObject("bundle", head);
    if (!decoded.ok) {
      return decoded.code;
    }
    const held = object.heads[Number(decoded.object.seq)];
    if (held !== undefined) {
      return sameValue(held, head) ? "taken" : "bundle_fork";
    }
    const opened = checker.openChain({ heads: [...object.heads, head], pinned: null });
    if (!opened.ok) {
      return opened.code;
    }
    opened.chain.drop();
    object.heads.push(head);
    return "taken";
  };

  const pinOf = (object: KeptObject) => {
    const opened = checker.openChain({ heads: [...object.heads], pinned: null });
    if (!opened.ok) {
      throw new Error("an object's own chain doesn't open");
    }
    const last = opened.chain.last();
    opened.chain.drop();
    return { seq: last.seq, id: encodeBase64url(last.head) };
  };

  /** Rules 91 to 93: a head, taken by each object that can place it; refused with both pins when neither can. */
  const edgeCancel = (route: string, body: string): Response => {
    const head = decodeBase64url(JSON.parse(body).head ?? "") ?? new Uint8Array();
    if (!sylo.reachable || !keyrelease.reachable) {
      return refuse(route, asked, 503, { error: "unavailable" });
    }
    const placed = [sylo, keyrelease].map((object) => takes(object, head));
    if (placed.every((word) => word !== "taken")) {
      return refuse(route, asked, 400, { error: "cancel_refused", detail: placed[0] ?? "", pins: { sylo: pinOf(sylo), keyrelease: pinOf(keyrelease) } });
    }
    return ok(route, asked, { sylo: { pin: pinOf(sylo), head: placed[0] }, keyrelease: { pin: pinOf(keyrelease), head: placed[1] } });
  };

  /** The edge's two routes, which take no credential (rule 90). */
  const edge = (method: string, pathname: string, search: string, body: string, headers: Headers): Response => {
    if (headers.has("authorization")) {
      return refuse(`${method} ${pathname}`, asked, 400, { error: "invalid_request" });
    }
    if (method === "POST" && pathname.startsWith("/v1/cancel/")) {
      return edgeCancel("POST /v1/cancel/{account}", body);
    }
    if (method === "GET" && pathname.startsWith("/v1/heads/")) {
      const from = Number(new URLSearchParams(search).get("from") ?? "0");
      return ok("GET /v1/heads/{account}", asked, { heads: keyrelease.heads.slice(from).map(encodeBase64url) });
    }
    return refuse(`${method} ${pathname}`, asked, 404, { error: "not_found" });
  };

  const computer: FetchFn = async (url, init) => {
    const { pathname, search } = new URL(url);
    const method = init.method ?? "GET";
    const route = `${method} ${routeShape(pathname)}`;
    const request = { method, target: `${pathname}${search}`, body: typeof init.body === "string" ? init.body : "" };
    switch (route) {
      case "GET /v1/records/{scope}/{kind}":
        return listRecords(`home ${route}`, pathname.split("/").at(-1) ?? "");
      case "POST /v1/changesets":
        return postChangeset(`home ${route}`, request, new Headers(init.headers).get("sylo-proof"));
      default:
        return refuse(`home ${route}`, asked, 404, { error: "not_found" });
    }
  };

  const fetch: FetchFn = async (url, init) => {
    const { origin, pathname, search } = new URL(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : "";
    const headers = new Headers(init.headers);
    if (origin === EDGE) {
      return edge(method, pathname, search, body, headers);
    }
    if (state.livesAtHome && HOME_ROUTES.has(`${method} ${routeShape(pathname)}`)) {
      return refuse(`${method} ${routeShape(pathname)}`, asked, 409, { error: "home_account" });
    }
    return backend(`${method} ${routeShape(pathname)}`, { method, target: `${pathname}${search}`, body }, headers);
  };

  return {
    fetch,
    heads,
    registrations,
    records,
    logins,
    scopeWraps,
    get wrapAnswer() {
      return state.wrapAnswer;
    },
    set wrapAnswer(answer: "spec" | { readonly status: number }) {
      state.wrapAnswer = answer;
    },
    get livesAtHome() {
      return state.livesAtHome;
    },
    set livesAtHome(atHome: boolean) {
      state.livesAtHome = atHome;
    },
    computer,
    sylo,
    keyrelease,
    asked,
    get headAnswer() {
      return state.headAnswer;
    },
    set headAnswer(answer: HeadAnswer) {
      state.headAnswer = answer;
    },
    session: () => {
      issued += 1;
      const token = `token-${issued}`;
      sessions.set(token, { device: undefined, live: true });
      return token;
    },
    isLive: (token) => sessions.get(token)?.live === true,
    addLogin: (login) => {
      logins.push({
        grant: encodeBase64url(login.grant),
        by: encodeBase64url(login.by),
        at: login.at,
        exp: login.exp,
        ...(login.kind === undefined ? {} : { kind: login.kind }),
        ...(login.seen === undefined ? {} : { seen: login.seen }),
        ...(login.ended === undefined || login.end === undefined ? {} : { ended: login.ended, end: login.end }),
      });
    },
    pinned: (object) => checker.openChain({ heads: [...object.heads], pinned: null }),
  };
}
