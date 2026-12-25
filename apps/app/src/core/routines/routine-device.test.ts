// The app's device signing routines, against the real crypto core: a routine intent for a card that passes your Sylo's check in the background
// role and is the card's, its deposit opening at a key-release Worker's keys under it, a renewal when epochs turn, a cancel statement, and the
// requests that carry them (key release spec, rules 16, 38, 40, 44 and 45; client protocol, rules 113 and 117).
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ListedRoutine, RoutineCardFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { routineDevice } from "./routine-device.ts";

const NOW = Date.UTC(2026, 9, 12, 8, 0, 0);
const DAY = 86_400_000;
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

const CARD: RoutineCardFrame = {
  type: "card",
  cardId: "card-7",
  kind: "routine",
  state: "open",
  schedule: { tz: "Europe/Lisbon", at: [420, 1110], days: [1, 2, 3, 4, 5] },
  scopes: ["connectors", "core"],
  expires: NOW + DAY,
};

/** This device, and in a core instance of their own your Sylo's chain pinned from the device's genesis and a key-release Worker's keys. */
async function deviceAndWorker(clock: () => number = () => NOW) {
  const device = await AppDevice.open(memoryStore(), "staging", { now: clock, crypto });
  const verifier = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = verifier.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const worker = verifier.createKeyRelease().keyRelease;
  return { device, verifier, chain: opened.chain, worker };
}

/** A fetch that answers each request by its path, and records what was asked. */
function fakeFetch(answer: (path: string, body: unknown) => { readonly status: number; readonly json?: unknown }) {
  const requests: { readonly url: string; readonly headers: Record<string, string>; readonly body: Record<string, string> }[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init.body ?? "{}")) as Record<string, string>;
    requests.push({ url, headers: init.headers as Record<string, string>, body });
    const { status, json } = answer(new URL(url).pathname, body);
    return Response.json(json ?? {}, { status });
  };
  return { fetch, requests };
}

/** A routine's allowances object, as your Sylo makes one for a card (crypto objects spec, rule 216), in base64url. */
function allowancesObject(core: SyloCrypto, allow: readonly Record<string, unknown>[]): { readonly text: string; readonly id: Uint8Array } {
  const made = core.encodeObject("allowances", { nonce: new Uint8Array(16).fill(9), holder: "routine", allow: allow as never });
  if (!made.ok) {
    throw new Error(made.code);
  }
  return { text: encodeBase64url(made.bytes), id: made.id };
}

/** Text that decodes as no allowances object. */
const NOT_AN_OBJECT = encodeBase64url(new TextEncoder().encode("not an object"));

const MAIL = { command: "mail send", kind: "send", connection: "conn-gmail-1", to: ["ana@example.com"], perRun: 1, perDay: 2 };

describe("the app's device and a routine card's allowances", () => {
  it("reads them, and names their object by its id in the routine intent it signs, which your Sylo's chain takes", async () => {
    const { device, chain, verifier } = await deviceAndWorker();
    const object = allowancesObject(verifier, [MAIL]);
    expect(device.readAllowances(object.text)).toEqual([MAIL]);
    const signed = await device.signRoutine({ ...CARD, allow: object.text });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    expect(chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({ ok: true, kind: "routine" });
    const body = verifier.decodeObject("intent", signed.intent);
    expect(body.ok && body.object.ext).toEqual({ allow: object.id });
  });

  it("signs nothing for allowances it can't read", async () => {
    const { device } = await deviceAndWorker();
    expect(device.readAllowances(NOT_AN_OBJECT)).toBeUndefined();
    expect(await device.signRoutine({ ...CARD, allow: NOT_AN_OBJECT })).toMatchObject({ ok: false });
  });

  it("names none for a card that carries none", async () => {
    const { device, verifier } = await deviceAndWorker();
    const signed = await device.signRoutine(CARD);
    const body = signed.ok ? verifier.decodeObject("intent", signed.intent) : undefined;
    expect(body?.ok === true && body.object.ext).toBeUndefined();
  });
});

describe("the app's device and a card that only looks", () => {
  const lookCard: RoutineCardFrame = {
    ...CARD,
    schedule: { tz: "Europe/Lisbon", at: [450] },
    scopes: ["connectors", "conversation", "core", "profile"],
    look: true,
  };

  it("signs it with the background key, asking the person for nothing, and your Sylo takes it in the background role", async () => {
    const { device, chain, verifier } = await deviceAndWorker();
    const signed = await device.signRoutine({ schedule: lookCard.schedule, scopes: lookCard.scopes, look: true });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    const verified = chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] });
    expect(verified).toMatchObject({ ok: true, kind: "routine", routine: signed.routine, role: "background" });
    // `!look` and nothing else in ext, which is what makes a background-key routine valid
    const body = verifier.decodeObject("intent", signed.intent);
    expect(body.ok && body.object.ext).toEqual({ "!look": true });
  });

  it("is signed under a routine's own id when it changes one", async () => {
    const { device, chain } = await deviceAndWorker();
    const signed = await device.signRoutine({ schedule: lookCard.schedule, scopes: lookCard.scopes, look: true, routine: "AAECAwQFBgcICQoLDA0ODw" });
    expect(signed).toMatchObject({ ok: true, routine: "AAECAwQFBgcICQoLDA0ODw" });
    if (signed.ok) {
      const verified = chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] });
      expect(verified).toMatchObject({ ok: true, routine: "AAECAwQFBgcICQoLDA0ODw" });
    }
  });

  it("is refused for a scope past the four or an allowance, and a card without `look` is still signed with a presence key", async () => {
    const { device, verifier } = await deviceAndWorker();
    expect(await device.signRoutine({ schedule: lookCard.schedule, scopes: ["connectors", "core", "files"], look: true })).toMatchObject({ ok: false });
    expect(await device.signRoutine({ schedule: lookCard.schedule, scopes: lookCard.scopes, look: true, allow: NOT_AN_OBJECT })).toMatchObject({ ok: false });
    const plain = await device.signRoutine({ schedule: lookCard.schedule, scopes: lookCard.scopes });
    expect(plain.ok).toBe(true);
    const body = plain.ok ? verifier.decodeObject("intent", plain.intent) : undefined;
    expect(body?.ok === true && body.object.ext).toBeUndefined();
  });
});

describe("the app's device and a routine card", () => {
  it("signs a routine intent with its presence key that your Sylo takes in the background role, the card's schedule and scopes, for 400 days", async () => {
    const { device, chain, verifier } = await deviceAndWorker();
    const signed = await device.signRoutine(CARD);
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    expect(signed.routine).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const verified = chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] });
    expect(verified).toMatchObject({
      ok: true,
      kind: "routine",
      role: "passcode",
      routine: signed.routine,
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
      nbf: NOW,
      exp: NOW + 400 * DAY,
      // Two times a day for 400 days, and one over; 200 reads for each (key release spec, rule 16).
      releases: 801,
      reads: 160_200,
    });
    const body = verifier.decodeObject("intent", signed.intent);
    expect(body.ok && body.object.schedule).toEqual({ tz: "Europe/Lisbon", at: [420, 1110], days: [1, 2, 3, 4, 5] });
    // A change keeps the routine's id (rule 44).
    const change = await device.signRoutine({ ...CARD, routine: signed.routine });
    expect(change.ok && change.routine).toBe(signed.routine);
  });

  it("makes a deposit the key-release Worker opens under that intent alone, holding the scopes it names", async () => {
    const { device, chain, worker } = await deviceAndWorker();
    const signed = await device.signRoutine(CARD);
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    const deposit = device.deposit(signed.intent, worker.recipientPk) ?? new Uint8Array();
    const opened = worker.openDeposit({ chain, intent: signed.intent, cancelled: [], now: NOW, deposit });
    expect(opened).toMatchObject({
      ok: true,
      routine: signed.routine,
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
    });
    // Not under another routine's intent: the deposit names the intent it was made for (crypto objects spec, rule 83).
    const other = await device.signRoutine(CARD);
    if (!other.ok) {
      throw new Error(other.code);
    }
    expect(worker.openDeposit({ chain, intent: other.intent, cancelled: [], now: NOW, deposit })).toEqual({ ok: false, code: "wrong_context" });
    // A cancel of the routine stops it there too.
    expect(worker.openDeposit({ chain, intent: signed.intent, cancelled: [{ routine: signed.routine }], now: NOW, deposit })).toEqual({
      ok: false,
      code: "cancelled",
    });
  });

  it("signs nothing for a scope its keys have no epoch of", async () => {
    const { device } = await deviceAndWorker();
    expect(await device.signRoutine({ ...CARD, scopes: ["core", "routine:AAAAAAAAAAAAAAAAAAAAAA"] })).toEqual({ ok: false, code: "no_current_epoch" });
  });

  it("renews a routine silently once its chain lists a newer epoch, at every epoch from the one the routine names, to the root's end", async () => {
    let now = NOW;
    const { device, chain, worker } = await deviceAndWorker(() => now);
    const root = await device.signRoutine(CARD);
    if (!root.ok) {
      throw new Error(root.code);
    }
    const listed: ListedRoutine = {
      routine: root.routine,
      schedule: CARD.schedule,
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
      root: encodeBase64url(root.id),
      intent: encodeBase64url(root.id),
      exp: NOW + 400 * DAY,
      state: "active",
    };
    expect(device.needsRenewal(listed)).toBe(false);
    // A day on, a new epoch of core: an epoch's start follows the one before it.
    now = NOW + DAY;
    const next = device.headAddingEpoch("core");
    if (next === undefined) {
      throw new Error("no head");
    }
    await next.keep();
    expect(chain.extend(next.head).ok).toBe(true);
    expect(device.needsRenewal(listed)).toBe(true);
    const renewal = device.signRenewal(listed);
    if (!renewal.ok) {
      throw new Error(renewal.code);
    }
    expect(chain.verifyIntent({ intent: renewal.intent, parent: root.intent, now, as: "background", cancelled: [] })).toMatchObject({
      ok: true,
      kind: "renewal",
      role: "background",
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "core", epoch: 1 },
        { scope: "core", epoch: 2 },
      ],
      exp: NOW + 400 * DAY,
    });
    const deposit = device.deposit(renewal.intent, worker.recipientPk) ?? new Uint8Array();
    expect(worker.openDeposit({ chain, intent: renewal.intent, parent: root.intent, cancelled: [], now, deposit }).ok).toBe(true);
  });

  it("signs a cancel statement naming a routine silently, which your Sylo's chain verifies", async () => {
    const { device, chain } = await deviceAndWorker();
    const statement = device.signCancel({ routine: "morningBriefOnWeekdays" });
    expect(statement === undefined ? undefined : chain.verifyCancel(statement)).toMatchObject({
      ok: true,
      names: "routine",
      target: "morningBriefOnWeekdays",
      role: "background",
    });
    expect(device.readCancel(statement ?? new Uint8Array())).toEqual({ isOwn: true, isSignerListed: true });
    const { device: another } = await deviceAndWorker();
    expect(another.readCancel(statement ?? new Uint8Array())).toMatchObject({ isOwn: false });
    expect(device.readCancel(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });
});

/** `device` as one whose last head names a home: everything else is the device's own. */
function livingAtHome(device: AppDevice): AppDevice {
  return new Proxy(device, {
    get(target, property) {
      if (property === "livesAtHome") {
        return () => true;
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("the requests that carry a routine", () => {
  async function setUp(
    answer: (path: string, body: unknown) => { readonly status: number; readonly json?: unknown },
    options: { readonly noKeySet?: boolean; readonly atHome?: boolean } = {},
  ) {
    const { device, chain, worker, verifier } = await deviceAndWorker();
    const store = memoryStore();
    const { fetch, requests } = fakeFetch(answer);
    const signer = options.atHome === true ? livingAtHome(device) : device;
    const routines = routineDevice(async () => signer, {
      origin: "https://api.example.com",
      backendToken: async () => "backend-token",
      edgeOrigin: "https://edge.example.com",
      recipient: options.noKeySet === true ? undefined : worker.recipientPk,
      store,
      fetch,
      now: () => NOW,
    });
    return { device, chain, worker, verifier, store, routines, requests };
  }

  it("puts the deposit at the backend with a request proof, then logs the intent, before the intent goes to your Sylo", async () => {
    const { routines, requests, worker, chain } = await setUp(() => ({ status: 200 }));
    const prepared = await routines.sign(CARD);
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    expect(prepared.deposited).toBe(true);
    expect(requests.map((request) => request.url)).toEqual(["https://api.example.com/v1/deposits", "https://api.example.com/v1/unlock-log"]);
    const [deposit] = requests;
    expect(deposit?.headers).toMatchObject({ authorization: "Bearer backend-token", "sylo-proof": expect.any(String) });
    expect(deposit?.body.intent).toBe(prepared.intent);
    const opened = worker.openDeposit({
      chain,
      intent: decodeBase64url(prepared.intent) ?? new Uint8Array(),
      cancelled: [],
      now: NOW,
      deposit: decodeBase64url(deposit?.body.deposit ?? "") ?? new Uint8Array(),
    });
    expect(opened.ok).toBe(true);
    expect(await routines.hasSigned()).toBe(true);
  });

  it("signs a card that carries `look` and reads as one that only looks with the background key, depositing and logging it as any routine", async () => {
    const { routines, requests, chain, verifier } = await setUp(() => ({ status: 200 }));
    const lookCard: RoutineCardFrame = { ...CARD, scopes: ["connectors", "conversation", "core", "profile"], look: true };
    const prepared = await routines.sign(lookCard);
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    const intent = decodeBase64url(prepared.intent) ?? new Uint8Array();
    expect(chain.verifyIntent({ intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({ ok: true, role: "background" });
    expect(verifier.decodeObject("intent", intent)).toMatchObject({ ok: true, object: { ext: { "!look": true } } });
    expect(prepared.deposited).toBe(true);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/v1/deposits", "/v1/unlock-log"]);
  });

  it("signs nothing for a card that carries `look` yet could act: an allowance, a skill, or a scope past the four", async () => {
    const { routines, requests } = await setUp(() => ({ status: 200 }));
    const lookCard: RoutineCardFrame = { ...CARD, scopes: ["connectors", "core"], look: true };
    const bad: RoutineCardFrame[] = [
      { ...lookCard, allow: NOT_AN_OBJECT },
      { ...lookCard, skills: [{ name: "plan", hash: "a".repeat(64) }] },
      { ...lookCard, scopes: ["core", "files"] },
      { ...lookCard, scopes: ["core", "vault"] as unknown as RoutineCardFrame["scopes"] },
    ];
    for (const card of bad) {
      expect(await routines.sign(card)).toEqual({ ok: false, code: "not_look" });
    }
    expect(requests).toEqual([]);
    expect(await routines.hasSigned()).toBe(false);
  });

  it("signs a card without `look` as it always did, with no `!look` in it, even when it reads as a routine that only looks", async () => {
    const { routines, verifier } = await setUp(() => ({ status: 200 }));
    const prepared = await routines.sign({ ...CARD, scopes: ["connectors", "conversation", "core", "profile"] });
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    const body = verifier.decodeObject("intent", decodeBase64url(prepared.intent) ?? new Uint8Array());
    expect(body.ok && body.object.ext).toBeUndefined();
  });

  it("makes no deposit while the account's Sylo lives on a computer: not at signing, not at a renewal, not again when asked", async () => {
    const { device, routines, requests } = await setUp(() => ({ status: 200 }), { atHome: true });
    expect(device.livesAtHome()).toBe(false);
    const prepared = await routines.sign(CARD);
    expect(prepared).toMatchObject({ ok: true, deposited: false });
    if (!prepared.ok) {
      return;
    }
    expect(await routines.redeposit({ intent: prepared.id } as ListedRoutine)).toBe(false);
    expect(requests.map((request) => request.url)).toEqual(["https://api.example.com/v1/unlock-log"]);
    expect(requests.some((request) => request.url.endsWith("/v1/deposits"))).toBe(false);
  });

  it("signs and sends without a deposit on a build that carries no key set yet, making none", async () => {
    const { routines, requests } = await setUp(() => ({ status: 200 }), { noKeySet: true });
    expect(await routines.sign(CARD)).toMatchObject({ ok: true, deposited: false });
    expect(requests.map((request) => request.url)).toEqual(["https://api.example.com/v1/unlock-log"]);
  });

  it("still sends the intent when the backend can't take the deposit yet, and makes it again from the kept intent when asked", async () => {
    let taking = false;
    const { routines, requests } = await setUp((path) => ({ status: path === "/v1/deposits" && !taking ? 503 : 200 }));
    const prepared = await routines.sign(CARD);
    expect(prepared).toMatchObject({ ok: true, deposited: false });
    if (!prepared.ok) {
      return;
    }
    taking = true;
    const listed = { intent: prepared.id } as ListedRoutine;
    expect(await routines.redeposit(listed)).toBe(true);
    expect(requests.at(-1)?.body.intent).toBe(prepared.intent);
    expect(await routines.redeposit({ intent: "x".repeat(43) } as ListedRoutine)).toBe(false);
  });

  it("sends a cancel to the edge's route with no credential, the heads your Sylo lacks first, and keeps it until the key-release Worker records it", async () => {
    let lacking = true;
    let worker = "unavailable";
    const { device, routines, requests } = await setUp((_path, body) => {
      const sent = body as { readonly head?: string };
      if (sent.head !== undefined) {
        lacking = false;
        return { status: 200, json: { keyrelease: {}, sylo: { head: "taken" } } };
      }
      return {
        status: 200,
        json: { keyrelease: { cancel: worker }, sylo: lacking ? { pin: { seq: -1 }, cancel: "unknown_bundle_head" } : { cancel: "recorded" } },
      };
    });
    expect(await routines.cancel({ routine: "morningBriefOnWeekdays" })).toBe("recorded");
    const account = encodeBase64url(device.account());
    expect(requests.map((request) => [request.url, Object.keys(request.body)])).toEqual([
      [`https://edge.example.com/v1/cancel/${account}`, ["cancel"]],
      [`https://edge.example.com/v1/cancel/${account}`, ["head"]],
      [`https://edge.example.com/v1/cancel/${account}`, ["cancel"]],
    ]);
    expect(requests.every((request) => !("authorization" in request.headers))).toBe(true);
    // Not recorded by the key-release Worker yet: sent again, until it is.
    await routines.resendCancels();
    expect(requests).toHaveLength(4);
    worker = "recorded";
    await routines.resendCancels();
    await routines.resendCancels();
    expect(requests).toHaveLength(5);
  });
  describe("the cancel statements kept, when the storage of an object that records them begins anew", () => {
    /** The two objects a statement reaches, each keeping the statements it recorded; the key-release one can lose its storage, its pin with it. */
    function objects() {
      let statements: string[] = [];
      let seq = 0;
      const answer = (_path: string, body: unknown) => {
        const { head, cancel } = body as { readonly head?: string; readonly cancel?: string };
        if (head !== undefined) {
          seq = Math.max(seq, 0);
          return { status: 200, json: { keyrelease: { head: "taken", pin: { seq } }, sylo: { head: "taken" } } };
        }
        if (seq < 0) {
          return { status: 200, json: { keyrelease: { cancel: "unknown_bundle_head" }, sylo: { cancel: "recorded", pin: { seq: 0 } } } };
        }
        statements = [...statements, cancel ?? ""];
        return { status: 200, json: { keyrelease: { cancel: "recorded", pin: { seq } }, sylo: { cancel: "recorded", pin: { seq: 0 } } } };
      };
      return {
        answer,
        recorded: () => statements,
        lose: () => {
          statements = [];
          seq = -1;
        },
      };
    }

    it("sends every one again, recorded ones too, with the heads that object lost, and once for each storage start", async () => {
      const both = objects();
      const { routines, requests } = await setUp(both.answer);
      await routines.resendCancels({ releases: NOW });
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      await routines.cancel({ routine: "eveningBriefOnWeekdays" });
      const signed = both.recorded();
      expect(signed).toHaveLength(2);
      // The same start again asks for nothing.
      await routines.resendCancels({ releases: NOW });
      expect(requests).toHaveLength(2);
      both.lose();
      await routines.resendCancels({ releases: NOW + DAY });
      expect(both.recorded()).toEqual(signed);
      expect(requests.slice(2).map((request) => Object.keys(request.body))).toEqual([["cancel"], ["head"], ["cancel"], ["cancel"]]);
      await routines.resendCancels({ releases: NOW + DAY });
      expect(requests).toHaveLength(6);
    });

    it("sends every one again when your Sylo's own storage began anew, and once for each start of either", async () => {
      const both = objects();
      const { routines, requests } = await setUp(both.answer);
      await routines.resendCancels({ releases: NOW, sylo: 0 });
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      await routines.resendCancels({ releases: NOW, sylo: 0 });
      expect(requests).toHaveLength(1);
      await routines.resendCancels({ releases: NOW, sylo: NOW });
      expect(requests).toHaveLength(2);
      expect(requests[1]?.body.cancel).toBe(requests[0]?.body.cancel);
      // A list that doesn't name one of the two says nothing of it.
      await routines.resendCancels({ releases: NOW });
      await routines.resendCancels({ sylo: NOW });
      expect(requests).toHaveLength(2);
      await routines.resendCancels({ releases: NOW + DAY });
      expect(requests).toHaveLength(3);
      await routines.resendCancels({ releases: NOW + DAY, sylo: NOW });
      expect(requests).toHaveLength(3);
    });

    it("keeps one your Sylo didn't record for the next time, though the key-release Worker has it", async () => {
      let sylo = "recorded";
      const { routines, requests } = await setUp(() => ({ status: 200, json: { keyrelease: { cancel: "recorded" }, sylo: { cancel: sylo } } }));
      await routines.resendCancels({ releases: NOW, sylo: 0 });
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      sylo = "unavailable";
      await routines.resendCancels({ releases: NOW, sylo: NOW });
      sylo = "recorded";
      await routines.resendCancels();
      expect(requests).toHaveLength(3);
      await routines.resendCancels();
      expect(requests).toHaveLength(3);
    });

    it("sends them once at the first start it is told of, as it can't say whether an earlier one was lost", async () => {
      const both = objects();
      const { routines, requests } = await setUp(both.answer);
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      await routines.resendCancels({ releases: NOW });
      await routines.resendCancels({ releases: NOW });
      expect(requests).toHaveLength(2);
    });

    it("keeps one the Worker didn't record for the next time, and one signed while the others are being sent", async () => {
      let worker = "recorded";
      let during: (() => void) | undefined;
      const { routines, requests, store } = await setUp(() => {
        during?.();
        return { status: 200, json: { keyrelease: { cancel: worker }, sylo: { cancel: "recorded" } } };
      });
      await routines.resendCancels({ releases: NOW });
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      worker = "unavailable";
      let signing: Promise<unknown> | undefined;
      during = () => {
        during = undefined;
        signing = routines.cancel({ routine: "eveningBriefOnWeekdays" });
      };
      await routines.resendCancels({ releases: NOW + DAY });
      await signing;
      const kept = JSON.parse((await store.get("sylo.routines.cancels")) ?? "[]") as { readonly recorded: boolean }[];
      expect(kept.map((each) => each.recorded)).toEqual([false, false]);
      worker = "recorded";
      const before = requests.length;
      await routines.resendCancels();
      await routines.resendCancels({ releases: NOW + DAY });
      expect(requests).toHaveLength(before + 2);
    });

    const recorded = { status: 200, json: { keyrelease: { cancel: "recorded" }, sylo: { cancel: "recorded" } } };
    const refusedWith = (code: string) => ({ status: 200, json: { keyrelease: { cancel: code }, sylo: { cancel: code } } });
    /** Routines on `store` for whichever device `on` names when it is asked, and the paths and statements sent. */
    function onOneStore(store: ReturnType<typeof memoryStore>, on: () => AppDevice, answer: () => { readonly status: number; readonly json: unknown }) {
      const { fetch, requests } = fakeFetch(answer);
      const target = {
        origin: "https://api.example.com",
        backendToken: async () => "token",
        edgeOrigin: "https://edge.example.com",
        recipient: undefined,
        store,
      };
      return { routines: routineDevice(async () => on(), { ...target, fetch, now: () => NOW }), requests };
    }
    const routeOf = (device: AppDevice) => `https://edge.example.com/v1/cancel/${encodeBase64url(device.account())}`;

    it("sends only the statements of the account this device is on, and another account's once it is on that one again", async () => {
      const [{ device: first }, { device: second }] = [await deviceAndWorker(), await deviceAndWorker()];
      let on = first;
      let answer = refusedWith("unavailable");
      const { routines, requests } = onOneStore(
        memoryStore(),
        () => on,
        () => answer,
      );
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      answer = recorded;
      on = second;
      await routines.resendCancels({ releases: NOW });
      await routines.resendCancels();
      expect(requests).toHaveLength(1);
      on = first;
      await routines.resendCancels({ releases: NOW + DAY });
      expect(requests.map((request) => request.url)).toEqual([routeOf(first), routeOf(first)]);
      expect(requests[1]?.body.cancel).toBe(requests[0]?.body.cancel);
      await routines.resendCancels();
      expect(requests).toHaveLength(2);
    });

    it("stops sending one whose signer was removed once that is why it is refused, and sends it once more to an object whose storage began anew", async () => {
      const { device, verifier, chain } = await deviceAndWorker();
      // Signed for this very account by a device its chain doesn't list, as one removed since is.
      const members = { account: device.account(), bundle: chain.last().head, routine: "morningBriefOnWeekdays", at: NOW };
      const gone = verifier.createDevDevice().sign("cancel", members, "background");
      if (!gone.ok) {
        throw new Error(gone.code);
      }
      expect(device.readCancel(gone.signed)).toEqual({ isOwn: true, isSignerListed: false });
      const store = memoryStore();
      const statement = encodeBase64url(gone.signed);
      await store.set("sylo.routines.cancels", JSON.stringify([{ statement, recorded: false }]));
      const answers = ["unavailable", "unknown_key"];
      const { routines, requests } = onOneStore(
        store,
        () => device,
        () => refusedWith(answers.shift() ?? "unknown_key"),
      );
      await routines.resendCancels({ releases: NOW });
      // What may pass is sent again.
      await routines.resendCancels({ releases: NOW });
      expect(requests).toHaveLength(2);
      await routines.resendCancels({ releases: NOW });
      await routines.resendCancels();
      expect(requests).toHaveLength(2);
      await routines.resendCancels({ releases: NOW + DAY });
      await routines.resendCancels();
      expect(requests).toHaveLength(3);
      expect(JSON.parse((await store.get("sylo.routines.cancels")) ?? "[]")).toEqual([{ statement, recorded: false, refused: true }]);
    });

    it("keeps sending one this device's own chain lists the signer of, and drops nothing for a code it doesn't know", async () => {
      const { device } = await deviceAndWorker();
      const answers = ["unknown_key", "unknown_key", "a_newer_code", "malformed"];
      const { routines, requests } = onOneStore(
        memoryStore(),
        () => device,
        () => (answers.length === 0 ? recorded : refusedWith(answers.shift() ?? "")),
      );
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      for (let start = 0; start < 6; start += 1) {
        await routines.resendCancels();
      }
      // Four refusals, the fifth recorded, and nothing after it.
      expect(requests).toHaveLength(5);
    });

    it("runs one resend at a time, and after it a single one more for the latest start named meanwhile", async () => {
      const { device } = await deviceAndWorker();
      const store = memoryStore();
      const waiting: (() => void)[] = [];
      let sending = 0;
      let most = 0;
      const target = {
        origin: "https://api.example.com",
        backendToken: async () => "token",
        edgeOrigin: "https://edge.example.com",
        recipient: undefined,
        store,
      };
      let held: (() => Promise<void>) | undefined;
      let sends = 0;
      const routines = routineDevice(async () => device, {
        ...target,
        fetch: async () => {
          sends += 1;
          sending += 1;
          most = Math.max(most, sending);
          await held?.();
          sending -= 1;
          return Response.json(recorded.json);
        },
      });
      await routines.cancel({ routine: "morningBriefOnWeekdays" });
      sends = 0;
      held = () => new Promise<void>((resolve) => waiting.push(resolve));
      const first = routines.resendCancels({ releases: 1 });
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      const flips = Array.from({ length: 50 }, (_, index) => routines.resendCancels({ releases: index % 2 === 0 ? 2 : 3 }));
      const last = routines.resendCancels({ releases: 4 });
      held = undefined;
      waiting[0]?.();
      await Promise.all([first, ...flips, last]);
      expect({ sends, most }).toEqual({ sends: 2, most: 1 });
      expect(JSON.parse((await store.get("sylo.routines.since")) ?? "{}")).toMatchObject({ since: 4 });
    });
  });

  describe("a change of a routine's schedule", () => {
    const lookScopes: RoutineCardFrame["scopes"] = ["connectors", "conversation", "core", "profile"];
    const listedOf = (routine: string, root: Uint8Array, change: Partial<ListedRoutine> = {}, looks = true): ListedRoutine => ({
      routine,
      schedule: { tz: "Europe/Lisbon", at: [450] },
      scopes: lookScopes.map((scope) => ({ scope, epoch: 1 })),
      root: encodeBase64url(root),
      intent: encodeBase64url(root),
      exp: NOW + 400 * DAY,
      state: "active",
      ...(looks ? { look: true as const } : {}),
      ...change,
    });

    it("signs a routine that only looks again under its own id, in the background role, with the new times, deposited and logged", async () => {
      const { routines, requests, chain, verifier } = await setUp(() => ({ status: 200 }));
      const first = await routines.sign({ ...CARD, schedule: { tz: "Europe/Lisbon", at: [450] }, scopes: lookScopes, look: true });
      if (!first.ok) {
        throw new Error(first.code);
      }
      const listed = listedOf(first.routine, decodeBase64url(first.intent) ?? new Uint8Array());
      requests.length = 0;
      const changed = await routines.signEdit(listed, { tz: "Europe/Lisbon", at: [480, 1140], days: [1, 3] });
      if (!changed.ok) {
        throw new Error(changed.code);
      }
      expect(changed.routine).toBe(first.routine);
      expect(changed.deposited).toBe(true);
      const intent = decodeBase64url(changed.intent) ?? new Uint8Array();
      expect(chain.verifyIntent({ intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({ ok: true, role: "background", routine: first.routine });
      expect(verifier.decodeObject("intent", intent)).toMatchObject({
        ok: true,
        object: { schedule: { tz: "Europe/Lisbon", at: [480, 1140], days: [1, 3] }, ext: { "!look": true } },
      });
      expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/v1/deposits", "/v1/unlock-log"]);
    });

    it("signs nothing for a routine that names skills, or that is marked as looking yet could act", async () => {
      const { routines, requests } = await setUp(() => ({ status: 200 }));
      const root = new Uint8Array(32).fill(3);
      const schedule = { tz: "Europe/Lisbon", at: [450] };
      expect(await routines.signEdit(listedOf("AAECAwQFBgcICQoLDA0ODw", root, { skills: [{ name: "plan", hash: "a".repeat(64) }] }, false), schedule)).toEqual({
        ok: false,
        code: "skills",
      });
      expect(await routines.signEdit(listedOf("AAECAwQFBgcICQoLDA0ODw", root, { scopes: [{ scope: "files", epoch: 1 }] }), schedule)).toEqual({
        ok: false,
        code: "not_look",
      });
      expect(requests).toEqual([]);
    });
  });

  describe("the lease of `logins` (client protocol, rule 113)", () => {
    const ReadsProfile: RoutineCardFrame["scopes"] = ["connectors", "core", "profile"];
    const names = (verifier: SyloCrypto, signed: string): string[] => {
      const body = verifier.decodeObject("intent", decodeBase64url(signed) ?? new Uint8Array());
      const scopes = body.ok && Array.isArray(body.object.scopes) ? (body.object.scopes as unknown as { scope: string }[]) : [];
      return scopes.map((named) => named.scope);
    };

    /** The account's chain lists an epoch of `logins`, as it does once the first copy of an "On its own" login is made (the device's and your Sylo's both). */
    const withLogins = async (world: Awaited<ReturnType<typeof setUp>>) => {
      const added = world.device.headAddingEpoch("logins");
      if (added === undefined) {
        throw new Error("no head");
      }
      await added.keep();
      expect(world.chain.extend(added.head).ok).toBe(true);
      expect(await world.routines.hasLoginsEpoch()).toBe(true);
      return world;
    };

    it('says whether the chain lists an epoch of `logins` yet, which comes with the first copy of an "On its own" login', async () => {
      const world = await setUp(() => ({ status: 200 }));
      expect(await world.routines.hasLoginsEpoch()).toBe(false);
      await withLogins(world);
    });

    it("names `logins` in the intent for a card that reads `profile` when asked to, which your Sylo's chain takes, and never `vault`", async () => {
      const { routines, chain, verifier } = await withLogins(await setUp(() => ({ status: 200 })));
      const signed = await routines.sign({ ...CARD, scopes: ReadsProfile }, true);
      if (!signed.ok) {
        throw new Error(signed.code);
      }
      expect(names(verifier, signed.intent)).toEqual(["connectors", "core", "logins", "profile"]);
      expect(chain.verifyIntent({ intent: decodeBase64url(signed.intent) ?? new Uint8Array(), now: NOW, as: "background", cancelled: [] })).toMatchObject({
        ok: true,
        kind: "routine",
      });
      expect(names(verifier, signed.intent)).not.toContain("vault");
    });

    it("names it for no card unless asked to, and for none that does not read `profile` or only looks", async () => {
      const { routines, verifier } = await withLogins(await setUp(() => ({ status: 200 })));
      for (const [card, lease] of [
        [{ ...CARD, scopes: ReadsProfile }, false],
        [{ ...CARD, scopes: ReadsProfile }, undefined],
        [{ ...CARD, scopes: ["connectors", "core"] satisfies RoutineCardFrame["scopes"] }, true],
        [{ ...CARD, scopes: ["connectors", "conversation", "core", "profile"] satisfies RoutineCardFrame["scopes"], look: true as const }, true],
      ] as const) {
        const signed = await routines.sign(card, lease);
        if (!signed.ok) {
          throw new Error(signed.code);
        }
        expect(names(verifier, signed.intent)).not.toContain("logins");
        expect(names(verifier, signed.intent)).not.toContain("vault");
      }
    });

    it("names it again when a routine is edited, as a listed routine's scopes never carry it, and only when asked to", async () => {
      const { routines, verifier } = await withLogins(await setUp(() => ({ status: 200 })));
      const first = await routines.sign({ ...CARD, scopes: ReadsProfile }, true);
      if (!first.ok) {
        throw new Error(first.code);
      }
      const listed: ListedRoutine = {
        routine: first.routine,
        schedule: CARD.schedule,
        scopes: ReadsProfile.map((scope) => ({ scope, epoch: 1 })),
        root: first.id,
        intent: first.id,
        exp: NOW + 400 * DAY,
        state: "active",
        logins: true,
      };
      const schedule = { tz: "Europe/Lisbon", at: [480] };
      const kept = await routines.signEdit(listed, schedule, true);
      const dropped = await routines.signEdit(listed, schedule);
      if (!kept.ok || !dropped.ok) {
        throw new Error("not signed");
      }
      expect(names(verifier, kept.intent)).toEqual(["connectors", "core", "logins", "profile"]);
      expect(names(verifier, dropped.intent)).toEqual(["connectors", "core", "profile"]);
    });
  });
});
