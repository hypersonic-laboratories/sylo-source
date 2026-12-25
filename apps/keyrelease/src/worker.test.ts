// The key-release Worker end to end in workerd: requests over its binding, as your Sylo's object and the edge Worker make them, to the
// per-person object of the account they name, which fetches the chain and deposits from a backend that checks every request as the real one
// does, redeems in the crypto core and releases to an activation that opens the release with the Worker's public key.
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Activation } from "@sylo/crypto";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeBindingRequest } from "@sylo/protocol/keyrelease/binding";
import { afterEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { addressOf } from "./address.ts";
import {
  foundIn,
  HOUR,
  MASTER_BYTE,
  MINUTE,
  ok,
  SERVICE_SEED_BYTE,
  TEST_BACKEND_URL,
  TestBackend,
  TestBrowser,
  TestPerson,
  textsOf,
  watchConsole,
  workerKeys,
} from "./test-backend.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const keys = workerKeys(crypto);

/** Sends the Worker's requests for the backend's address to `backend`; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface Sent {
  readonly status: number;
  readonly json: Record<string, unknown>;
}

async function call(method: string, target: string, body?: unknown): Promise<Sent> {
  const response = await SELF.fetch(`https://keyrelease.internal${target}`, {
    method,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

function b64(bytes: Uint8Array): string {
  return encodeBase64url(bytes);
}

/** The next occurrence of a schedule naming one UTC time of day, between one and two minutes from now: due now, after the object began. */
function upcoming(): { readonly at: number; readonly occurrence: number } {
  const occurrence = Math.ceil((Date.now() + MINUTE) / MINUTE) * MINUTE;
  return { at: Math.floor((occurrence % (24 * HOUR)) / MINUTE), occurrence };
}

/** The zone's local date and time of day at `instant`, to the minute, as one text. */
function wallText(tz: string, instant: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).format(instant);
}

/** The minutes after local midnight the zone's clock shows at `instant`: a schedule's time of day for it. */
function wallMinutes(tz: string, instant: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric" }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return part("hour") * 60 + part("minute");
}

/** Whether the zone's clock showed the wall time of `instant` before: within the hours behind it, as a clock put back repeats an hour. */
function repeatsEarlier(tz: string, instant: number): boolean {
  const shown = wallText(tz, instant);
  for (let behind = 15 * MINUTE; behind <= 3 * HOUR; behind += 15 * MINUTE) {
    if (wallText(tz, instant - behind) === shown) {
      return true;
    }
  }
  return false;
}

/** A person, their backend, a routine due now with its deposit there, and a stamp from their device: everything a redemption needs. */
async function routineDue() {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  const { at, occurrence } = upcoming();
  const routine = person.routine(at);
  backend.putDeposit(person, routine.intent, person.deposit(routine.intent, keys.recipientPk));
  const activation = crypto.createActivation();
  expect((await stamp(person, activation)).status).toBe(200);
  return { person, backend, routine, occurrence, activation };
}

function stamp(person: TestPerson, activation: Activation, nbf?: number): Promise<Sent> {
  return call("POST", `/v1/stamp/${person.accountText}`, { intent: b64(person.session(activation.id, nbf)) });
}

function redeem(
  person: TestPerson,
  body: { intent: Uint8Array; activation: Activation; occurrence?: number; parent?: Uint8Array; proof?: Uint8Array },
): Promise<Sent> {
  return call("POST", `/v1/redeem/${person.accountText}`, {
    intent: b64(body.intent),
    activation: b64(body.activation.keyObject),
    ...(body.occurrence === undefined ? {} : { occurrence: body.occurrence }),
    ...(body.parent === undefined ? {} : { parent: b64(body.parent) }),
    ...(body.proof === undefined ? {} : { proof: b64(body.proof) }),
  });
}

/** Opens a release as your Sylo's object does (crypto objects spec, rule 86), with the Worker's key a build carries. */
function open(person: TestPerson, activation: Activation, intent: Uint8Array, sent: Sent, parent?: Uint8Array) {
  const receipt = decodeBase64url(String(sent.json.receipt)) ?? new Uint8Array();
  const release = decodeBase64url(String(sent.json.release)) ?? new Uint8Array();
  const chain = ok(crypto.openChain({ heads: person.heads, pinned: null })).chain;
  const opened = activation.openRelease({ chain, keyreleasePk: keys.signPk, receipt, intent, release, ...(parent === undefined ? {} : { parent }) });
  return { opened, receipt: ok(crypto.decodeObject("receipt", receipt)).object };
}

describe("the binding's requests", () => {
  it("are refused before any object sees them when their target, route, size, account or body breaks rule 26", async () => {
    const person = new TestPerson();
    const account = person.accountText;
    expect(await call("GET", `/v1/state/${account}/x`)).toEqual({ status: 404, json: { error: "not_found" } });
    expect(await call("POST", `/v1/state/${account}`)).toEqual({ status: 404, json: { error: "not_found" } });
    expect(await call("GET", `/v1/state/${account.slice(1)}`)).toEqual({ status: 400, json: { error: "invalid_request" } });
    expect(await call("POST", `/v1/stamp/${account}`, "[1]")).toEqual({ status: 400, json: { error: "malformed" } });
    expect(await call("POST", `/v1/stamp/${account}`, { intent: "AA", heads: [] })).toEqual({ status: 400, json: { error: "invalid_request" } });
    expect(await call("GET", `/v1/heads/${account}?limit=0`)).toEqual({ status: 400, json: { error: "invalid_request" } });
    expect(await call("POST", `/v1/redeem/${account}`, "x".repeat(16_385))).toEqual({ status: 413, json: { error: "too_large" } });
  });
});

describe("a redemption", () => {
  it("releases nothing for an account whose Sylo lives on a computer, whatever deposit the backend still holds", async () => {
    const { person, routine, occurrence, activation } = await routineDue();
    person.homeHead();
    expect(await redeem(person, { intent: routine.intent, activation, occurrence })).toEqual({ status: 409, json: { error: "home_account" } });
  });

  it("releases a due occurrence to the activation that asks, with a receipt its key signed, and serves a retry the kept receipt", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const first = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(first.status).toBe(200);
    expect(first.json.retry).toBe(false);
    const { opened, receipt } = open(person, activation, routine.intent, first);
    expect(ok(opened).released).toEqual([{ scope: "core", epoch: 1 }]);
    expect(receipt).toMatchObject({ seq: 1, due: occurrence, aud: activation.id, intent: routine.id });

    // A retry from the same activation redeems again and gets the same receipt and release.
    const again = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(again.json).toEqual({ ...first.json, retry: true });
    // Every request fetched the chain and the deposit afresh, signed with the Worker's key.
    expect(backend.answered.filter((entry) => entry.target.startsWith("/v1/deposits/")).map((entry) => entry.status)).toEqual([200, 200]);

    // A new activation, as after a restart, gets a release of its own, the next in the account's receipt chain.
    const next = crypto.createActivation();
    const third = await redeem(person, { intent: routine.intent, activation: next, occurrence });
    expect(open(person, next, routine.intent, third).receipt).toMatchObject({ seq: 2, due: occurrence, aud: next.id });
    const state = await call("GET", `/v1/state/${person.accountText}`);
    expect(state.json).toMatchObject({
      receipts: { seq: 2, id: b64(ok(crypto.decodeObject("receipt", decodeBase64url(String(third.json.receipt)) ?? new Uint8Array())).id) },
    });
  });

  // The clock is pinned: a zone's clock moves with the date, so a run on the real one passes or fails by the hour it happens to start in. The
  // instants are the ones that gave a zone trouble: the first and the second pass of an hour the clocks repeat (Europe, 25 October 2026, 01:00
  // UTC), the minutes before and after the clocks skip an hour (Europe, 29 March 2026, 01:00 UTC; an occurrence is an instant, so none falls in
  // the skipped hour itself, which the spec's vectors cover), a UTC midnight, and an ordinary day.
  describe.each([
    ["an ordinary day", Date.UTC(2026, 9, 21, 9, 0, 30)],
    ["the first pass of an hour Europe's clocks repeat", Date.UTC(2026, 9, 25, 0, 30, 30)],
    ["the second pass of that hour", Date.UTC(2026, 9, 25, 1, 0, 30)],
    ["the minutes before Europe's clocks skip an hour", Date.UTC(2026, 2, 29, 0, 57, 30)],
    ["the minutes after it", Date.UTC(2026, 2, 29, 1, 0, 30)],
    ["a UTC midnight", Date.UTC(2026, 9, 24, 23, 59, 30)],
  ])("on %s", (_name, pinned) => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("releases a due occurrence of a routine in a zone a phone reports by a name this runtime spells otherwise, or in another case", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(pinned);
      for (const tz of ["Asia/Kolkata", "Europe/Kyiv", "America/Argentina/Buenos_Aires", "Etc/UTC", "Asia/Calcutta", "europe/madrid"]) {
        const person = new TestPerson();
        const backend = new TestBackend(person);
        serve(backend);
        const { occurrence } = upcoming();
        const routine = person.routine(0, { schedule: { tz, at: [wallMinutes(tz, occurrence)] } });
        backend.putDeposit(person, routine.intent, person.deposit(routine.intent, keys.recipientPk));
        const activation = crypto.createActivation();
        expect((await stamp(person, activation)).status).toBe(200);
        const sent = await redeem(person, { intent: routine.intent, activation, occurrence });
        if (repeatsEarlier(tz, occurrence)) {
          // The instant is the second time the zone's clock shows this wall time, which names the first (rule 9), an hour before this one.
          expect(sent, tz).toEqual({ status: 403, json: { error: "not_an_occurrence" } });
        } else {
          expect(sent.status, tz).toBe(200);
          expect(open(person, activation, routine.intent, sent).receipt, tz).toMatchObject({ seq: 1, due: occurrence, aud: activation.id });
        }
      }
    });
  });

  it("is run on the instants it names: the second pass of a repeated hour is one of them, and the first is not", () => {
    const second = Date.UTC(2026, 9, 25, 1, 2);
    expect(repeatsEarlier("Europe/Kyiv", second)).toBe(true);
    expect(repeatsEarlier("Europe/Madrid", second)).toBe(true);
    expect(repeatsEarlier("Europe/Kyiv", second - HOUR)).toBe(false);
    expect(repeatsEarlier("Asia/Kolkata", second)).toBe(false);
    expect(repeatsEarlier("Etc/UTC", second)).toBe(false);
  });

  it("releases a monthly routine's due occurrence on a date it names, and refuses the day after, which it doesn't", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const { at, occurrence } = upcoming();
    const routine = person.routine(0, { schedule: { tz: "UTC", at: [at], dates: [new Date(occurrence).getUTCDate()] } });
    backend.putDeposit(person, routine.intent, person.deposit(routine.intent, keys.recipientPk));
    const activation = crypto.createActivation();
    expect((await stamp(person, activation)).status).toBe(200);
    expect((await redeem(person, { intent: routine.intent, activation, occurrence: occurrence + 24 * HOUR })).json).toEqual({ error: "not_an_occurrence" });
    const sent = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(sent.status).toBe(200);
    expect(open(person, activation, routine.intent, sent).receipt).toMatchObject({ seq: 1, due: occurrence, aud: activation.id });
  });

  it("refuses a routine whose schedule names both weekdays and dates of the month, and one whose dates break their row", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const { at, occurrence } = upcoming();
    const date = new Date(occurrence).getUTCDate();
    const activation = crypto.createActivation();
    expect((await stamp(person, activation)).status).toBe(200);
    for (const members of [{ days: [1, 2, 3, 4, 5, 6, 7], dates: [date] }, { dates: [] }, { dates: [-1, date] }, { dates: [32] }]) {
      const routine = person.routine(0, { schedule: { tz: "UTC", at: [at], ...members } });
      backend.putDeposit(person, routine.intent, person.deposit(routine.intent, keys.recipientPk));
      expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json, JSON.stringify(members)).toEqual({ error: "invalid_schedule" });
    }
  });

  it("takes four releases per occurrence, then refuses; and counts each occurrence once against the root's releases", async () => {
    const { person, routine, occurrence } = await routineDue();
    for (let made = 0; made < 4; made += 1) {
      expect((await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence })).status).toBe(200);
    }
    expect((await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence })).json).toEqual({
      error: "budget_exhausted",
    });
  });

  it("refuses in rule 30's order, with each step's code", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const at = person.accountText;
    expect(await call("POST", `/v1/redeem/${at}`, { intent: b64(routine.intent), activation: b64(new Uint8Array(8)), occurrence })).toMatchObject({
      status: 400,
      json: { error: "activation_refused" },
    });
    expect((await redeem(person, { intent: routine.intent, activation })).json).toEqual({ error: "invalid_request" });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence: occurrence + MINUTE })).json).toEqual({ error: "not_an_occurrence" });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence: occurrence + 24 * HOUR })).json).toEqual({ error: "not_due" });
    // An occurrence of yesterday's, after the root's nbf but before this object's storage began.
    const older = person.routine(Math.floor((occurrence % (24 * HOUR)) / MINUTE), { nbf: Date.now() - 48 * HOUR });
    expect((await redeem(person, { intent: older.intent, activation, occurrence: occurrence - 24 * HOUR })).json).toEqual({ error: "too_late" });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence, parent: routine.id })).json).toEqual({
      error: "intent_refused",
      detail: "wrong_parent",
    });
    backend.deleteDeposit(person, routine.intent);
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "no_deposit" });
    backend.putDeposit(person, routine.intent, person.deposit(routine.intent, crypto.importKeyRelease(new Uint8Array(32).fill(6)).recipientPk));
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "deposit_refused", detail: "wrong_recipient" });
    backend.setDown(true);
    expect(await redeem(person, { intent: routine.intent, activation, occurrence })).toEqual({ status: 503, json: { error: "unavailable" } });
  });

  it("pauses a routine after 72 hours without a stamp from a device the chain lists, and a task runs on regardless", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const { at, occurrence } = upcoming();
    const routine = person.routine(at);
    backend.putDeposit(person, routine.intent, person.deposit(routine.intent, keys.recipientPk));
    const activation = crypto.createActivation();
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "inactive" });
    // Only a session intent is a stamp: a routine intent, which a device signs once and the backend keeps, says nothing of use.
    expect(await call("POST", `/v1/stamp/${person.accountText}`, { intent: b64(routine.intent) })).toEqual({
      status: 403,
      json: { error: "stamp_refused", detail: "wrong_audience" },
    });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "inactive" });
    // A stamp from a device the chain lists ends the pause.
    expect((await stamp(person, activation)).json).toEqual({ pin: { seq: 0, id: b64(person.chain.last().head) } });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(200);

    const task = person.task();
    backend.putDeposit(person, task.intent, person.deposit(task.intent, keys.recipientPk));
    expect((await redeem(person, { intent: task.intent, activation, occurrence })).json).toEqual({ error: "invalid_request" });
    const released = await redeem(person, { intent: task.intent, activation });
    expect(released.status).toBe(200);
    expect((await redeem(person, { intent: task.intent, activation })).json).toMatchObject({ retry: true });
    expect((await redeem(person, { intent: task.intent, activation: crypto.createActivation() })).status).toBe(200);
    expect((await redeem(person, { intent: task.intent, activation: crypto.createActivation() })).json).toEqual({ error: "budget_exhausted" });
  });

  it("refuses an intent a device cancelled through the cancel route, and a renewal of it", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const renewal = person.renewal(routine.id);
    backend.putDeposit(person, renewal.intent, person.deposit(renewal.intent, keys.recipientPk));
    const renewed = await redeem(person, { intent: renewal.intent, activation, occurrence, parent: routine.intent });
    expect(renewed.json).toMatchObject({ retry: false });
    expect(open(person, activation, renewal.intent, renewed, routine.intent).receipt).toMatchObject({ intent: renewal.id });
    const cancelled = await call("POST", `/v1/cancel/${person.accountText}`, { cancel: b64(person.cancel({ routine: routine.routine })) });
    expect(cancelled.json).toEqual({ pin: { seq: 0, id: b64(person.chain.last().head) }, cancel: "recorded" });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "intent_refused", detail: "cancelled" });
    expect((await redeem(person, { intent: renewal.intent, activation, occurrence, parent: routine.intent })).json).toEqual({
      error: "intent_refused",
      detail: "cancelled",
    });
  });

  it("keeps the cancel of a routine, a task and one intent through a pin reset, and refuses each one's intents and renewals before and after it", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const deposited = (signed: { readonly intent: Uint8Array; readonly id: Uint8Array }) => {
      backend.putDeposit(person, signed.intent, person.deposit(signed.intent, keys.recipientPk));
      return signed;
    };
    const named = b64(new Uint8Array(16).fill(7));
    const task = deposited(person.task({ task: named }));
    // Another intent for the same task: the cancel names the task, so it stops this one too.
    const again = deposited(person.task({ task: named }));
    const alone = deposited(person.task());
    const kept = deposited(person.task());
    const renewed = [routine, task, alone].map((parent) => ({ parent: parent.intent, ...deposited(person.renewal(parent.id)) }));
    const asked = [
      { intent: routine.intent, activation, occurrence },
      ...[task, again, alone].map((each) => ({ intent: each.intent, activation })),
      ...renewed.map((each, i) => ({ intent: each.intent, activation, parent: each.parent, ...(i === 0 ? { occurrence } : {}) })),
    ];
    for (const each of asked) {
      expect((await redeem(person, each)).status).toBe(200);
    }
    for (const target of [{ routine: routine.routine }, { task: named }, { intent: alone.id }]) {
      const cancelled = await call("POST", `/v1/cancel/${person.accountText}`, { cancel: b64(person.cancel(target)) });
      expect(cancelled.json).toMatchObject({ cancel: "recorded" });
    }
    const refused = async () => {
      for (const each of asked) {
        expect((await redeem(person, each)).json).toEqual({ error: "intent_refused", detail: "cancelled" });
      }
      // One nobody cancelled still opens, so the refusals are the cancels'.
      expect((await redeem(person, { intent: kept.intent, activation })).status).toBe(200);
    };
    await refused();
    // What a pin reset does to the object's storage: it clears the heads and leaves the rest. The restart is a call of its own, as an abort drops the writes beside it.
    const object = () => env.PERSON.get(env.PERSON.idFromName(addressOf(person.account)));
    await runInDurableObject(object(), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM heads");
    });
    await runInDurableObject(object(), (_instance, state) => {
      state.abort("a pin reset");
    }).catch(() => undefined);
    const count = (table: string) =>
      runInDurableObject(object(), (_instance, state) => [...state.storage.sql.exec(`SELECT count(*) AS n FROM ${table}`)][0]?.n);
    expect([await count("heads"), await count("cancels")]).toEqual([0, 3]);
    await refused();
  });

  it("keeps a web device's retire beside the cancels and reads it for no intent, though a task is named as the device is", async () => {
    const { person, backend, activation } = await routineDue();
    const named = b64(new Uint8Array(16).fill(5));
    const task = person.task({ task: named });
    backend.putDeposit(person, task.intent, person.deposit(task.intent, keys.recipientPk));
    await runInDurableObject(env.PERSON.get(env.PERSON.idFromName(addressOf(person.account))), (_instance, state) => {
      state.storage.sql.exec("INSERT INTO cancels (names, target) VALUES ('device', ?)", named);
    });
    // a retire of a device is no cancel of the task of the same name
    expect((await redeem(person, { intent: task.intent, activation })).status).toBe(200);
    // while the cancel of the task is
    const cancelled = await call("POST", `/v1/cancel/${person.accountText}`, { cancel: b64(person.cancel({ task: named })) });
    expect(cancelled.json).toMatchObject({ cancel: "recorded" });
  });

  it("is served for the account its address names alone: another person's intent at your address is refused", async () => {
    const ana = new TestPerson();
    const ben = new TestPerson();
    const backend = new TestBackend(ana, ben);
    serve(backend);
    const { at, occurrence } = upcoming();
    const routine = ana.routine(at);
    backend.putDeposit(ana, routine.intent, ana.deposit(routine.intent, keys.recipientPk));
    const activation = crypto.createActivation();
    expect((await stamp(ben, activation)).status).toBe(200);
    expect((await redeem(ben, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "intent_refused", detail: "wrong_account" });
  });

  it("is never made by an object named for another slot of the account: a redeem put to `<account>.other` is refused before anything is fetched or kept", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const own = await call("GET", `/v1/state/${person.accountText}`);
    const asked = backend.answered.length;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const body = JSON.stringify({ intent: b64(routine.intent), activation: b64(activation.keyObject), occurrence });

    // The binding names an account, never a slot: a path that names one is refused before any object.
    expect(await call("POST", `/v1/redeem/${person.accountText}.other`, body)).toEqual({ status: 400, json: { error: "invalid_request" } });

    // The very request the binding passes to `<account>.main`, put to the object of the same account's slot `other`.
    const decoded = decodeBindingRequest({ method: "POST", target: `/v1/redeem/${person.accountText}`, body });
    if (!decoded.ok || decoded.route !== "redeem") {
      throw new Error("the binding refused a redeem it takes");
    }
    const other = env.PERSON.get(env.PERSON.idFromName(`${person.accountText}.other`));
    expect(await other.serve({ route: "redeem", body: decoded.body })).toEqual({ status: 400, body: { error: "invalid_request" } });
    expect(await other.serve({ route: "stamp", body: { intent: person.session(activation.id) } })).toEqual({ status: 400, body: { error: "invalid_request" } });

    // The one line written is the binding's, content-free: no account, intent or key object.
    const written = [...log.mock.calls, ...error.mock.calls].map(([line]) => String(line));
    expect(written.map((line) => JSON.parse(line))).toEqual([{ event: "binding", status: 400, code: "invalid_request", ms: expect.any(Number) }]);
    for (const secret of [person.accountText, b64(routine.intent), b64(activation.keyObject)]) {
      expect(written.join("\n")).not.toContain(secret);
    }

    // Nothing was fetched or logged with the backend, and the account's own object is as it was.
    expect(backend.answered.length).toBe(asked);
    expect(backend.releasesLogged(person)).toEqual([]);
    expect(await call("GET", `/v1/state/${person.accountText}`)).toEqual(own);
    // The other slot's object kept nothing but the instant its storage began: every table it made is empty.
    const kept = await runInDurableObject(other, (_instance, state) => {
      const tables = [
        ...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'"),
      ];
      return {
        rows: Object.fromEntries(tables.map(({ name }) => [name, [...state.storage.sql.exec(`SELECT count(*) AS n FROM "${String(name)}"`)][0]?.n])),
        keys: [...state.storage.kv.list()].map(([key]) => key),
      };
    });
    expect(Object.keys(kept.rows)).toEqual(
      expect.arrayContaining(["heads", "cancels", "roots", "served", "stamps", "unlogged", "spent", "lockpw", "lockpw_seen"]),
    );
    expect(Object.values(kept.rows).every((n) => n === 0)).toBe(true);
    expect(kept.keys).toEqual(["since"]);
  });

  it("takes two requests for one occurrence one at a time: one release, then the kept receipt", async () => {
    const { person, routine, occurrence, activation } = await routineDue();
    const both = await Promise.all([1, 2].map(() => redeem(person, { intent: routine.intent, activation, occurrence })));
    expect(both.map((sent) => sent.json.retry).sort()).toEqual([false, true]);
    expect(both[0]?.json.receipt).toBe(both[1]?.json.receipt);
  });

  it("serves a retry after a restart from what its storage kept", async () => {
    const { person, routine, occurrence, activation } = await routineDue();
    const first = await redeem(person, { intent: routine.intent, activation, occurrence });
    const stub = env.PERSON.get(env.PERSON.idFromName(addressOf(person.account)));
    await runInDurableObject(stub, (_instance, state) => {
      state.abort("a restart");
    }).catch(() => undefined);
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ ...first.json, retry: true });
  });
});

describe("a release's entry in the Unlock Log", () => {
  const stateOf = (person: TestPerson) => call("GET", `/v1/state/${person.accountText}`);
  const restart = (person: TestPerson) =>
    runInDurableObject(env.PERSON.get(env.PERSON.idFromName(addressOf(person.account))), (_instance, state) => {
      state.abort("a restart");
    }).catch(() => undefined);

  it("is made by the Worker through the backend before it answers, and the head the devices are told is the logged one", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const first = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(first.json).toMatchObject({ retry: false, logged: true });
    // The receipt the answer carries is in the log already, once, and the head told is that receipt.
    const receipt = decodeBase64url(String(first.json.receipt)) ?? new Uint8Array();
    expect(backend.releasesLogged(person)).toEqual([receipt]);
    expect((await stateOf(person)).json).toMatchObject({ receipts: { seq: 1, id: b64(ok(crypto.decodeObject("receipt", receipt)).id) } });
    // A retry is answered from what was kept, and logs nothing more.
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ ...first.json, retry: true });
    expect(backend.releasesLogged(person)).toHaveLength(1);
  });

  it("is made before anything is answered or told: a backend that cannot take it gets no release out of the Worker", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    backend.releaseStatus = 503;
    const refused = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(refused).toMatchObject({ status: 503, json: { error: "unavailable" } });
    expect(refused.json.receipt).toBeUndefined();
    expect(backend.releasesLogged(person)).toEqual([]);
    // The devices are told of no receipt: the head they read never runs ahead of the log.
    expect((await stateOf(person)).json.receipts).toBeUndefined();

    // A full log is the same: nothing is released past it.
    backend.releaseStatus = 403;
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
    expect((await stateOf(person)).json.receipts).toBeUndefined();

    // The backend is back: the receipt made meanwhile is handed over, then answered as the kept one, once in the log.
    backend.releaseStatus = undefined;
    const answered = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(answered).toMatchObject({ status: 200, json: { retry: true, logged: true } });
    const receipt = decodeBase64url(String(answered.json.receipt)) ?? new Uint8Array();
    expect(backend.releasesLogged(person)).toEqual([receipt]);
    expect((await stateOf(person)).json).toMatchObject({ receipts: { seq: 1 } });
    expect(ok(open(person, activation, routine.intent, answered).opened).released).toEqual([{ scope: "core", epoch: 1 }]);
  });

  it("is handed over by the next request after a restart that cut off the first, and a later receipt is logged after it", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    backend.releaseStatus = 503;
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
    await restart(person);
    // A restart with a receipt of this version waiting tells the devices no head: the head made is this version's, not an older Worker's (the guard in `#begin`).
    expect((await stateOf(person)).json.receipts).toBeUndefined();
    backend.releaseStatus = undefined;
    // Another activation asks first, as after an eviction: the receipt made for the first is logged, then its own, in order.
    const next = crypto.createActivation();
    expect((await stamp(person, next)).status).toBe(200);
    const second = await redeem(person, { intent: routine.intent, activation: next, occurrence });
    expect(second).toMatchObject({ status: 200, json: { retry: false, logged: true } });
    expect(backend.releasesLogged(person).map((receipt) => ok(crypto.decodeObject("receipt", receipt)).object.seq)).toEqual([1, 2]);
    expect((await stateOf(person)).json).toMatchObject({ receipts: { seq: 2 } });
  });

  const posts = (backend: TestBackend) => backend.answered.filter((each) => each.target === "/v1/releases").length;

  it("hands a receipt an older Worker made, and the backend does not hold, over again when it is served, and answers `logged` only with the backend's 200", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const first = await redeem(person, { intent: routine.intent, activation, occurrence });
    // The storage of a Worker from before: a receipt made, no head told. The backend holds nothing of it, as when the older Worker's object had not yet logged it.
    backend.logged.clear();
    await runInDurableObject(env.PERSON.get(env.PERSON.idFromName(addressOf(person.account))), (_instance, state) => {
      state.storage.kv.delete("published");
    });
    await restart(person);
    const before = posts(backend);
    const kept = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(kept.json).toEqual({ receipt: first.json.receipt, release: first.json.release, retry: true, logged: true });
    expect(posts(backend) - before).toBe(1);
    expect(backend.releasesLogged(person)).toEqual([decodeBase64url(String(first.json.receipt))]);
    // Taken as told for the head the devices are told; the next receipt follows it, in the log as well.
    expect((await stateOf(person)).json).toMatchObject({ receipts: { seq: 1 } });
    const second = await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence });
    expect(second.json).toMatchObject({ retry: false, logged: true });
    expect(backend.releasesLogged(person)).toHaveLength(2);
  });

  it("never answers `logged` for a kept receipt the backend does not hold: after a rollback and a roll-forward the retry hands it over, or is a 503", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const first = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(first.json).toMatchObject({ logged: true });
    // As after a rollback: a receipt above the point where this version began to log, which the Worker that made it never handed to the backend.
    backend.logged.clear();
    const before = posts(backend);
    backend.releaseStatus = 503;
    const down = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(down).toMatchObject({ status: 503, json: { error: "unavailable" } });
    expect(down.json.receipt).toBeUndefined();
    expect(backend.releasesLogged(person)).toEqual([]);
    backend.releaseStatus = undefined;
    const retry = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(retry.json).toEqual({ ...first.json, retry: true });
    expect(posts(backend) - before).toBe(2);
    expect(backend.releasesLogged(person)).toEqual([decodeBase64url(String(first.json.receipt))]);
  });

  describe("the Worker's own lines", () => {
    const spies: { log?: MockInstance<typeof console.log>; error?: MockInstance<typeof console.error> } = {};
    const written = () => [...(spies.log?.mock.calls ?? []), ...(spies.error?.mock.calls ?? [])];
    /** The Worker's lines of one event, from both console levels. */
    function lines(event: string): Record<string, unknown>[] {
      return written()
        .map(([line]) => (typeof line === "string" ? line : ""))
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.event === event);
    }

    it("say a receipt the backend refused for good, with its codes, as an error; and a pause as a plain line; and never the receipt", async () => {
      const { person, backend, routine, occurrence, activation } = await routineDue();
      spies.log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      spies.error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      backend.releaseStatus = 503;
      expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
      expect(lines("keyrelease.release_unlogged")).toEqual([{ event: "keyrelease.release_unlogged", seq: 1, status: 503, code: "unavailable" }]);
      expect(lines("keyrelease.release_refused")).toEqual([]);

      // A build whose key set lacks the Worker's key: no retry mends it, and the edge sees only a 503.
      backend.releaseStatus = 403;
      backend.releaseRefusal = { error: "receipt_refused", detail: "unknown_key" };
      expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
      expect(lines("keyrelease.release_refused")).toEqual([
        { event: "keyrelease.release_refused", seq: 1, status: 403, code: "receipt_refused", detail: "unknown_key" },
      ]);
      expect(spies.error?.mock.calls.filter(([line]) => String(line).includes("release_refused"))).toHaveLength(1);

      // Content-free: no line holds the receipt, the account or an intent.
      const all = JSON.stringify(written());
      expect(all).not.toContain(person.accountText);
      expect(all).not.toContain(b64(routine.intent));
    });
  });

  it("counts a release toward the budgets once it can be answered: a backend that cannot log shortens no routine's four releases, however many activations ask", async () => {
    const { person, backend, routine, occurrence } = await routineDue();
    backend.releaseStatus = 503;
    for (let asked = 0; asked < 6; asked += 1) {
      expect((await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence })).json).toEqual({ error: "unavailable" });
    }
    backend.releaseStatus = undefined;
    // One receipt was made and none answered: all four releases of the occurrence are still to be had, and the log holds the chain in order.
    for (let made = 0; made < 4; made += 1) {
      expect((await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence })).status).toBe(200);
    }
    expect((await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence })).json).toEqual({ error: "budget_exhausted" });
    expect(backend.releasesLogged(person).map((receipt) => ok(crypto.decodeObject("receipt", receipt)).object.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("makes nothing while a receipt waits for its entry: thirty activations against a log that cannot take it, then one success, leave two entries for one answered release", async () => {
    const { person, backend, routine, occurrence } = await routineDue();
    backend.releaseStatus = 403;
    for (let asked = 0; asked < 30; asked += 1) {
      expect((await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence })).json).toEqual({ error: "unavailable" });
    }
    // The first ask made a receipt it could not hand over; the other twenty-nine made none, so none can reach the log when it can take them.
    expect(backend.releasesLogged(person)).toEqual([]);
    backend.releaseStatus = undefined;
    const answered = await redeem(person, { intent: routine.intent, activation: crypto.createActivation(), occurrence });
    expect(answered.status).toBe(200);
    expect(backend.releasesLogged(person).map((receipt) => ok(crypto.decodeObject("receipt", receipt)).object.seq)).toEqual([1, 2]);
  });

  it("makes a task's release for another activation only once the receipt waiting for its entry is handed over: the receipt stays answerable to its own activation", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const task = person.task();
    backend.putDeposit(person, task.intent, person.deposit(task.intent, keys.recipientPk));
    const [one, two, three] = [crypto.createActivation(), crypto.createActivation(), crypto.createActivation()];
    expect((await stamp(person, one)).status).toBe(200);
    backend.releaseStatus = 503;
    // The same activation asking again is one release, not two; another activation's ask makes nothing while the first receipt waits, so it spends nothing.
    expect((await redeem(person, { intent: task.intent, activation: one })).status).toBe(503);
    expect((await redeem(person, { intent: task.intent, activation: one })).status).toBe(503);
    expect((await redeem(person, { intent: task.intent, activation: two })).status).toBe(503);
    backend.releaseStatus = undefined;
    // The task's two releases: the first receipt (activation one's) is handed over and then one is made for activation two, whose ask spent nothing; a third is refused.
    expect((await redeem(person, { intent: task.intent, activation: two })).json).toMatchObject({ retry: false, logged: true });
    expect((await redeem(person, { intent: task.intent, activation: three })).json).toEqual({ error: "budget_exhausted" });
    expect((await redeem(person, { intent: task.intent, activation: one })).json).toMatchObject({ retry: true, logged: true });
    expect((await redeem(person, { intent: task.intent, activation: two })).json).toMatchObject({ retry: true, logged: true });
    expect(backend.releasesLogged(person)).toHaveLength(2);
  });
});

describe("a browser's grant", () => {
  /** A person, their backend, a browser and the grant a device signed for it with its deposit there: no stamp, as none is needed. */
  async function grantDeposited(members: Record<string, number> = {}) {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const browser = await TestBrowser.create();
    const grant = person.grant(browser.publicKey, members);
    backend.putDeposit(person, grant.intent, person.deposit(grant.intent, keys.recipientPk));
    const proofFor = (activation: Activation, by: TestBrowser = browser) => by.proof(crypto, { account: person.account, grant: grant.id, aud: activation.id });
    return { person, backend, browser, grant, proofFor };
  }

  it("is released to the activation its browser's proof names, once for each activation, whether or not a device has been in use", async () => {
    const { person, grant, proofFor } = await grantDeposited();
    const activation = crypto.createActivation();
    const proof = await proofFor(activation);
    const before = Date.now();
    const first = await redeem(person, { intent: grant.intent, activation, proof });
    expect(first.status).toBe(200);
    const { opened, receipt } = open(person, activation, grant.intent, first);
    expect(ok(opened).released).toEqual([
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
    ]);
    expect(receipt).toMatchObject({ seq: 1, aud: activation.id, intent: grant.id });
    expect(Number(receipt.due)).toBeGreaterThanOrEqual(before);

    // The same activation again, as your Sylo asks when the browser comes back after its keys were dropped: the kept receipt.
    expect((await redeem(person, { intent: grant.intent, activation, proof })).json).toEqual({ ...first.json, retry: true });
    // A new activation, with the browser's proof for it: a release of its own.
    const next = crypto.createActivation();
    const third = await redeem(person, { intent: grant.intent, activation: next, proof: await proofFor(next) });
    expect(open(person, next, grant.intent, third).receipt).toMatchObject({ seq: 2, aud: next.id });
  });

  it("is refused without the proof, with an occurrence, and with a proof for another activation, another browser or another grant", async () => {
    const { person, backend, grant, proofFor } = await grantDeposited();
    const activation = crypto.createActivation();
    const proof = await proofFor(activation);
    expect((await redeem(person, { intent: grant.intent, activation })).json).toEqual({ error: "invalid_request" });
    expect((await redeem(person, { intent: grant.intent, activation, proof, occurrence: Date.now() })).json).toEqual({ error: "invalid_request" });
    expect(await redeem(person, { intent: grant.intent, activation, proof: await proofFor(crypto.createActivation()) })).toEqual({
      status: 403,
      json: { error: "companion_refused", detail: "wrong_audience" },
    });
    const other = await TestBrowser.create();
    expect((await redeem(person, { intent: grant.intent, activation, proof: await proofFor(activation, other) })).json).toEqual({
      error: "companion_refused",
      detail: "unknown_key",
    });
    const second = person.grant(other.publicKey);
    backend.putDeposit(person, second.intent, person.deposit(second.intent, keys.recipientPk));
    expect((await redeem(person, { intent: second.intent, activation, proof })).json).toEqual({ error: "companion_refused", detail: "wrong_intent" });
    // A routine's or a task's redemption carries no proof.
    const task = person.task();
    backend.putDeposit(person, task.intent, person.deposit(task.intent, keys.recipientPk));
    expect((await redeem(person, { intent: task.intent, activation, proof })).json).toEqual({ error: "invalid_request" });
    expect((await redeem(person, { intent: grant.intent, activation, proof })).status).toBe(200);
  });

  it("is never released for an extension's hands intent, even with a deposit someone put there", async () => {
    const { person, backend, browser } = await grantDeposited();
    const hands = person.hands(browser.publicKey);
    backend.putDeposit(person, hands.intent, person.deposit(person.grant(browser.publicKey).intent, keys.recipientPk));
    const activation = crypto.createActivation();
    const proof = await browser.proof(crypto, { account: person.account, grant: hands.id, aud: activation.id });
    const refused = await redeem(person, { intent: hands.intent, activation, proof });
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ error: expect.stringMatching(/refused$/) });
  });

  it("is refused once a device ends it, and once its releases are spent, but for a retry", async () => {
    const { person, grant, proofFor } = await grantDeposited({ releases: 1 });
    const activation = crypto.createActivation();
    const proof = await proofFor(activation);
    expect((await redeem(person, { intent: grant.intent, activation, proof })).status).toBe(200);
    const next = crypto.createActivation();
    expect((await redeem(person, { intent: grant.intent, activation: next, proof: await proofFor(next) })).json).toEqual({ error: "budget_exhausted" });
    expect((await redeem(person, { intent: grant.intent, activation, proof })).json).toMatchObject({ retry: true });
    const cancelled = await call("POST", `/v1/cancel/${person.accountText}`, { cancel: b64(person.cancel({ intent: grant.id })) });
    expect(cancelled.json).toMatchObject({ cancel: "recorded" });
    expect((await redeem(person, { intent: grant.intent, activation, proof })).json).toEqual({ error: "intent_refused", detail: "cancelled" });
  });
});

describe("the per-person object's chain", () => {
  it("takes heads that extend its pin on the cancel route, serves them on heads, and refuses a chain the backend serves that lags them", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const at = person.accountText;
    const head = person.nextHead();
    backend.servesUpTo = 1;
    expect((await call("POST", `/v1/cancel/${at}`, { head: b64(head) })).json).toEqual({ pin: { seq: 1, id: b64(person.chain.last().head) }, head: "taken" });
    expect((await call("POST", `/v1/cancel/${at}`, { head: b64(head) })).json).toMatchObject({ head: "taken" });
    expect((await call("GET", `/v1/heads/${at}?from=1`)).json).toEqual({ heads: [b64(head)] });
    expect((await call("GET", `/v1/heads/${at}?limit=1`)).json).toEqual({ heads: [b64(person.heads[0] ?? new Uint8Array())], next: 1 });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "chain_refused", detail: "stale_bundle" });
    backend.servesUpTo = undefined;
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(200);
    const state = await call("GET", `/v1/state/${at}`);
    expect(state.json).toMatchObject({ pin: { seq: 1 }, head: b64(head), identity: b64(person.chain.last().identity) });
    expect(state.json.since).toBeTypeOf("number");
  });
});

describe("a purge", () => {
  it("deletes everything the object kept of a deleted account, begins its storage again, and answers a retry the same", async () => {
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const at = person.accountText;
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(200);
    const before = await call("GET", `/v1/state/${at}`);
    expect(before.json).toMatchObject({ pin: { seq: 0 }, receipts: { seq: 1 } });

    expect(await call("POST", `/v1/purge/${at}`)).toEqual({ status: 200, json: {} });
    const after = await call("GET", `/v1/state/${at}`);
    expect(after.json).toEqual({ since: expect.any(Number) });
    expect(after.json.since).toBeGreaterThanOrEqual(Number(before.json.since));
    const kept = await runInDurableObject(env.PERSON.get(env.PERSON.idFromName(addressOf(person.account))), (_instance, state) =>
      ["heads", "cancels", "roots", "served", "stamps"].map((table) => [...state.storage.sql.exec(`SELECT count(*) AS n FROM ${table}`)][0]?.n),
    );
    expect(kept).toEqual([0, 0, 0, 0, 0]);
    expect(await call("POST", `/v1/purge/${at}`)).toEqual({ status: 200, json: {} });
    expect((await call("POST", `/v1/purge/${at}`, "{}")).status).toBe(413);

    // The backend no longer serves the account, so nothing is released for it again.
    backend.servesUpTo = 0;
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).not.toBe(200);
  });
});

describe("what the Worker logs", () => {
  it("is searched inside an Error too: a value in its message, its cause, its own fields or an Error within a line's fields is found", () => {
    const secret = crypto.createActivation().id;
    const planted: Readonly<Record<string, unknown>> = {
      message: new Error(`no release for ${b64(secret)}`),
      cause: new Error("no release", { cause: new Error(`refused ${b64(secret)}`) }),
      "own field": Object.assign(new Error("no release"), { intent: b64(secret) }),
      "inside a field": { event: "binding", error: new TypeError(`refused ${b64(secret)}`) },
    };
    const looped = new Error(`refused ${b64(secret)}`);
    looped.cause = looped;
    for (const [where, value] of Object.entries({ ...planted, "an error that causes itself": looped })) {
      const lines = watchConsole();
      // biome-ignore lint/suspicious/noConsole: the line the helper must read.
      console.error("failed", value);
      expect(foundIn(lines().join("\n"), { secret }), where).toEqual(["secret"]);
      vi.restoreAllMocks();
    }
    // What the search says of an Error that holds nothing: its name, message and stack were read, and no value found.
    const lines = watchConsole();
    // biome-ignore lint/suspicious/noConsole: the line the helper must read.
    console.error(new TypeError("no release"));
    expect(lines().join("\n")).toMatch(/TypeError.*no release.*worker\.test/);
    expect(foundIn(lines().join("\n"), { secret })).toEqual([]);
  });

  it("holds no intent, key, receipt, release, head or account of anyone's, on any route, answered, refused or failed", async () => {
    const lines = watchConsole();
    const { person, backend, routine, occurrence, activation } = await routineDue();
    const at = person.accountText;
    const browser = await TestBrowser.create();
    const grant = person.grant(browser.publicKey);
    const grantDeposit = person.deposit(grant.intent, keys.recipientPk);
    backend.putDeposit(person, grant.intent, grantDeposit);
    const proof = await browser.proof(crypto, { account: person.account, grant: grant.id, aud: activation.id });
    const stamped = person.session(activation.id);
    const bytesOf = (sent: Sent, name: string): Uint8Array => decodeBase64url(String(sent.json[name])) ?? new Uint8Array();

    // The backend out of reach, then refusing a receipt with an answer that says it back, then taking it.
    expect((await call("POST", `/v1/stamp/${at}`, { intent: b64(stamped) })).status).toBe(200);
    backend.setDown(true);
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
    backend.setDown(false);
    backend.releaseStatus = 503;
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
    backend.releaseStatus = 403;
    backend.releaseRefusal = { error: `receipt_refused ${at}`, detail: b64(person.heads[0] ?? new Uint8Array()) };
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).status).toBe(503);
    backend.releaseStatus = undefined;
    const released = await redeem(person, { intent: routine.intent, activation, occurrence });
    expect(released.status).toBe(200);
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toMatchObject({ retry: true });
    const granted = await redeem(person, { intent: grant.intent, activation, proof });
    expect(granted.status).toBe(200);

    // A new head, the reads of what the object keeps, a cancel, and the refusals each brings.
    const head = person.nextHead();
    expect((await call("POST", `/v1/cancel/${at}`, { head: b64(head) })).json).toMatchObject({ head: "taken" });
    expect((await call("GET", `/v1/heads/${at}`)).json).toEqual({ heads: person.heads.map(b64) });
    const state = await call("GET", `/v1/state/${at}`);
    expect(state.json).toMatchObject({ head: b64(head), receipts: { seq: 2 } });
    const cancel = person.cancel({ routine: routine.routine });
    expect((await call("POST", `/v1/cancel/${at}`, { cancel: b64(cancel) })).json).toMatchObject({ cancel: "recorded" });
    expect((await redeem(person, { intent: routine.intent, activation, occurrence })).json).toEqual({ error: "intent_refused", detail: "cancelled" });
    expect((await call("POST", `/v1/stamp/${at}`, { intent: b64(routine.intent) })).status).toBe(403);
    // Targets and bodies the binding refuses, with an account, an intent and a head where none belongs.
    expect((await call("GET", `/v1/heads/${at}?from=${b64(head)}`)).status).toBe(400);
    expect((await call("GET", `/v1/state/${at}/${b64(routine.intent)}`)).status).toBe(404);
    expect((await call("POST", `/v1/redeem/${at}`, `{"intent":"${b64(routine.intent)}"`)).status).toBe(400);
    expect((await call("POST", `/v1/purge/${at}`)).status).toBe(200);

    const values = {
      account: person.account,
      "routine intent": routine.intent,
      "routine intent id": routine.id,
      "web intent": grant.intent,
      "web intent id": grant.id,
      "session intent": stamped,
      "cancel statement": cancel,
      "companion proof": proof,
      "browser key": browser.publicKey,
      "activation key object": activation.keyObject,
      "activation id": activation.id,
      deposit: grantDeposit,
      receipt: bytesOf(released, "receipt"),
      "receipt id": ok(crypto.decodeObject("receipt", bytesOf(released, "receipt"))).id,
      release: bytesOf(released, "release"),
      "web receipt": bytesOf(granted, "receipt"),
      "web release": bytesOf(granted, "release"),
      genesis: person.heads[0] ?? new Uint8Array(),
      head,
      "head id": person.chain.last().head,
      "identity key": person.chain.last().identity,
      "device id": person.device.info().id,
      "master secret": new Uint8Array(32).fill(MASTER_BYTE),
      "service key": new Uint8Array(32).fill(SERVICE_SEED_BYTE),
      "signing key": keys.signPk,
      "recipient key": keys.recipientPk,
    };
    expect(Object.entries(values).filter(([, value]) => value.length < 12)).toEqual([]);
    expect(foundIn(lines().join("\n"), values)).toEqual([]);

    // Not vacuous: every route wrote its line, both failures of the backend's log did, and a line with one of these values in it is found.
    const parsed = lines().map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(new Set(parsed.map((line) => line.route))).toEqual(new Set([undefined, "stamp", "redeem", "cancel", "heads", "state", "purge"]));
    expect(new Set(parsed.map((line) => line.event))).toEqual(new Set(["binding", "keyrelease.release_unlogged", "keyrelease.release_refused"]));
    expect([...new Set(parsed.flatMap((line) => Object.keys(line)))].sort()).toEqual(["code", "event", "ms", "route", "seq", "status"]);
    for (const [name, value] of Object.entries(values)) {
      for (const text of textsOf(value)) {
        expect(foundIn(`{"event":"binding","code":"${text}"}`, values)).toContain(name);
      }
    }
  });
});
