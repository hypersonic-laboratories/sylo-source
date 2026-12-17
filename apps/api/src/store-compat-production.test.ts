// Production's store builds keep working on whatever backend a release puts there (docs/ops/store-guard.md, "Production's builds"). Apple build 64 calls
// the backend API as it was at commit 9668f81 (API 1.15, packages/protocol/frozen) and signs in with production's review login. It takes no update, so the
// backend must go on answering its requests: every route it calls, every parameter and body it sends, and the sign-in a reviewer does.
// It runs only where STORE_COMPAT_PRODUCTION is "on" (vitest.config.ts): the gate's run of a push to production, while the repository
// variable is. When a newer build takes this one's place, freeze its commit and point this file at it.

import type { TapeMap } from "@sylo/crypto";
import * as auth from "@sylo/protocol/api/auth";
import * as billing from "@sylo/protocol/api/billing";
import { type Route, responseSchemas, routes } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import * as frozen from "@sylo/protocol/frozen/9668f81";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { memoryStore } from "./blob-store.ts";
import { PRODUCTION_REVIEW_DOMAIN } from "./config.ts";
import { bearer, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "./test/backend.ts";
import { instance, realCore } from "./test/core.ts";
import { notWithin, type Schema } from "./test/schema-subset.ts";
import { asApp, ok, type Person, proven, request, SCOPES } from "./test/sylo.ts";

// At the one domain production takes a review address from, read from the config so no address of ours is written here.
const REVIEW = { email: `review-fixture@${PRODUCTION_REVIEW_DOMAIN}`, code: "424242" };
// The account walk below needs a device, and the only kind a test can make is a dev device, which production refuses: it runs on a staging backend, whose
// routes and schemas are the same code.
const WALK = { email: "reviewer-0a1b2c3d@example.com", code: "424242" };

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

/**
 * Routes the shipped contract opens to the app that the build itself has no code to call: its invite screen only says that invites are coming, so making and
 * redeeming one may change under it. A route goes here only once a search of the app at the frozen commit finds no caller.
 */
const NOT_CALLED: ReadonlySet<string> = new Set(["post_invite", "post_redemption"]);

/** The routes open to the app, as they were, and of them the ones the build calls. */
const openToApp = frozen.api.routes.filter((route) => Array.isArray(route.callers) && route.callers.includes("app")) as unknown as Route[];
const shipped = openToApp.filter((route) => !NOT_CALLED.has(route.name));

const label = (route: Route): string => `${route.method} ${route.path}`;
const nowOf = (was: Route): Route | undefined => routes.find((each) => each.method === was.method && each.path === was.path);

/** What a route takes of the app now, set against what the shipped app sends it: each way it would now refuse the shipped app's request. */
function problemsOf(was: Route, now: Route | undefined): string[] {
  if (now === undefined) {
    return [`${label(was)} is gone`];
  }
  const found: string[] = [];
  const note = (broken: boolean, what: string): void => {
    if (broken) {
      found.push(`${label(was)} ${what}`);
    }
  };
  note(!now.callers.includes("app"), "no longer takes the app");
  note(now.proof && !was.proof, "now wants a request proof");
  note(now.presence && !was.presence, "now wants presence");
  note(now.needsAccount && !was.needsAccount, "now needs an account");
  note(now.bodyLimit < was.bodyLimit, `takes a smaller body (${now.bodyLimit} < ${was.bodyLimit})`);
  for (const name of Object.keys(was.query)) {
    note(!(name in now.query), `lost the query parameter ${name}`);
  }
  for (const name of now.requiredQuery) {
    note(!was.requiredQuery.includes(name), `now requires the query parameter ${name}`);
  }
  return found;
}

/**
 * A schema as the shipped bundle writes it, or this repository's zod, as JSON Schema of the wire: the input zod parses from, for a request body and a response alike
 * (the app parses an answer from the wire, and the backend writes one). The output reading would close every plain object, which zod's parse only strips.
 */
const before = (schema: unknown, io: "input" = "input"): Schema => frozen.toJsonSchema(schema, { unrepresentable: "any", io }) as unknown as Schema;
const after = (schema: unknown, io: "input" = "input"): Schema => z.toJSONSchema(schema as z.ZodType, { unrepresentable: "any", io }) as Schema;

/** A request body's schema, if it has a described one: a route may take raw bytes or none. */
const describedBody = (body: unknown): boolean => body !== undefined && body !== "bytes" && typeof body === "object";

/** The request bodies a shipped route takes that are described by a schema: the body, and a joiner's. */
function bodiesOf(was: Route): [string, unknown, unknown][] {
  const now = nowOf(was);
  const both: [string, unknown, unknown][] = [
    ["body", was.body, now?.body],
    ["joiner's body", was.joinerBody, now?.joinerBody],
  ];
  return both.filter(([, shippedBody]) => describedBody(shippedBody));
}

/** Each way the backend now refuses, or reads differently, a body the shipped app sends this route. */
function bodyProblems(was: Route): string[] {
  return bodiesOf(was).flatMap(([what, shippedBody, currentBody]) =>
    describedBody(currentBody)
      ? notWithin(before(shippedBody), after(currentBody)).map((problem) => `${label(was)} ${what} ${problem}`)
      : [`${label(was)} takes no ${what} now`],
  );
}

/**
 * The answers a route now gives that the shipped app can't be given, because the request that earns one is one it never sends: a web device's retire is a
 * cancel statement of a form the shipped app has no way to make (rule 150), so `post_cancel`'s answer for it (the one naming a `device`) is set aside.
 */
function answerable(was: Route, schema: Schema): Schema {
  if (was.method !== "POST" || was.path !== "/v1/cancels" || schema.anyOf === undefined) {
    return schema;
  }
  return { ...schema, anyOf: schema.anyOf.filter((form) => !form.required?.includes("device")) };
}

/** Each way the answer the backend now gives this route is no longer what the shipped app reads. */
function responseProblems(was: Route): string[] {
  const shippedSchema = (frozen.api.responseSchemas as Readonly<Record<string, unknown>>)[was.name];
  const now = nowOf(was);
  const currentSchema = now === undefined ? undefined : (responseSchemas as Readonly<Record<string, unknown>>)[now.name];
  if (shippedSchema === undefined || currentSchema === undefined) {
    return [`${label(was)} has ${shippedSchema === undefined ? "no shipped response" : "no response now"}`];
  }
  if (typeof shippedSchema !== "object" || typeof currentSchema !== "object") {
    // Raw bytes, or none: a blob's answer has no members to read.
    return typeof shippedSchema === typeof currentSchema ? [] : [`${label(was)} answers a different kind of body than the app reads`];
  }
  return notWithin(answerable(was, after(currentSchema)), before(shippedSchema)).map((problem) => `${label(was)} answers ${problem}`);
}

describe("the store builds' API, as shipped", () => {
  it("is the version the builds were made from, and the backend still serves it", () => {
    expect(frozen.api.API_MINOR).toBe(15);
    expect(shipped.length).toBeGreaterThan(20);
    // Each route set aside is one the frozen contract has, so a later freeze can't carry a stale name along.
    expect(openToApp.length - shipped.length).toBe(NOT_CALLED.size);
  });

  it("serves every route the app calls, as it calls it", () => {
    expect(shipped.flatMap((was) => problemsOf(was, nowOf(was)))).toEqual([]);
  });

  it("takes every body, in every nesting, the app sends: each member keeps its kind, its values and its bounds, and none new is required", () => {
    const found = shipped.flatMap(bodyProblems);
    expect(found).toEqual([]);
    // Not vacuous: the bodies of the routes that take one are what was compared.
    expect(shipped.flatMap(bodiesOf).length).toBeGreaterThan(10);
  });

  it("answers every route the app calls with what the app reads: each member it requires, with its kind, its values and its bounds", () => {
    expect(shipped.flatMap(responseProblems)).toEqual([]);
    expect(shipped.filter((was) => typeof (frozen.api.responseSchemas as Readonly<Record<string, unknown>>)[was.name] === "object").length).toBeGreaterThan(25);
  });

  it("keeps the sign-in paths the app calls, the bodies it sends there and the answers it reads", () => {
    for (const [name, path] of Object.entries(frozen.auth.authPaths)) {
      expect(auth.authPaths).toHaveProperty(name, path);
    }
    const asked: [string, unknown, unknown][] = [
      ["email start body", frozen.auth.emailStartBodySchema, auth.emailStartBodySchema],
      ["email verify body", frozen.auth.emailVerifyBodySchema, auth.emailVerifyBodySchema],
    ];
    const answered: [string, unknown, unknown][] = [
      ["email started answer", frozen.auth.emailStartedSchema, auth.emailStartedSchema],
      ["signed in answer", frozen.auth.signedInSchema, auth.signedInSchema],
    ];
    expect([
      ...asked.flatMap(([what, was, now]) => notWithin(before(was), after(now)).map((problem) => `${what} ${problem}`)),
      ...answered.flatMap(([what, was, now]) => notWithin(after(now), before(was)).map((problem) => `${what} ${problem}`)),
    ]).toEqual([]);
  });

  it("keeps the billing paths the app calls, the bodies it sends there and the answers it reads", () => {
    for (const name of ["state", "checkout", "portal", "code", "appleBegin", "appleTransaction"] as const) {
      expect(billing.billingPaths[name]).toBe(frozen.billing.billingPaths[name]);
    }
    const asked: [string, unknown, unknown][] = [
      ["checkout body", frozen.billing.checkoutBodySchema, billing.checkoutBodySchema],
      ["portal body", frozen.billing.portalBodySchema, billing.portalBodySchema],
      ["code body", frozen.billing.codeBodySchema, billing.codeBodySchema],
      ["Apple begin body", frozen.billing.appleBeginBodySchema, billing.appleBeginBodySchema],
      ["Apple transaction body", frozen.billing.appleTransactionBodySchema, billing.appleTransactionBodySchema],
    ];
    const answered: [string, unknown, unknown][] = [
      ["state answer", frozen.billing.billingStateSchema, billing.billingStateSchema],
      ["Stripe page answer", frozen.billing.billingUrlSchema, billing.billingUrlSchema],
      ["code answer", frozen.billing.billingCodeSchema, billing.billingCodeSchema],
      ["Apple begin answer", frozen.billing.appleBeginSchema, billing.appleBeginSchema],
    ];
    expect([
      ...asked.flatMap(([what, was, now]) => notWithin(before(was), after(now)).map((problem) => `${what} ${problem}`)),
      ...answered.flatMap(([what, was, now]) => notWithin(after(now), before(was)).map((problem) => `${what} ${problem}`)),
    ]).toEqual([]);
    expect(billing.APPLE_TRANSACTION_LIMIT).toBeGreaterThanOrEqual(frozen.billing.APPLE_TRANSACTION_LIMIT);
    expect(billing.APPLE_PRODUCT_SUFFIXES).toMatchObject(frozen.billing.APPLE_PRODUCT_SUFFIXES);
  });

  it("refuses an Apple transaction for good only with a code and a status the app takes as final, so it never posts one again for ever", () => {
    // The app finishes a transaction on a 200 or on one of these at its own status; any other answer keeps it, to be posted again.
    expect(frozen.billing.APPLE_FINAL_REFUSALS).toEqual(expect.arrayContaining([...billing.APPLE_FINAL_REFUSALS]));
    expect(billing.billingErrorStatuses).toMatchObject(frozen.billing.billingErrorStatuses);
  });
});

/** What the shipped schema says of a value: it must parse, and when it does not, why (a path, not a value). */
function readBy(schema: unknown, value: unknown): string {
  const checked = (schema as frozen.Schema).safeParse(value);
  if (checked.success) {
    return "read";
  }
  const issues = checked.error === undefined ? [] : checked.error.issues;
  return `refused: ${issues.map((issue) => `${issue.path.join(".")} ${issue.code}`).join("; ")}`;
}

/** The status and, when the app reads the body, whether the shipped schema reads it: what the build sees of one answer. */
function seen(route: string, answer: RawAnswer): { status: number; body: string } {
  const schema = (frozen.api.responseSchemas as Readonly<Record<string, unknown>>)[route];
  return { status: answer.status, body: readBy(schema, answer.json) };
}

/** The shipped request schema of a route accepts this body, which is written out in the test as the build writes it. */
function sentBy(route: string, body: unknown): void {
  const shape = shipped.find((each) => each.name === route)?.body;
  expect(readBy(shape, body)).toBe("read");
}

describe("a reviewer's sign-in on a store build", () => {
  it("signs in on a production backend with the review address and its fixed code, as the build asks and reads the answer, and again to the same account", async () => {
    const backend = await startBackend({ deployment: "production", reviewLogin: REVIEW });
    backends.push(backend);
    const start = (): ReturnType<TestBackend["send"]> => backend.send(json("POST", String(frozen.auth.authPaths.emailStart), { email: REVIEW.email }));
    const verify = (challenge: string): ReturnType<TestBackend["send"]> =>
      backend.send(json("POST", String(frozen.auth.authPaths.emailVerify), { challenge, code: REVIEW.code }));
    const challengeOf = (answer: { readonly json: unknown }): string => (answer.json as { challenge: string }).challenge;

    expect(readBy(frozen.auth.emailStartBodySchema, { email: REVIEW.email })).toBe("read");
    const first = await start();
    expect(first.status).toBe(200);
    expect(readBy(frozen.auth.emailStartedSchema, first.json)).toBe("read");
    expect(readBy(frozen.auth.emailVerifyBodySchema, { challenge: challengeOf(first), code: REVIEW.code })).toBe("read");
    const signedIn = await verify(challengeOf(first));
    expect(signedIn.status).toBe(200);
    expect(readBy(frozen.auth.signedInSchema, signedIn.json)).toBe("read");
    // The second sign-in, after a sign-out: the same account.
    const second = await verify(challengeOf(await start()));
    expect((second.json as { user: string }).user).toBe((signedIn.json as { user: string }).user);
  });
});

/** What a store build sends and reads of the account once signed in, to the real backend with the real crypto core: every body written out as the build writes it. */
describe("a reviewer's account on a store build", () => {
  it("opens an account, registers its phone, keeps the recovery wrap, joins another device with the words, and reads usage, every answer as the shipped schema reads it", async () => {
    const backend = await startBackend({ deployment: "staging", reviewLogin: WALK, core: await realCore("staging"), blobs: memoryStore() });
    backends.push(backend);
    const crypto = await instance("staging");
    const phone = crypto.createDevDevice();

    // The sign-in, the build's literal bodies on the build's paths; the device names its identity as the build does.
    const signIn = async (identity: Uint8Array): Promise<SignedIn> => {
      const started = await backend.send(json("POST", String(frozen.auth.authPaths.emailStart), { email: WALK.email }));
      const challenge = (started.json as { challenge: string }).challenge;
      const body = { challenge, code: WALK.code, identity: encodeBase64url(identity) };
      expect(readBy(frozen.auth.emailVerifyBodySchema, body)).toBe("read");
      const answer = await backend.send(json("POST", String(frozen.auth.authPaths.emailVerify), body));
      expect(readBy(frozen.auth.signedInSchema, answer.json)).toBe("read");
      const parsed = answer.json as { session: string; backendToken: string; edgeToken: string; expires: number; user: string };
      return { session: parsed.session, token: parsed.backendToken, edgeToken: parsed.edgeToken, expires: parsed.expires, user: parsed.user };
    };
    const user = await signIn(phone.info().identity);

    // post_bundle_head: the first head, which opens the account.
    const { head } = ok(phone.genesis({ at: backend.clock.now, epochs: SCOPES.map((scope) => ({ scope, epoch: 1, from: backend.clock.now })) }));
    const headBody = { head: encodeBase64url(head) };
    sentBy("post_bundle_head", headBody);
    const posted = await backend.send(json("POST", "/v1/bundle", headBody, [bearer(user.token)]));
    expect(seen("post_bundle_head", posted)).toEqual({ status: 200, body: "read" });
    const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
    const person: Person = { backend, crypto, device: phone, user, account: opened.account, heads: [head], chain: opened.chain, epochs: [] };

    // put_device: the phone registers itself.
    const phoneId = encodeBase64url(phone.info().id);
    sentBy("put_device", { platform: "ios" });
    const registered = await backend.send(proven(person, json("PUT", `/v1/devices/${phoneId}`, { platform: "ios" })));
    expect(seen("put_device", registered)).toEqual({ status: 200, body: "read" });
    expect(registered.json).toMatchObject({ device: phoneId, platform: "ios" });

    // put_ark_wrap: the words are made and their wrap kept.
    const { words, wrap } = phone.recovery(person.chain);
    sentBy("put_ark_wrap", { wrap: encodeBase64url(wrap) });
    const kept = await backend.send(proven(person, json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(wrap) })));
    expect(seen("put_ark_wrap", kept)).toEqual({ status: 200, body: "read" });

    // The reviewer's second install: signs in, fetches the wrap and the chain, opens the wrap with the words, adds itself in a head and registers.
    const joining = crypto.createDevDevice();
    const second = await signIn(joining.info().identity);
    const fetchedWrap = await backend.send({ method: "GET", target: "/v1/ark-wrap", headers: [bearer(second.token)] });
    expect(seen("get_ark_wrap", fetchedWrap)).toEqual({ status: 200, body: "read" });
    const chainAnswer = await backend.send({ method: "GET", target: "/v1/bundle", headers: [bearer(second.token)] });
    expect(seen("get_bundle", chainAnswer)).toEqual({ status: 200, body: "read" });
    const heads = ((chainAnswer.json?.heads ?? []) as string[]).map((text) => new Uint8Array(Buffer.from(text, "base64url")));
    const chain = ok(crypto.openChain({ heads, pinned: { account: person.account } })).chain;
    const recovered = ok(crypto.recoverDevDevice({ chain, words, wrap: new Uint8Array(Buffer.from(String(fetchedWrap.json?.wrap), "base64url")) })).device;
    const last = heads.at(-1) ?? new Uint8Array();
    const decoded = ok(crypto.decodeObject("bundle", last));
    const vault = (decoded.object.ext as TapeMap | undefined)?.vault;
    const joinedHead = ok(
      recovered.signHead({
        seq: (decoded.object.seq as number) + 1,
        account: person.account,
        prev: decoded.id,
        at: backend.clock.now,
        devices: [...(decoded.object.devices as TapeMap[]), recovered.deviceEntry()].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array)),
        scopes: decoded.object.scopes as TapeMap[],
        // The vault's security version goes on in every head after one that carried it.
        ...(vault === undefined ? {} : { ext: { vault } }),
      }),
    ).head;
    const joinBody = { head: encodeBase64url(joinedHead) };
    sentBy("post_bundle_head", joinBody);
    const joined = await backend.send(json("POST", "/v1/bundle", joinBody, [bearer(second.token)]));
    expect(seen("post_bundle_head", joined)).toEqual({ status: 200, body: "read" });
    ok(chain.extend(joinedHead));
    const newcomer: Person = { ...person, device: recovered, user: second, heads: [...heads, joinedHead], chain };
    const newcomerId = encodeBase64url(recovered.info().id);
    sentBy("put_device", { platform: "android" });
    const joinedDevice = await backend.send(proven(newcomer, json("PUT", `/v1/devices/${newcomerId}`, { platform: "android" })));
    expect(seen("put_device", joinedDevice)).toEqual({ status: 200, body: "read" });

    // The Settings screens: devices, usage, the epochs.
    const devices = await backend.send(asApp(newcomer, request("GET", "/v1/devices")));
    expect(seen("get_devices", devices)).toEqual({ status: 200, body: "read" });
    const listed = (devices.json?.devices ?? []) as { device: string; platform: string }[];
    expect(listed.map((each) => [each.device, each.platform]).sort()).toEqual(
      [
        [phoneId, "ios"],
        [newcomerId, "android"],
      ].sort(),
    );
    const usage = await backend.send(asApp(newcomer, request("GET", "/v1/usage")));
    expect(seen("get_usage", usage)).toEqual({ status: 200, body: "read" });
    expect(Object.keys(usage.json ?? {}).sort()).toEqual(["extra", "files", "limit", "memory", "reserve", "used"]);
    const epochs = await backend.send(asApp(newcomer, request("GET", "/v1/epochs")));
    expect(seen("get_epochs", epochs)).toEqual({ status: 200, body: "read" });
  });
});
