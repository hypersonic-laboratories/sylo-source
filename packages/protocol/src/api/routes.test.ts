// What the vectors can't hold: the route table's own consistency and the response schemas' shapes. The vectors in
// packages/vectors/src/backend-api.test.ts cover each rule's cases.
import { describe, expect, test } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import {
  apiErrorCodes,
  closedChat,
  closeTarget,
  decodeRequest,
  EVIDENCE_LIMITS,
  edgeCloseRoute,
  edgePurgeRoute,
  edgeRoutes,
  errorBodySchema,
  errorStatuses,
  INTENT_SCOPE,
  isPackageId,
  isTermsVersion,
  jsonDepth,
  needsAccountFor,
  packageBlob,
  packageBlobId,
  packageFile,
  packageFileId,
  postApprovalBodySchema,
  postNotifyBodySchema,
  purgedAccount,
  purgeTarget,
  putPushTokenBodySchema,
  type RouteCaller,
  recordSchema,
  responseSchemas,
  routes,
  SCOPE,
  TALK_WRAPS_PER_DEVICE,
} from "./routes.ts";

describe("decodeRequest", () => {
  // Every app write carries a request proof; its bytes are the core's to check, so any will do here.
  const proof = encodeBase64url(new Uint8Array(64));

  // A bundle head lists `talk-box` beside the scopes, and it is none: this refusal is what keeps a record from being stored under it.
  test("refuses the epoch name talk-box wherever a scope is named (crypto objects rule 371)", () => {
    const writing = (scope: string) =>
      JSON.stringify({
        id: encodeBase64url(new Uint8Array(16)),
        changes: [{ op: "put", scope, kind: "note", id: "a", version: 1, envelope: encodeBase64url(Uint8Array.of(1)) }],
      });
    const named = (scope: string) => [
      decodeRequest({ credentials: "bearer", method: "GET", target: `/v1/records/${scope}/note/a` }).ok,
      decodeRequest({ credentials: "bearer", method: "POST", target: "/v1/changesets", body: writing(scope), proof }).ok,
      SCOPE.test(scope),
      INTENT_SCOPE.test(scope),
    ];
    expect(named("core")).toEqual([true, true, true, true]);
    expect(named("talk-box")).toEqual([false, false, false, false]);
  });

  test("takes a blob upload's target without reading a body", () => {
    const decoded = decodeRequest({ credentials: "bearer", method: "PUT", target: "/v1/blobs/b1", proof });
    expect(decoded).toMatchObject({ ok: true, caller: "app", body: null });
  });

  test("takes a scope wrap's target with the device, the scope and the epoch, and refuses an epoch that is not a positive integer (rule 149)", () => {
    const device = encodeBase64url(new Uint8Array(16));
    const envelope = encodeBase64url(new Uint8Array(200));
    const put = (path: string, text = JSON.stringify({ envelope })) =>
      decodeRequest({ credentials: "bearer", method: "PUT", target: `/v1/scope-wraps/${path}`, body: text, proof });
    expect(put(`${device}/vault/1`)).toMatchObject({
      ok: true,
      caller: "app",
      params: { device, scope: "vault", epoch: 1 },
      body: { envelope: new Uint8Array(200) },
    });
    for (const bad of ["0", "01", "-1", "1.5", "4294967296", "x"]) {
      expect(put(`${device}/vault/${bad}`), bad).toEqual({ ok: false, code: "invalid_request" });
    }
    expect(put(`${device}/vault/1`, JSON.stringify({ envelope, extra: 1 }))).toEqual({ ok: false, code: "invalid_request" });
    expect(put(`${device}/vault/1`, JSON.stringify({ envelope: encodeBase64url(new Uint8Array(8193)) }))).toMatchObject({ ok: false });
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: `/v1/scope-wraps/${device}`, proof })).toMatchObject({ ok: true, params: { device } });
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: `/v1/scope-wraps/${device}` })).toEqual({ ok: false, code: "proof_required" });
  });

  test("takes a talk wrap's target with the device, the count of rotations and the number, each in its range (rule 244)", () => {
    const device = encodeBase64url(new Uint8Array(16));
    const envelope = encodeBase64url(new Uint8Array(200));
    const put = (path: string, text = JSON.stringify({ envelope })) =>
      decodeRequest({ credentials: "bearer", method: "PUT", target: `/v1/talk-wraps/${path}`, body: text, proof });
    expect(put(`${device}/0/1`)).toMatchObject({
      ok: true,
      caller: "app",
      route: { name: "put_talk_wrap" },
      params: { device, rotations: 0, n: 1 },
      body: { envelope: new Uint8Array(200) },
    });
    expect(put(`${device}/4294967295/4294967295`)).toMatchObject({ ok: true, params: { rotations: 4_294_967_295, n: 4_294_967_295 } });
    for (const bad of ["0/0", "01/1", "-1/1", "1/01", "4294967296/1", "1/4294967296", "1.5/1", "x/1"]) {
      expect(put(`${device}/${bad}`), bad).toEqual({ ok: false, code: "invalid_request" });
    }
    expect(put(`${device}/0/1`, JSON.stringify({ envelope: encodeBase64url(new Uint8Array(1024)) }))).toMatchObject({ ok: true });
    expect(put(`${device}/0/1`, JSON.stringify({ envelope: encodeBase64url(new Uint8Array(1025)) }))).toEqual({ ok: false, code: "invalid_request" });
    expect(put(`${device}/0/1`, JSON.stringify({ envelope, extra: 1 }))).toEqual({ ok: false, code: "invalid_request" });
    expect(put(`AAAA/0/1`)).toEqual({ ok: false, code: "invalid_request" });
    for (const method of ["GET", "DELETE"]) {
      const target = `/v1/talk-wraps/${device}`;
      expect(decodeRequest({ credentials: "bearer", method, target, proof }), method).toMatchObject({ ok: true, params: { device } });
      expect(decodeRequest({ credentials: "bearer", method, target }), method).toEqual({ ok: false, code: "proof_required" });
      expect(decodeRequest({ credentials: "signature", method, target }), method).toEqual({ ok: false, code: "caller_not_allowed" });
    }
    expect(responseSchemas.get_talk_wraps.safeParse({ wraps: [{ rotations: 0, n: 1, envelope: "AAAA" }] }).success).toBe(true);
    expect(responseSchemas.get_talk_wraps.safeParse({ wraps: [{ rotations: 0, n: 0, envelope: "AAAA" }] }).success).toBe(false);
    expect(
      responseSchemas.get_talk_wraps.safeParse({ wraps: Array.from({ length: TALK_WRAPS_PER_DEVICE + 1 }, () => ({ rotations: 0, n: 1, envelope: "AAAA" })) })
        .success,
    ).toBe(false);
  });

  test("reads whether an account was purged with no credential, and with none other", () => {
    const account = encodeBase64url(new Uint8Array(32).fill(7));
    expect(decodeRequest({ credentials: "none", method: "GET", target: `/v1/purged/${account}` })).toMatchObject({ ok: true, params: { account } });
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: `/v1/purged/${account}` })).toEqual({ ok: false, code: "caller_not_allowed" });
    expect(decodeRequest({ credentials: "none", method: "GET", target: "/v1/purged/short" })).toMatchObject({ ok: false });
    expect(responseSchemas.get_purged.safeParse({ purged: true }).success).toBe(true);
    for (const bad of [{}, { purged: 1 }, { purged: "true" }]) {
      expect(responseSchemas.get_purged.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  test("takes no credential as a joiner's request on a pairing route, and as no request on any other", () => {
    const ticket = encodeBase64url(new Uint8Array(32));
    const pairing = encodeBase64url(new Uint8Array(16));
    const poll = decodeRequest({ credentials: "none", method: "POST", target: `/v1/pairings/${pairing}/poll`, body: JSON.stringify({ ticket }) });
    expect(poll).toMatchObject({ ok: true, caller: "joiner", body: { ticket: new Uint8Array(32) } });
    expect(decodeRequest({ credentials: "none", method: "GET", target: `/v1/pairings/${pairing}` })).toEqual({ ok: false, code: "unauthenticated" });
    expect(decodeRequest({ credentials: "bearer", method: "POST", target: `/v1/pairings/${pairing}/poll`, body: "{}" })).toEqual({
      ok: false,
      code: "caller_not_allowed",
    });
  });

  test("refuses an app write without a request proof", () => {
    const target = `/v1/blobs/b1?idem=${encodeBase64url(new Uint8Array(16))}`;
    expect(decodeRequest({ credentials: "bearer", method: "DELETE", target })).toEqual({ ok: false, code: "proof_required" });
  });

  test("takes a host's request proof as a host request on the routes rule 159 lists, with neither an intent nor an app's proof", () => {
    expect(decodeRequest({ credentials: "host", method: "GET", target: "/v1/bundle" })).toMatchObject({ ok: true, caller: "host" });
    const target = `/v1/blobs/b1?idem=${encodeBase64url(new Uint8Array(16))}`;
    expect(decodeRequest({ credentials: "host", method: "DELETE", target })).toMatchObject({ ok: true, caller: "host" });
    expect(decodeRequest({ credentials: "host", method: "DELETE", target, proof })).toEqual({ ok: false, code: "invalid_request" });
    expect(decodeRequest({ credentials: "host", method: "GET", target: "/v1/epochs" })).toEqual({ ok: false, code: "caller_not_allowed" });
  });

  test("takes a person report's evidence with okay, both or neither, within its sizes, and a person report needs the account (rules 179 and 208)", () => {
    const account = encodeBase64url(new Uint8Array(32).fill(1));
    const person = { kind: "person", target: "person", reason: "spam", account };
    const decode = (body: unknown) => decodeRequest({ credentials: "bearer", method: "POST", target: "/v1/feedback", body: JSON.stringify(body) });
    const refused = { ok: false, code: "invalid_request" };
    const item = (size: number) => encodeBase64url(new Uint8Array(size).fill(7));
    expect(decode(person)).toMatchObject({ ok: true, body: { ...person, account: new Uint8Array(32).fill(1) } });
    expect(decode({ ...person, evidence: [item(3)], okay: true })).toMatchObject({ ok: true, body: { evidence: [new Uint8Array(3).fill(7)], okay: true } });
    // `evidence_not_yet` is no longer answered: what was reserved is now read as any member is.
    expect(decode({ ...person, evidence: [] })).toEqual(refused);
    expect(decode({ kind: "person", evidence: null, reason: "nope" })).toEqual(refused);
    expect(decode({ kind: "reply", reason: "other", reply: "x", evidence: [] })).toEqual(refused);
    // Both or neither, and an okay that is `true`.
    expect(decode({ ...person, evidence: [item(3)] })).toEqual(refused);
    expect(decode({ ...person, okay: true })).toEqual(refused);
    for (const okay of [false, 1, "true", null]) {
      expect(decode({ ...person, evidence: [item(3)], okay })).toEqual(refused);
    }
    // 1 to 21 items, each 1 to 61424 bytes, together at most 1048576.
    expect(decode({ ...person, evidence: [], okay: true })).toEqual(refused);
    expect(decode({ ...person, evidence: Array.from({ length: 21 }, () => item(1)), okay: true }).ok).toBe(true);
    expect(decode({ ...person, evidence: Array.from({ length: 22 }, () => item(1)), okay: true })).toEqual(refused);
    expect(decode({ ...person, evidence: [""], okay: true })).toEqual(refused);
    expect(decode({ ...person, evidence: [item(EVIDENCE_LIMITS.itemBytes)], okay: true }).ok).toBe(true);
    expect(decode({ ...person, evidence: [item(EVIDENCE_LIMITS.itemBytes + 1)], okay: true })).toEqual(refused);
    const rest = EVIDENCE_LIMITS.bytes - 17 * EVIDENCE_LIMITS.itemBytes;
    const seventeen = Array.from({ length: 17 }, () => item(EVIDENCE_LIMITS.itemBytes));
    expect(decode({ ...person, evidence: [...seventeen, item(rest)], okay: true }).ok).toBe(true);
    expect(decode({ ...person, evidence: [...seventeen, item(rest + 1)], okay: true })).toEqual(refused);
    expect(decodeRequest({ credentials: "bearer", method: "POST", target: "/v1/feedback", body: '{"kind":"person","evidence":[' })).toEqual({
      ok: false,
      code: "malformed",
    });
    const feedback = routes.find((route) => route.name === "post_feedback");
    expect(feedback === undefined ? undefined : [needsAccountFor(feedback, person), needsAccountFor(feedback, { kind: "issue" })]).toEqual([true, false]);
  });

  test("takes a review request on the review page's routes alone, and refuses every other caller there (rule 180)", () => {
    const report = encodeBase64url(new Uint8Array(16).fill(2));
    const body = JSON.stringify({ action: "warn", reason: "spam", reviewer: "reviewer@example.com" });
    const target = `/v1/ops/reports/${report}/review`;
    expect(decodeRequest({ credentials: "review", method: "POST", target, body })).toMatchObject({ ok: true, caller: "review", params: { report } });
    for (const credentials of ["signature", "keyrelease", "bearer", "host"] as const) {
      expect(decodeRequest({ credentials, method: "POST", target, body }), credentials).toEqual({ ok: false, code: "caller_not_allowed" });
    }
    expect(decodeRequest({ credentials: "review", method: "GET", target: "/v1/bundle" })).toEqual({ ok: false, code: "caller_not_allowed" });
    expect(decodeRequest({ credentials: "review", method: "GET", target: "/v1/ops/reports", intent: "x" })).toEqual({ ok: false, code: "invalid_request" });
  });

  test("takes a Slack gateway request on the Slack routes alone, and refuses every other caller there (rule 216)", () => {
    const team = "T0TEAMAAAA";
    const body = JSON.stringify({ team_name: "Acme", app_id: "A0SYLO0001", bot_user_id: "U0BOT0001", bot_token_ct: "x".repeat(48), scopes: ["chat:write"] });
    const target = `/v1/slack/installs/${team}`;
    expect(decodeRequest({ credentials: "slack", method: "PUT", target, body })).toMatchObject({ ok: true, caller: "slack", params: { team } });
    for (const credentials of ["signature", "keyrelease", "review", "bearer", "host"] as const) {
      expect(decodeRequest({ credentials, method: "PUT", target, body }), credentials).toEqual({ ok: false, code: "caller_not_allowed" });
    }
    // The Slack class reaches no route outside its own, whatever the route's other callers.
    for (const other of ["/v1/bundle", "/v1/usage", "/v1/ops/reports", "/v1/plan"]) {
      expect(decodeRequest({ credentials: "slack", method: "GET", target: other }), other).toEqual({ ok: false, code: "caller_not_allowed" });
    }
    expect(decodeRequest({ credentials: "slack", method: "GET", target, intent: "x" })).toEqual({ ok: false, code: "invalid_request" });
    // A team that is not a Slack team's, or a body that is not an install, is refused before any handler.
    expect(decodeRequest({ credentials: "slack", method: "GET", target: "/v1/slack/installs/not-a-team" })).toEqual({ ok: false, code: "invalid_request" });
    expect(decodeRequest({ credentials: "slack", method: "PUT", target, body: JSON.stringify({ team_name: "Acme" }) })).toEqual({
      ok: false,
      code: "invalid_request",
    });
  });

  test("takes an invite's id, kind, lookup and card box, and a redemption's lookup key, join proof, first id and card box, and nothing an invite's secret or MAC key could ride in (rules 186 to 188)", () => {
    const id = encodeBase64url(new Uint8Array(16).fill(4));
    const lookup = encodeBase64url(new Uint8Array(32).fill(5));
    const box = encodeBase64url(new Uint8Array(1024).fill(6));
    const invite = { id, kind: "person", lookup, card: box };
    const post = (target: string, body: unknown) => decodeRequest({ credentials: "bearer", method: "POST", target, proof: "AAAA", body: JSON.stringify(body) });
    expect(post("/v1/invites", invite)).toMatchObject({
      ok: true,
      body: { id: new Uint8Array(16).fill(4), kind: "person", lookup: new Uint8Array(32).fill(5), card: new Uint8Array(1024).fill(6) },
    });
    for (const body of [
      { ...invite, kind: "group" },
      { ...invite, secret: lookup },
      { ...invite, mac_key: lookup },
      { ...invite, lookup_key: lookup },
      { id, kind: "person", lookup },
      { ...invite, card: encodeBase64url(new Uint8Array(1025)) },
      { ...invite, card: "" },
    ]) {
      expect(post("/v1/invites", body), JSON.stringify(body).slice(0, 80)).toEqual({ ok: false, code: "invalid_request" });
    }
    const redemption = `/v1/invites/${id}/redemption`;
    const joined = { lookup_key: lookup, proof: lookup, first: lookup, card: encodeBase64url(new Uint8Array(40).fill(7)) };
    expect(post(redemption, joined)).toMatchObject({
      ok: true,
      params: { invite: id },
      body: { lookup_key: new Uint8Array(32).fill(5), proof: new Uint8Array(32).fill(5), first: new Uint8Array(32).fill(5), card: new Uint8Array(40).fill(7) },
    });
    for (const body of [
      { ...joined, mac: lookup },
      { lookup_key: lookup },
      { lookup },
      { ...joined, proof: encodeBase64url(new Uint8Array(31)) },
      { ...joined, first: encodeBase64url(new Uint8Array(33)) },
    ]) {
      expect(post(redemption, body), JSON.stringify(body)).toEqual({ ok: false, code: "invalid_request" });
    }
    expect(post(`/v1/invites/${id.slice(0, 21)}/redemption`, joined)).toEqual({ ok: false, code: "invalid_request" });
    expect(decodeRequest({ credentials: "signature", method: "GET", target: "/v1/invites" })).toEqual({ ok: false, code: "caller_not_allowed" });
  });

  test("takes a look with no proof and a lookup key and optional n, an undo and a contact delete with a proof, and card entries without a reader twice (rules 229 to 233)", () => {
    const id = encodeBase64url(new Uint8Array(16).fill(4));
    const key = encodeBase64url(new Uint8Array(32).fill(5));
    const peek = (body: unknown, withProof?: string) =>
      decodeRequest({
        credentials: "bearer",
        method: "POST",
        target: `/v1/invites/${id}/peek`,
        body: JSON.stringify(body),
        ...(withProof === undefined ? {} : { proof: withProof }),
      });
    expect(peek({ lookup_key: key, n: 4_294_967_295 })).toMatchObject({ ok: true, body: { n: 4_294_967_295 } });
    expect(peek({ lookup_key: key, n: 4_294_967_296 })).toEqual({ ok: false, code: "invalid_request" });
    expect(peek({ lookup_key: key }, "AAAA")).toEqual({ ok: false, code: "invalid_request" });
    expect(decodeRequest({ credentials: "bearer", method: "POST", target: `/v1/invites/${id}/undo` })).toEqual({ ok: false, code: "proof_required" });
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: "/v1/invites/redeemed?limit=100" })).toMatchObject({
      ok: true,
      params: { limit: 100 },
    });
    expect(decodeRequest({ credentials: "bearer", method: "DELETE", target: `/v1/contacts/${key}`, proof: "AAAA" })).toMatchObject({ ok: true });
    const entry = (fill: number, rev = 1) => ({ to: encodeBase64url(new Uint8Array(32).fill(fill)), rev, card: encodeBase64url(new Uint8Array(8)) });
    const put = (cards: unknown) =>
      decodeRequest({ credentials: "bearer", method: "PUT", target: "/v1/contact-cards", proof: "AAAA", body: JSON.stringify({ cards }) });
    expect(put(Array.from({ length: 100 }, (_, index) => entry(index)))).toMatchObject({ ok: true });
    for (const cards of [[], Array.from({ length: 101 }, (_, index) => entry(index)), [entry(1), entry(1, 2)], [entry(1, 0)], [entry(1, 4_294_967_296)]]) {
      expect(put(cards)).toEqual({ ok: false, code: "invalid_request" });
    }
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: `/v1/contact-cards?after=${Number.MAX_SAFE_INTEGER}` })).toMatchObject({ ok: true });
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: "/v1/contact-cards?since=0" })).toEqual({ ok: false, code: "invalid_request" });
    const picture = (fill: number, rev = 1, size = 8) => ({
      to: encodeBase64url(new Uint8Array(32).fill(fill)),
      rev,
      photo: encodeBase64url(new Uint8Array(size)),
    });
    const putPhotos = (photos: unknown) =>
      decodeRequest({ credentials: "bearer", method: "PUT", target: "/v1/contact-photos", proof: "AAAA", body: JSON.stringify({ photos }) });
    // the largest put there is fits the route's body limit
    expect(putPhotos(Array.from({ length: 25 }, (_, index) => picture(index, 4_294_967_295, 16_896)))).toMatchObject({ ok: true });
    const past = Array.from({ length: 26 }, (_, index) => picture(index));
    for (const photos of [[], past, [picture(1), picture(1, 2)], [picture(1, 0)], [picture(1, 4_294_967_296)], [picture(1, 1, 16_897)]]) {
      expect(putPhotos(photos)).toEqual({ ok: false, code: "invalid_request" });
    }
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: `/v1/contact-photos?after=${0}&limit=${25}` })).toMatchObject({ ok: true });
    expect(decodeRequest({ credentials: "bearer", method: "GET", target: "/v1/contact-photos?limit=26" })).toEqual({ ok: false, code: "invalid_request" });
  });

  test("reads a Terms version as a day of the Gregorian calendar (rule 185)", () => {
    for (const day of ["2026-11-01", "2028-02-29", "2000-02-29", "0001-01-01"]) {
      expect(isTermsVersion(day), day).toBe(true);
    }
    for (const day of ["2026-02-29", "1900-02-29", "2026-00-10", "2026-12-32", "2026-11-1", "2026/11/01", " 2026-11-01"]) {
      expect(isTermsVersion(day), day).toBe(false);
    }
  });

  test("decodes a re-wrap change's header to bytes", () => {
    const body = JSON.stringify({
      id: encodeBase64url(new Uint8Array(16)),
      changes: [{ op: "rewrap", scope: "core", kind: "memory", id: "m1", version: 2, header: encodeBase64url(Uint8Array.of(1, 2, 3)) }],
    });
    const decoded = decodeRequest({ credentials: "bearer", method: "POST", target: "/v1/changesets", body, proof });
    expect(decoded).toMatchObject({ ok: true, body: { changes: [{ op: "rewrap", header: Uint8Array.of(1, 2, 3) }] } });
  });
});

describe("jsonDepth", () => {
  test.for([
    ["{}", 1],
    ['{"a":[[]]}', 3],
    ['{"a":"[[[[{"}', 1],
    ['{"a":"\\"[[["}', 1],
    ['{"a":"\\\\","b":[{}]}', 3],
  ] as const)("counts %s as %i deep", ([text, depth]) => {
    expect(jsonDepth(text)).toBe(depth);
  });
});

describe("the route table", () => {
  test("no two routes share a method and path", () => {
    const keys = routes.map((route) => `${route.method} ${route.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("the edge's routes share no method and path with the backend's", () => {
    const backend = new Set(routes.map((route) => `${route.method} ${route.path}`));
    for (const route of [...edgeRoutes, edgePurgeRoute, edgeCloseRoute]) {
      expect(backend.has(`${route.method} ${route.path}`)).toBe(false);
    }
  });

  test("edge_purge's target names one account, written one way", () => {
    const account = new Uint8Array(32).fill(7);
    expect(purgedAccount(purgeTarget(account))).toEqual(account);
    expect(purgedAccount(`${purgeTarget(account)}?a=b`)).toBeUndefined();
    expect(purgedAccount(`/v1/purge/${encodeBase64url(new Uint8Array(31))}`)).toBeUndefined();
    expect(purgedAccount(`/v1/purge/${encodeBase64url(account).slice(0, 42)}9`)).toBeUndefined();
    expect(purgedAccount(`/v1/cancel/${encodeBase64url(account)}`)).toBeUndefined();
  });

  test("edge_close's target names one group, written one way (rule 242)", () => {
    const chat = `g.${encodeBase64url(new Uint8Array(16).fill(7))}`;
    expect(closeTarget(chat)).toBe(`/v1/close/${chat}`);
    expect(closedChat(closeTarget(chat))).toBe(chat);
    expect(closedChat(`${closeTarget(chat)}?a=b`)).toBeUndefined();
    expect(closedChat(`/v1/close/${chat.slice(0, 23)}B`)).toBeUndefined();
    expect(closedChat(`/v1/close/${chat}A`)).toBeUndefined();
    expect(closedChat(`/v1/close/d.${encodeBase64url(new Uint8Array(32))}`)).toBeUndefined();
    expect(closedChat(`/v1/purge/${chat}`)).toBeUndefined();
    expect(() => closeTarget(`d.${encodeBase64url(new Uint8Array(32))}`)).toThrow(RangeError);
  });

  test("every app write takes a request proof, and nothing else does but a web device's read of its own scope wraps and talk wraps (rules 149 and 244)", () => {
    const writes = [
      "put_device",
      "delete_device",
      "post_changeset",
      "put_blob",
      "rewrap_blob",
      "delete_blob",
      "post_unlock_log",
      "put_scope_wrap",
      "get_scope_wraps",
      "put_ark_wrap",
      "put_deposit",
      "delete_deposit",
      "put_push_token",
      "delete_push_token",
      "post_deletion",
      "delete_deletion",
      "post_pairing",
      "post_answer",
      "post_approval",
      "delete_pairing",
      "put_block",
      "delete_block",
      "put_terms",
      "put_ai_consent",
      "delete_ai_consent",
      "post_invite",
      "delete_invite",
      "post_redemption",
      "post_invite_undo",
      "delete_contact",
      "put_contact_cards",
      "put_contact_photos",
      "put_card",
      "put_line",
      "put_talk_card",
      "put_talk_wrap",
      "get_talk_wraps",
      "delete_talk_wraps",
      "post_slack_link_confirm",
      "delete_slack_link",
    ];
    expect(routes.filter((route) => route.proof).map((route) => route.name)).toEqual(writes);
    for (const route of routes.filter((candidate) => candidate.proof)) {
      expect(route.callers).toContain("app");
      expect(route.needsAccount).toBe(true);
    }
  });

  test("a deletion and its cancel alone need a presence key's proof in the table; an approval with a device needs one in its handler (rule 136)", () => {
    expect(routes.filter((route) => route.presence).map((route) => route.name)).toEqual(["post_deletion", "delete_deletion"]);
    for (const route of routes.filter((candidate) => candidate.presence)) {
      expect(route.proof).toBe(true);
      expect(route.callers).toEqual(["app"]);
    }
  });

  test("post_approval_web_needs_a_device: `web` is `true` only, and only beside the device whose entry it says is a web entry (rule 136)", () => {
    const transfer = encodeBase64url(new Uint8Array(40));
    const device = encodeBase64url(new Uint8Array(16));
    const grant = encodeBase64url(new Uint8Array(64));
    const head = encodeBase64url(new Uint8Array(10));
    expect(postApprovalBodySchema.safeParse({ transfer, device, web: true }).success).toBe(true);
    expect(postApprovalBodySchema.safeParse({ transfer, device, head, web: true }).success).toBe(true);
    expect(postApprovalBodySchema.safeParse({ transfer, device }).success).toBe(true);
    expect(postApprovalBodySchema.safeParse({ transfer, grant, web: true }).success).toBe(false);
    expect(postApprovalBodySchema.safeParse({ transfer, device, web: false }).success).toBe(false);
    expect(postApprovalBodySchema.safeParse({ transfer, device, web: "true" }).success).toBe(false);
  });

  test("a request with no credential is taken by the pairing routes and the purged account's alone, and only a joiner's pairing carries a ticket", () => {
    expect(routes.filter((route) => route.callers.includes("joiner")).map((route) => route.name)).toEqual([
      "get_purged",
      "post_pairing",
      "find_pairing",
      "post_offer",
      "poll_pairing",
    ]);
    expect(routes.filter((route) => route.joinerBody !== undefined).map((route) => route.name)).toEqual(["post_pairing"]);
  });

  test("only routes a service caller calls say whether they take an intent", () => {
    for (const route of routes) {
      const signed = ["service", "keyrelease", "review", "slack"].some((caller) => route.callers.includes(caller as RouteCaller));
      expect(route.intent === "app-only").toBe(!signed);
    }
  });

  test("the person record's routes: the edge alone reads a Sylo's own, self is no account, and a host calls none (rules 203 to 207 and 209)", () => {
    const callersOf = (name: string) => routes.find((route) => route.name === name)?.callers;
    expect(callersOf("get_people_self")).toEqual(["service"]);
    expect(callersOf("get_person")).toEqual(["service", "app"]);
    expect(callersOf("put_card")).toEqual(["app"]);
    expect(callersOf("put_line")).toEqual(["app"]);
    expect(callersOf("put_talk_card")).toEqual(["app"]);
    const account = encodeBase64url(new Uint8Array(32).fill(4));
    const get = (target: string, credentials: "signature" | "bearer" | "host" | "review") => decodeRequest({ credentials, method: "GET", target });
    expect(get("/v1/people/self", "signature")).toMatchObject({ ok: true, route: { name: "get_people_self" }, params: {} });
    expect(get(`/v1/people/${account}?n=7`, "bearer")).toMatchObject({ ok: true, route: { name: "get_person" }, params: { account, n: 7 } });
    for (const credentials of ["bearer", "host", "review"] as const) {
      expect(get("/v1/people/self", credentials)).toEqual({ ok: false, code: "caller_not_allowed" });
    }
    expect(get(`/v1/people/${account}`, "host")).toEqual({ ok: false, code: "caller_not_allowed" });
    expect(get(`/v1/ops/people/${account}/cards`, "host")).toEqual({ ok: false, code: "caller_not_allowed" });
    // No route takes an intent, and none is a route a service request names an intent for.
    for (const name of ["get_people_self", "get_person", "list_cards"]) {
      expect(routes.find((route) => route.name === name)?.intent).toBe("refused");
    }
  });

  test("the review page calls its routes, which no other caller calls, with no intent and no account (rule 180)", () => {
    const reviewed = routes.filter((route) => route.callers.includes("review"));
    expect(reviewed.map((route) => route.name)).toEqual([
      "list_reports",
      "post_review",
      "post_lift",
      "list_cards",
      "get_evidence",
      "list_feedback",
      "get_feedback",
      "post_feedback_handled",
      "post_feedback_answer",
    ]);
    for (const route of reviewed) {
      expect([route.callers, route.intent, route.needsAccount, route.proof]).toEqual([["review"], "refused", false, false]);
    }
  });

  test("the team's reports are decoded for the review page alone: a read names its reviewer, and an answer its id, its words and theirs (rule 241)", () => {
    const report = encodeBase64url(new Uint8Array(16).fill(5));
    const reviewer = "reviewer@example.com";
    const named = encodeBase64url(new TextEncoder().encode(reviewer));
    const decode = (method: string, target: string, body?: unknown, credentials: "review" | "bearer" | "signature" = "review") =>
      decodeRequest({ credentials, method, target, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect(decode("GET", "/v1/ops/feedback?show=handled")).toMatchObject({ ok: true, params: { show: "handled" } });
    expect(decode("GET", `/v1/ops/feedback/${report}?reviewer=${named}`)).toMatchObject({ ok: true, params: { report, reviewer } });
    expect(decode("GET", `/v1/ops/feedback/${report}`)).toEqual({ ok: false, code: "invalid_request" });
    const answer = { id: report, text: "Thank you.", reviewer };
    expect(decode("POST", `/v1/ops/feedback/${report}/answers`, answer)).toMatchObject({ ok: true, body: answer });
    for (const wrong of [
      { ...answer, text: "" },
      { ...answer, text: "a\0b" },
      { ...answer, text: "x".repeat(4001) },
      { ...answer, id: "x" },
      { ...answer, to: "x@example.com" },
    ]) {
      expect(decode("POST", `/v1/ops/feedback/${report}/answers`, wrong)).toEqual({ ok: false, code: "invalid_request" });
    }
    for (const credentials of ["bearer", "signature"] as const) {
      expect(decode("GET", "/v1/ops/feedback", undefined, credentials)).toEqual({ ok: false, code: "caller_not_allowed" });
      expect(decode("POST", `/v1/ops/feedback/${report}/answers`, answer, credentials)).toEqual({ ok: false, code: "caller_not_allowed" });
    }
  });

  test("the Slack class and the Slack routes are each other's whole reach, in both directions (rule 216)", () => {
    const slackPaths = routes.filter((route) => route.path.startsWith("/v1/slack/"));
    const slackCallers = routes.filter((route) => route.callers.includes("slack"));
    // Every route under /v1/slack/ is the Slack class's alone, with no intent, no account, no proof and no presence...
    expect(slackPaths.length).toBeGreaterThan(0);
    for (const route of slackPaths) {
      expect([route.callers, route.intent, route.needsAccount, route.proof, route.presence]).toEqual([["slack"], "refused", false, false, false]);
    }
    // ...and the Slack class calls no route outside /v1/slack/.
    expect(slackCallers.map((route) => route.name).sort()).toEqual(slackPaths.map((route) => route.name).sort());
    expect(slackCallers.map((route) => route.name).sort()).toEqual(
      [
        "delete_slack_install",
        "delete_slack_links",
        "get_slack_install",
        "get_slack_link",
        "get_slack_link_label",
        "put_slack_install",
        "post_slack_link_verify",
        "put_slack_link_half",
        "put_slack_state",
        "take_slack_state",
      ].sort(),
    );
    // The person's side of the link lives beside /v1/slack/, not under it, so that everything under it stays the Slack class's alone: it is the
    // app's, takes an account, and the Slack class reaches none of it (rule 219).
    const device = routes.filter((route) => route.path.startsWith("/v1/slack-link/"));
    expect(device.map((route) => route.name).sort()).toEqual(
      ["delete_slack_link", "get_slack_link_state", "get_slack_links", "post_slack_link_confirm", "post_slack_link_state"].sort(),
    );
    for (const route of device) {
      expect([route.callers, route.needsAccount, route.intent]).toEqual([["app"], true, "app-only"]);
    }
    expect(slackCallers.some((route) => route.path.startsWith("/v1/slack-link/"))).toBe(false);
    // No route lists another class beside it, so no other caller can read or write an install.
    for (const route of routes.filter((one) => one.callers.includes("slack"))) {
      expect(route.callers).toEqual(["slack"]);
    }
  });

  test("the key-release Worker reads the bundle and deposits and logs its receipts, and nothing else, and no other caller reads a deposit", () => {
    expect(routes.filter((route) => route.callers.includes("keyrelease")).map((route) => route.name)).toEqual(["get_bundle", "get_deposit", "post_release"]);
    expect(routes.find((route) => route.name === "get_deposit")?.callers).toEqual(["keyrelease"]);
  });

  test("a host makes the routes rule 159 lists, and no other", () => {
    expect(routes.filter((route) => route.callers.includes("host")).map((route) => route.name)).toEqual([
      "get_bundle",
      "post_changeset",
      "get_record",
      "list_records",
      "get_changes",
      "get_usage",
      "get_plan",
      "list_kinds",
      "list_blobs",
      "list_packages",
      "put_blob",
      "get_blob",
      "delete_blob",
      "post_unlock_log",
      "post_cancel",
      "delete_deposit",
      "post_notify",
    ]);
  });

  test("every refusal has a 4xx status", () => {
    expect(apiErrorCodes).toHaveLength(77);
    for (const code of apiErrorCodes) {
      expect(errorStatuses[code]).toBeGreaterThanOrEqual(400);
      expect(errorStatuses[code]).toBeLessThan(500);
    }
  });
});

describe("package blob ids", () => {
  const id = new Uint8Array(16).fill(7);
  const text = encodeBase64url(id);

  test("name a package's part by its index, its manifest or its file list, and round-trip", () => {
    expect(packageBlob(`pkg-${text}-0`)).toEqual({ package: id, part: 0 });
    expect(packageBlob(`pkg-${text}-1023`)).toEqual({ package: id, part: 1023 });
    expect(packageBlob(`pkg-${text}-m`)).toEqual({ package: id, part: "manifest" });
    expect(packageBlob(`pkg-${text}-f`)).toEqual({ package: id, part: "list" });
    expect(packageBlobId({ package: id, part: 12 })).toBe(`pkg-${text}-12`);
    expect(packageBlobId({ package: id, part: "manifest" })).toBe(`pkg-${text}-m`);
    expect(packageBlobId({ package: id, part: "list" })).toBe(`pkg-${text}-f`);
  });

  test.for(["pkg-x-0", `pkg-${text}-01`, `pkg-${text}-`, `pkg-${text}-M`, `pkg-${text}-F`, `pkg-${text.slice(0, 21)}9-0`, `pkg-${text}0-0`, `blob-${text}-0`])(
    "leave %s an ordinary blob's id",
    (other) => {
      expect(packageBlob(other)).toBeUndefined();
      expect(isPackageId(other)).toBe(false);
    },
  );

  const hash = new Uint8Array(32).fill(9);
  const hashText = encodeBase64url(hash);

  test("name a file by its SHA-256, and round-trip", () => {
    expect(packageFile(`pkf-${hashText}`)).toEqual({ hash });
    expect(packageFileId(hash)).toBe(`pkf-${hashText}`);
    expect(packageBlob(`pkf-${hashText}`)).toBeUndefined();
    expect(isPackageId(`pkf-${hashText}`)).toBe(true);
    expect(isPackageId(`pkg-${text}-f`)).toBe(true);
    expect(() => packageFileId(new Uint8Array(31))).toThrow();
  });

  // The last character of 32 bytes' base64url holds two bits that must be zero, so `hashText` with another last character names no hash.
  test.for([`pkf-${hashText.slice(0, 42)}B`, `pkf-${hashText}A`, `pkf-${hashText.slice(0, 42)}`, `pkf-${text}`, `PKF-${hashText}`, `pkg-${hashText}`])(
    "leave %s no file's id",
    (other) => {
      expect(packageFile(other)).toBeUndefined();
    },
  );
});

describe("response schemas", () => {
  const common = { scope: "core", kind: "memory", id: "m1", version: 2, at: 1 };

  test.for([{ envelope: "AAAA" }, { deleted: true }, { withheld: "epoch_not_granted" }])("take a record with %j", (rest) => {
    expect(recordSchema.safeParse({ ...common, ...rest }).success).toBe(true);
  });

  test.for([{ envelope: "AAAA", deleted: true }, { deleted: true, withheld: "epoch_not_granted" }, {}])("refuse a record with %j", (rest) => {
    expect(recordSchema.safeParse({ ...common, ...rest }).success).toBe(false);
  });

  test("ignore members a later minor version adds", () => {
    expect(recordSchema.safeParse({ ...common, envelope: "AAAA", added: 1 }).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: "not_found", added: 1 }).success).toBe(true);
  });

  test("take exactly one of what a cancel statement names", () => {
    const intent = "A".repeat(43);
    expect(responseSchemas.post_cancel.safeParse({ intent, recorded: true }).success).toBe(true);
    expect(responseSchemas.post_cancel.safeParse({ routine: "B".repeat(22), recorded: true }).success).toBe(true);
    expect(responseSchemas.post_cancel.safeParse({ reset: intent, recorded: false }).success).toBe(true);
    expect(responseSchemas.post_cancel.safeParse({ intent, task: "B".repeat(22), recorded: true }).success).toBe(false);
    expect(responseSchemas.post_cancel.safeParse({ recorded: true }).success).toBe(false);
  });

  test("answer a web device's retire with its device, and its scope wraps with one entry each", () => {
    const device = "A".repeat(22);
    expect(responseSchemas.post_cancel.safeParse({ device, recorded: true }).success).toBe(true);
    expect(responseSchemas.post_cancel.safeParse({ device: "AAAA", recorded: true }).success).toBe(false);
    expect(responseSchemas.post_cancel.safeParse({ device, intent: "A".repeat(43), recorded: true }).success).toBe(false);
    expect(responseSchemas.get_scope_wraps.safeParse({ wraps: [{ scope: "vault", epoch: 1, envelope: "AAAA" }] }).success).toBe(true);
    expect(responseSchemas.get_scope_wraps.safeParse({ wraps: [{ scope: "vault", epoch: 0, envelope: "AAAA" }] }).success).toBe(false);
    expect(responseSchemas.put_scope_wrap.safeParse({}).success).toBe(true);
  });

  test("answer a routine intent that names the logins scope, which a signed routine of a person with an own login does", () => {
    const answer = {
      id: "A".repeat(43),
      kind: "routine",
      scopes: [
        { scope: "core", epoch: 1 },
        { scope: "logins", epoch: 1 },
      ],
      nbf: 1,
      exp: 2,
      reads: 10,
      used: 0,
    };
    expect(responseSchemas.post_intent.safeParse(answer).success).toBe(true);
    expect(responseSchemas.post_intent.safeParse({ ...answer, scopes: [{ scope: "nonsense", epoch: 1 }] }).success).toBe(false);
  });

  test("take a recovery wrap with its id, and a stored one's answer only with its id", () => {
    const id = "A".repeat(43);
    expect(responseSchemas.get_ark_wrap.safeParse({ wrap: "AAAA", id, at: 1 }).success).toBe(true);
    expect(responseSchemas.get_ark_wrap.safeParse({ wrap: "AAAA", at: 1 }).success).toBe(false);
    expect(responseSchemas.put_ark_wrap.safeParse({ id, at: 1 }).success).toBe(true);
    expect(responseSchemas.put_ark_wrap.safeParse({ id: "AAAA", at: 1 }).success).toBe(false);
  });

  test("take a deposit's answers", () => {
    const intent = "A".repeat(43);
    expect(responseSchemas.put_deposit.safeParse({ intent, at: 1 }).success).toBe(true);
    expect(responseSchemas.put_deposit.safeParse({ intent: "AAAA", at: 1 }).success).toBe(false);
    expect(responseSchemas.get_deposit.safeParse({ deposit: "AAAA", at: 1 }).success).toBe(true);
    expect(responseSchemas.get_deposit.safeParse({ at: 1 }).success).toBe(false);
  });

  test("take a notify body's sealed notice as a 16-byte id and an envelope of at most 3072 characters, and nothing beside them", () => {
    const id = "A".repeat(22);
    const takes = (body: unknown) => postNotifyBodySchema.safeParse(body).success;
    expect(takes({ kind: "message" })).toBe(true);
    expect(takes({ kind: "message", notice: { id, envelope: "A".repeat(3072) } })).toBe(true);
    expect(takes({ kind: "task", notice: { id, envelope: "A" } })).toBe(false);
    expect(takes({ kind: "task", notice: { id, envelope: "AA" } })).toBe(true);
    expect(takes({ kind: "message", notice: { id, envelope: "A".repeat(3076) } })).toBe(false);
    expect(takes({ kind: "message", notice: { id, envelope: "" } })).toBe(false);
    expect(takes({ kind: "message", notice: { id: "A".repeat(21), envelope: "AA" } })).toBe(false);
    expect(takes({ kind: "message", notice: { id, envelope: "AA", text: "hi" } })).toBe(false);
    expect(takes({ kind: "message", notice: { envelope: "AA" } })).toBe(false);
    expect(takes({ kind: "message", text: "hi" })).toBe(false);
  });

  test("take `people` alone, never with a notice beside it, and none of the kinds kept for later", () => {
    const takes = (body: unknown) => postNotifyBodySchema.safeParse(body).success;
    expect(takes({ kind: "people" })).toBe(true);
    expect(takes({ kind: "people", notice: { id: "A".repeat(22), envelope: "AA" } })).toBe(false);
    expect(takes({ kind: "people", count: 2 })).toBe(false);
    expect(["ask", "group", "keys", "login", "device", "join", "review"].filter((kind) => takes({ kind }))).toEqual([]);
  });

  test("take a chat's alert at exactly its 2304 bytes, and nothing beside it (rule 238)", () => {
    const takes = (body: unknown) => postNotifyBodySchema.safeParse(body).success;
    const alert = "A".repeat(3072);
    expect(takes({ kind: "chat", alert })).toBe(true);
    expect(takes({ kind: "chat", alert: "A".repeat(3070) })).toBe(false);
    expect(takes({ kind: "chat", alert: "A".repeat(3074) })).toBe(false);
    expect(takes({ kind: "chat", alert: "+".repeat(3072) })).toBe(false);
    expect(takes({ kind: "chat" })).toBe(false);
    expect(takes({ kind: "chat", alert, notice: { id: "A".repeat(22), envelope: "AA" } })).toBe(false);
    expect(takes({ kind: "chat", notice: { id: "A".repeat(22), envelope: "AA" } })).toBe(false);
    for (const [name, value] of Object.entries({ chat: "c", from: "ana", name: "Ana", count: 1, text: "hi" })) {
      expect(takes({ kind: "chat", alert, [name]: value }), name).toBe(false);
    }
    // Every other kind has no alert.
    expect(["message", "card", "task", "people"].filter((kind) => takes({ kind, alert }))).toEqual([]);
  });

  test("take a push token's `chats` flag as a boolean on either service, and nothing else (rule 105)", () => {
    const apns = { service: "apns", token: "a1".repeat(32), environment: "production" };
    const takes = (body: unknown) => putPushTokenBodySchema.safeParse(body).success;
    expect(takes({ ...apns, chats: true })).toBe(true);
    expect(takes({ ...apns, sealed: true, chats: false })).toBe(true);
    expect(takes({ service: "fcm", token: "abc", chats: true })).toBe(true);
    expect(takes({ ...apns, chats: "yes" })).toBe(false);
    expect(takes({ service: "fcm", token: "abc", chats: null })).toBe(false);
  });

  test("take a push token's sealed flag as a boolean on either service, and nothing else", () => {
    const token = "a1".repeat(32);
    const takes = (body: unknown) => putPushTokenBodySchema.safeParse(body).success;
    expect(takes({ service: "apns", token, environment: "production" })).toBe(true);
    expect(takes({ service: "apns", token, environment: "production", sealed: true })).toBe(true);
    expect(takes({ service: "fcm", token: "abc", sealed: false })).toBe(true);
    expect(takes({ service: "fcm", token: "abc", sealed: "yes" })).toBe(false);
    expect(takes({ service: "fcm", token: "abc", sealed: 1 })).toBe(false);
  });

  test("take a push token's answer with an environment only where it has one, and a notify's counts", () => {
    const device = "A".repeat(22);
    expect(responseSchemas.put_push_token.safeParse({ device, service: "apns", environment: "production", at: 1 }).success).toBe(true);
    expect(responseSchemas.put_push_token.safeParse({ device, service: "fcm", at: 1 }).success).toBe(true);
    expect(responseSchemas.put_push_token.safeParse({ device: "AAAA", service: "fcm", at: 1 }).success).toBe(false);
    expect(responseSchemas.post_notify.safeParse({ tokens: 2, sent: 1 }).success).toBe(true);
    expect(responseSchemas.post_notify.safeParse({ tokens: -1, sent: 0 }).success).toBe(false);
  });

  test("take a put-back's answer whose refused records carry the API's snake_case codes (rule 172)", () => {
    const takes = (body: unknown) => responseSchemas.post_back_records.safeParse(body).success;
    expect(takes({ taken: 1, refused: [] })).toBe(true);
    expect(takes({ taken: 0, refused: [{ index: 0, code: "version_conflict" }] })).toBe(true);
    for (const code of ["invalid_envelope", "wrong_context", "wrong_epoch", "not_authenticated", "not_moved", "not_in_intent"]) {
      expect(takes({ taken: 3, refused: [{ index: 2, code }] })).toBe(true);
    }
    expect(takes({ taken: 0, refused: [{ index: 0, code: "version-conflict" }] })).toBe(false);
    expect(takes({ taken: 0, refused: [{ index: -1, code: "not_moved" }] })).toBe(false);
    // From 1.48 a version conflict names the record's newest version, the move's deletion it is below.
    expect(responseSchemas.post_back_records.parse({ taken: 0, refused: [{ index: 0, code: "version_conflict", version: 3 }] }).refused[0]?.version).toBe(3);
    expect(takes({ taken: 0, refused: [{ index: 0, code: "version_conflict", version: 0 }] })).toBe(false);
    expect(takes({ taken: 0, refused: [{ index: 0, code: "version_conflict", version: "3" }] })).toBe(false);
  });

  test("take a deletion's answer while there is one, and none without", () => {
    const deletion = { requested: 1, due: 2, device: "A".repeat(22), proof: "AAAA", started: false };
    expect(responseSchemas.get_deletion.safeParse({ deletion }).success).toBe(true);
    expect(responseSchemas.get_deletion.safeParse({}).success).toBe(true);
    expect(responseSchemas.post_deletion.safeParse({ deletion: { ...deletion, device: "AAAA" } }).success).toBe(false);
    expect(responseSchemas.post_deletion.safeParse({ deletion: { ...deletion, started: undefined } }).success).toBe(false);
  });

  test("allow pins only with cancel_refused", () => {
    const pins = { keyrelease: { seq: 3, id: "A".repeat(43) } };
    expect(errorBodySchema.safeParse({ error: "cancel_refused", detail: "chain_broken", pins }).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: "cancel_refused", detail: "bad_signature" }).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: "intent_refused", detail: "expired", pins }).success).toBe(false);
  });

  test("allow conflicts only with version_conflict, and detail only where the spec gives one", () => {
    expect(errorBodySchema.safeParse({ error: "version_conflict", conflicts: [{ index: 0, version: 3 }] }).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: "not_found", conflicts: [] }).success).toBe(false);
    expect(errorBodySchema.safeParse({ error: "intent_refused", detail: "expired" }).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: "not_found", detail: "expired" }).success).toBe(false);
    expect(errorBodySchema.safeParse({ error: "not_the_home", detail: "expired" }).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: "home_account", detail: "expired" }).success).toBe(false);
  });
});
