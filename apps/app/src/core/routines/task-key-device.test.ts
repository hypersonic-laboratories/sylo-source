// The app's device signing a task's own key against the real crypto core (client protocol, rules 1022 and 1023; key release spec, rules 69 and 70):
// exactly the request's scopes at their current epochs, from now for at most 31 days, 1000 releases, a deposit the key-release Worker opens, and nothing
// signed for a scope a task may not name.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice, taskPrompt } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { memoryStore } from "../platform/device-store.ts";
import { routineDevice } from "./routine-device.ts";

const NOW = Date.UTC(2026, 10, 4, 8, 0, 0);
const DAY = 86_400_000;
const TASK = "AAECAwQFBgcICQoLDA0ODw";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

async function deviceAndWorker() {
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
  const verifier = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = verifier.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return { device, verifier, chain: opened.chain, worker: verifier.createKeyRelease().keyRelease };
}

describe("the app's device and a task's key", () => {
  it("signs a task intent for exactly the request's scopes at their current epochs, from now for 31 days, 1000 releases", async () => {
    const { device, chain, verifier } = await deviceAndWorker();
    const signed = await device.signTask({ task: TASK, scopes: ["core", "conversation", "connectors"], days: 31 });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    expect(signed.routine).toBe(TASK);
    const verified = chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] });
    expect(verified).toMatchObject({
      ok: true,
      kind: "task",
      task: TASK,
      scopes: [
        { scope: "connectors", epoch: 1 },
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
      nbf: NOW,
      exp: NOW + 31 * DAY,
      releases: 1000,
      reads: 200_000,
    });
    const body = verifier.decodeObject("intent", signed.intent);
    expect(body.ok && body.object.kind).toBe("task");
  });

  it("lasts no longer than the request's days, and never past 31", async () => {
    const { device, chain } = await deviceAndWorker();
    const week = await device.signTask({ task: TASK, scopes: ["core", "conversation"], days: 7 });
    const long = await device.signTask({ task: TASK, scopes: ["core", "conversation"], days: 90 });
    for (const [signed, days] of [
      [week, 7],
      [long, 31],
    ] as const) {
      if (!signed.ok) {
        throw new Error(signed.code);
      }
      expect(chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({ ok: true, exp: NOW + days * DAY });
    }
  });

  it("signs nothing for a scope a task may not name, a scope named twice or an id that is not a task's", async () => {
    const { device } = await deviceAndWorker();
    const refused = { ok: false, code: "invalid_scopes" };
    for (const scopes of [["core", "conversation", "files"], ["core", "conversation", "vault"], ["core", "conversation", "workspace"], ["core", "core"], []]) {
      expect(await device.signTask({ task: TASK, scopes, days: 31 })).toEqual(refused);
    }
    expect(await device.signTask({ task: "short", scopes: ["core", "conversation"], days: 31 })).toEqual(refused);
  });

  it("makes a deposit the key-release Worker opens under that intent, holding those scopes alone", async () => {
    const { device, chain, worker } = await deviceAndWorker();
    const signed = await device.signTask({ task: TASK, scopes: ["core", "conversation"], days: 31 });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    const deposit = device.deposit(signed.intent, worker.recipientPk) ?? new Uint8Array();
    expect(worker.openDeposit({ chain, intent: signed.intent, cancelled: [], now: NOW, deposit })).toMatchObject({
      ok: true,
      scopes: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
    });
  });

  it("puts the deposit before it hands the intent over, and hands over none when the deposit isn't put", async () => {
    const { device, worker } = await deviceAndWorker();
    const order: string[] = [];
    const answer =
      (status: number): FetchFn =>
      async (url) => {
        order.push(new URL(url).pathname);
        return Response.json({}, { status });
      };
    const make = (status: number) =>
      routineDevice(async () => device, {
        origin: "https://api.example.com",
        backendToken: async () => "token",
        edgeOrigin: "https://edge.example.com",
        recipient: worker.recipientPk,
        store: memoryStore(),
        fetch: answer(status),
        now: () => NOW,
      });
    const put = await make(200).signTask({ task: TASK, scopes: ["core", "conversation"], days: 31 });
    expect(put).toMatchObject({ ok: true, routine: TASK, deposited: true });
    expect(order[0]).toBe("/v1/deposits");
    expect(await make(500).signTask({ task: TASK, scopes: ["core", "conversation"], days: 31 })).toEqual({ ok: false, code: "no_deposit" });
    // a build with no key-release recipient has no deposit to put either
    const bare = routineDevice(async () => device, {
      origin: "https://api.example.com",
      backendToken: async () => "token",
      edgeOrigin: "https://edge.example.com",
      recipient: undefined,
      store: memoryStore(),
      fetch: answer(200),
      now: () => NOW,
    });
    expect(await bare.signTask({ task: TASK, scopes: ["core", "conversation"], days: 31 })).toEqual({ ok: false, code: "no_deposit" });
  });

  it("cancels an ended task's intent with a statement naming that intent, which the edge's route takes, and keeps it across a restart until the route answers", async () => {
    const { device, chain, worker } = await deviceAndWorker();
    const signed = await device.signTask({ task: TASK, scopes: ["core", "conversation"], days: 31 });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    const store = memoryStore();
    const posted: { readonly url: string; readonly cancel: string }[] = [];
    const offline: FetchFn = async () => {
      throw new TypeError("offline");
    };
    const online: FetchFn = async (url, init) => {
      posted.push({ url, cancel: (JSON.parse(String(init.body)) as { cancel: string }).cancel });
      return Response.json({ sylo: { cancel: "recorded" }, keyrelease: { cancel: "recorded" } });
    };
    const make = (fetch: FetchFn) =>
      routineDevice(async () => device, {
        origin: "https://api.example.com",
        backendToken: async () => "token",
        edgeOrigin: "https://edge.example.com",
        recipient: worker.recipientPk,
        store,
        fetch,
        now: () => NOW,
      });
    // the route is unreachable: the statement is kept, not lost
    expect(await make(offline).cancel({ intent: encodeBase64url(signed.id) })).toBe("kept");
    expect(posted).toEqual([]);
    // after a restart (a new routines device on the same store) it is sent again, and the route takes it
    await make(online).resendCancels();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe(`https://edge.example.com/v1/cancel/${encodeBase64url(device.account())}`);
    const statement = decodeBase64url(posted[0]?.cancel ?? "") ?? new Uint8Array();
    expect(chain.verifyCancel(statement)).toMatchObject({ ok: true, names: "intent", role: "background" });
    // and the Worker refuses a redemption under it
    const deposit = device.deposit(signed.intent, worker.recipientPk) ?? new Uint8Array();
    expect(worker.openDeposit({ chain, intent: signed.intent, cancelled: [{ intent: signed.id }], now: NOW, deposit })).toEqual({
      ok: false,
      code: "cancelled",
    });
    // nothing is sent a third time once the route has answered
    await make(online).resendCancels();
    expect(posted).toHaveLength(1);
  });
});

describe("what the sheet for a task's key says", () => {
  const title = "Watch the flight price";

  it("names the task, how long the key lasts, and nothing of accounts when it reaches none", () => {
    expect(taskPrompt(title, 31, ["core", "conversation"])).toBe(
      `Confirm it's you to let your Sylo keep working on "${title}" for up to 31 days while you're away`,
    );
  });

  it("names the connected accounts when the key reaches them, and a browser's sign-ins when it reaches those", () => {
    expect(taskPrompt(title, 31, ["connectors", "conversation", "core"])).toBe(
      `Confirm it's you to let your Sylo keep working on "${title}" for up to 31 days while you're away, with your connected accounts`,
    );
    expect(taskPrompt(title, 31, ["connectors", "conversation", "core", "profile"])).toContain(", with your connected accounts and your browser sign-ins");
    expect(taskPrompt(title, 7, ["conversation", "core", "profile"])).toContain("for up to 7 days while you're away, with your browser sign-ins");
  });

  it("says a day for one day, keeps the model's title short and in quotes, and has no title to name without one", () => {
    expect(taskPrompt(title, 1, ["core", "conversation"])).toContain("for up to a day while");
    const long = taskPrompt(`A "very" ${"long ".repeat(30)}title`, 31, ["core", "conversation"]);
    expect(long.length).toBeLessThan(200);
    expect(long).not.toMatch(/""|\u201c/);
    expect(taskPrompt(undefined, 31, ["core", "conversation"])).toBe(
      "Confirm it's you to let your Sylo keep working on this for up to 31 days while you're away",
    );
  });

  it("never says agent, assistant or bot, and uses no dash", () => {
    for (const scopes of [
      ["core", "conversation"],
      ["connectors", "conversation", "core", "profile"],
    ]) {
      expect(taskPrompt(title, 31, scopes)).not.toMatch(/agent|assistant|\bbot\b|\u2014|\u2013/i);
    }
  });
});
