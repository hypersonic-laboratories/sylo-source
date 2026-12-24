// A Hub tool app end to end in a dev user's Sylo (the apps spec, rules 15 to 22; the hub spec, rule 28): a device adds it, the model runs its tool in a real
// sandbox, and a Hub that withdraws it deletes it from the person's apps. The Hub is the seed the Hub's build makes and a test key signs.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import type { SparksFrame } from "@sylo/protocol/client/frames";
import type { SlackDelivered, SlackEnvelope } from "@sylo/slack/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { PlainStore } from "./plain-store.ts";
import { type HubSeed, materialOfSeed } from "./skills/hub.ts";
import { HubLive } from "./skills/hub-live.ts";
import { sparksOf } from "./sparks.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, hub: "published", asked: [] as string[] }));
vi.mock("./turn-host.ts", () => ({
  // The turns' and the tasks' model books what each call cost on the guard it is handed, as the real layer does: a turn's is the person's own, and a task a Hub
  // app started is the app's too.
  turnModel: (_env: unknown, _log: unknown, _purpose: unknown, guard?: { record(usd: number, calls?: number): void }) => {
    const inner = model.streamFn;
    return inner === undefined
      ? undefined
      : (...args: Parameters<StreamFn>) => {
          guard?.record(TURN_USD, 1);
          return inner(...args);
        };
  },
  // The model behind an app's AI calls: it answers as the app asked, and keeps what it was given so a test can read it.
  // It books what the call cost on the guard it is handed, as the real layer does.
  labelModel:
    (_env: unknown, _log: unknown, _purpose: unknown, guard?: { record(usd: number, calls?: number): void }) => async (request: { readonly user: string }) => {
      model.asked.push(request.user);
      guard?.record(CALL_USD, 1);
      return { text: '{"decisions":["Ship on Friday"],"steps":[],"questions":[]}', usage: undefined, reason: "stop" };
    },
}));
// The Hub this build carries, per test: the signed seed of the app as published, or as the Hub later withdrew it.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  // Read when the Sylo is made, so a test's choice of Hub stands for that test.
  return Object.defineProperty({}, "HUB_SEED_TEXT", { get: () => JSON.stringify(fixture[model.hub]), enumerable: true });
});

const CALL_USD = 0.002;
const TURN_USD = 0.001;
const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
/** The hash of the manifest a Hub's seed holds for the app: what a page of that Hub shows the person, and a device sends back when they add it. */
const manifestOf = (hub: keyof typeof seeds): string => (JSON.parse(seeds[hub].index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "";
const SHOWN = { "meeting-notes": manifestOf("published") };

beforeEach(() => {
  model.hub = "published";
  model.asked = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.published.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function device(userId: string): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
  await current.drain();
  return current;
}

const said = (current: Device, text: string): Promise<unknown> =>
  current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);
let meters = 0;
/** The person's week of Sparks by category, as their device asks for it, by category. */
async function rows(current: Device): Promise<Record<string, number>> {
  const frame = await week(current);
  return Object.fromEntries((frame.breakdown ?? []).map((row) => [row.category, row.sparks]));
}

async function week(current: Device): Promise<SparksFrame> {
  meters += 1;
  const requestId = `meter-${meters}`;
  current.send({ type: "sparks_get", requestId, breakdown: true });
  const { frame } = await current.until((each) => each.type === "sparks" && each.requestId === requestId, WAIT_MS);
  if (frame.type !== "sparks") {
    throw new Error("not a sparks frame");
  }
  return frame;
}
const lastRead = (scripted: ScriptedModel, call: number): string => textOf(scripted.calls[call]?.messages.at(-1));

describe("a Hub tool app a person added", () => {
  it("runs its tool in a sandbox for the model, whose reading of it is marked as outside words", { timeout: TEST_MS }, async () => {
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "we said friday"'] }, { text: ["Done."] }]);
    model.streamFn = scripted.streamFn;
    const userId = `hub-app-${crypto.randomUUID()}`;
    const current = await device(userId);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Sum up the notes from today" });
    await said(current, "Done.");
    expect(textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"))).toContain("meeting-notes");
    expect(lastRead(scripted, 1)).toContain("Ship on Friday");
    expect(model.asked.filter((each) => each.startsWith("<notes>"))).toEqual(["<notes>\nwe said friday\n</notes>"]);
  });

  it("is no namespace of a person who did not add it", { timeout: TEST_MS }, async () => {
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "x"'] }, { text: ["No."] }]);
    model.streamFn = scripted.streamFn;
    const current = await device(`hub-app-none-${crypto.randomUUID()}`);
    current.send({ type: "send", clientMessageId: "one", text: "Sum up" });
    await said(current, "No.");
    expect(lastRead(scripted, 1)).toBe("error unknown_namespace: No namespace is named meeting-notes.\nhint: sylo help lists the namespaces.");
    expect(model.asked.filter((each) => each.startsWith("<notes>"))).toEqual([]);
  });

  it("is told to each turn as added, then as removed once they take it out, and a command naming it answers that it isn't added", {
    timeout: TEST_MS,
  }, async () => {
    // The Sylo's own join of the record, the desk and the turn: what a turn's line says and what the command line answers come from the person's record.
    const scripted = scriptedModel([{ text: ["Hi."] }, { commands: ['sylo meeting-notes summarize --notes "x"'] }, { text: ["It isn't added."] }]);
    model.streamFn = scripted.streamFn;
    const current = await device(`hub-app-removed-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "hello" });
    await said(current, "Hi.");
    const added = textOf(scripted.calls[0]?.messages.find((message) => message.role === "user"));
    expect(added).toContain('"Meeting notes" (meeting-notes, added)');
    // they take it out on a device
    current.send({ type: "apps_set", apps: [...DEFAULT_APPS], shown: {} });
    await current.until((frame) => frame.type === "apps" && !(frame.apps ?? []).some((entry) => entry.app === "meeting-notes"), WAIT_MS);
    current.send({ type: "send", clientMessageId: "two", text: "use meeting notes on the call" });
    await said(current, "It isn't added.");
    // the turn's line says removed, and the earlier message is not replayed as added
    const users = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "user").map(textOf);
    expect(users.at(-1)).toContain('"Meeting notes" (meeting-notes, removed)');
    expect(users.join("\n")).not.toContain("(meeting-notes, added)");
    // and the command's own answer is the app's state now
    expect(lastRead(scripted, 2)).toBe(
      "error unknown_namespace: Meeting notes isn't added: they removed it, so it can't run.\nhint: Tell them that in a line and that they add it again from its page in the Hub, then do the work here yourself.",
    );
    expect(model.asked.filter((each) => each.startsWith("<notes>"))).toEqual([]);
  });

  it("does not run for a person who was shown another manifest than the server's: it is added, but granted nothing", { timeout: TEST_MS }, async () => {
    // The server's Hub already has the version that also asks for tasks; the person's device showed the earlier page and sent that manifest's hash.
    model.hub = "widened";
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "x"'] }, { text: ["No."] }]);
    model.streamFn = scripted.streamFn;
    const current = await device(`hub-app-stale-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps" && (frame.apps ?? []).some((entry) => entry.app === "meeting-notes"), WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Sum up" });
    await said(current, "No.");
    expect(lastRead(scripted, 1)).toContain("unknown_namespace");
    expect(model.asked.filter((each) => each.startsWith("<notes>"))).toEqual([]);
  });

  it("tells the devices it is held and runs after one tap: the add sent again with the manifest the page shows", { timeout: TEST_MS }, async () => {
    // The server's Hub holds the version that also asks for tasks; the person added the earlier page, so their app waits and the devices are told what to show.
    model.hub = "widened";
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "we said friday"'] }, { text: ["Done."] }]);
    model.streamFn = scripted.streamFn;
    const current = await device(`hub-app-update-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    const held = await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"] !== undefined, WAIT_MS);
    expect(held.frame.type === "apps" && held.frame.hub).toEqual({
      "meeting-notes": { state: "held", manifest: manifestOf("widened"), sparks: { today: 0, week: 0 } },
    });
    current.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": manifestOf("widened") } });
    const running = await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    expect(running.frame.type === "apps" && running.frame.hub?.["meeting-notes"]?.manifest).toBe(manifestOf("widened"));
    current.send({ type: "send", clientMessageId: "one", text: "Sum up the notes from today" });
    await said(current, "Done.");
    expect(lastRead(scripted, 1)).toContain("Ship on Friday");
  });

  it("is read from a Slack DM while it asks for no write, and no more once an accepted update of the same code asks for one", {
    timeout: TEST_MS,
  }, async () => {
    // The Hub as the object reads it now, so the newer version arrives in a Sylo that already built its command line from the older one.
    vi.spyOn(HubLive.prototype, "material").mockImplementation(async () => materialOfSeed(seeds[model.hub as keyof typeof seeds] as unknown as HubSeed));
    const command = 'sylo meeting-notes summarize --notes "we said friday"';
    const scripted = scriptedModel([{ commands: [command] }, { text: ["Read."] }, { commands: [command] }, { text: ["Refused."] }]);
    model.streamFn = scripted.streamFn;
    const userId = `hub-app-slack-${crypto.randomUUID()}`;
    const current = await device(userId);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    const dm = async (eventId: string, ts: string): Promise<SlackDelivered> => {
      const binding = { teamId: "T1", channel: "D1", threadRoot: "100.1", slackUser: "U1" };
      const sent: SlackEnvelope = { eventId, binding, kind: "dm", ts, text: "Sum up the notes from today", context: [] };
      return (syloStub(env, userId) as unknown as { slackDeliver(name: string, envelope: SlackEnvelope): Promise<SlackDelivered> }).slackDeliver(userId, sent);
    };
    expect(await dm("Ev1", "100.1")).toBe("taken");
    await said(current, "Read.");
    expect(lastRead(scripted, 1)).toContain("Ship on Friday");
    // The same code, with a manifest that also asks for tasks: the person takes it from its page.
    model.hub = "widened";
    current.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": manifestOf("widened") } });
    await current.until(
      (frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running" && frame.hub["meeting-notes"].manifest === manifestOf("widened"),
      WAIT_MS,
    );
    const asked = model.asked.length;
    expect(await dm("Ev2", "100.2")).toBe("taken");
    await said(current, "Refused.");
    expect(lastRead(scripted, 3)).toContain("not_allowed");
    expect(model.asked.slice(asked).filter((each) => each.startsWith("<notes>"))).toEqual([]);
  });

  it("tells the devices what the app's AI calls cost after a run, as the Sparks of the dollars the account booked", { timeout: TEST_MS }, async () => {
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "we said friday"'] }, { text: ["Done."] }]);
    model.streamFn = scripted.streamFn;
    const userId = `hub-app-spend-${crypto.randomUUID()}`;
    const current = await device(userId);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    const first = await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"] !== undefined, WAIT_MS);
    expect(first.frame.type === "apps" && first.frame.hub?.["meeting-notes"]?.sparks).toEqual({ today: 0, week: 0 });
    current.send({ type: "send", clientMessageId: "one", text: "Sum up the notes from today" });
    await said(current, "Done.");
    const spent = await current.until((frame) => frame.type === "apps" && (frame.hub?.["meeting-notes"]?.sparks?.today ?? 0) > 0, WAIT_MS);
    expect(spent.frame.type === "apps" && spent.frame.hub?.["meeting-notes"]).toMatchObject({
      state: "running",
      sparks: { today: sparksOf(CALL_USD), week: sparksOf(CALL_USD) },
    });
    // The same booking is the person's: their Hub apps' Sparks moved by what the app's AI call cost, beside what their own turns cost as chat, and what the
    // app's page shows is the app's line of that row, the one number. The app's figure above holds none of the chat's.
    const answered = await week(current);
    const spentByCategory = Object.fromEntries((answered.breakdown ?? []).map((row) => [row.category, row.sparks]));
    expect(spentByCategory.apps).toBe(sparksOf(CALL_USD));
    expect(spentByCategory.other).toBeUndefined();
    expect(spentByCategory.chat).toBeGreaterThan(0);
    expect(answered.byApp).toEqual([{ app: "meeting-notes", sparks: sparksOf(CALL_USD) }]);
  });

  it("tells the devices again when the person's Sparks week renews, with no booking and no change to the record, so the page's week starts over", {
    timeout: TEST_MS,
  }, async () => {
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "we said friday"'] }, { text: ["Done."] }]);
    model.streamFn = scripted.streamFn;
    const userId = `hub-app-renewal-${crypto.randomUUID()}`;
    const current = await device(userId);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"] !== undefined, WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Sum up the notes from today" });
    await said(current, "Done.");
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.sparks?.week === sparksOf(CALL_USD), WAIT_MS);
    // The devices are told a booking a second after it (`HUB_SPEND_TELL_MS`): let that and the run's own frames pass, so what comes after the renewal is its own.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await current.drain();
    const seen = current.arrivals.length;
    // The week renews while the connection stays: nothing is booked and the record is not changed, yet the page must not keep last week's figure.
    vi.setSystemTime(Date.now() + 8 * DAY);
    // The runtime fires the alarm by itself once the clock passes it; asking for it makes the test the same whichever comes first.
    await runDurableObjectAlarm(syloStub(env, userId));
    const renewed = await vi.waitFor(
      () => {
        const found = current.arrivals.slice(seen).find((arrival) => arrival.frame.type === "apps");
        if (found === undefined) {
          throw new Error("not told yet");
        }
        return found.frame;
      },
      { timeout: WAIT_MS },
    );
    expect(renewed.type === "apps" && renewed.hub?.["meeting-notes"]?.sparks).toEqual({ today: 0, week: 0 });
  });

  it("tells the devices what the tasks an app started cost as the app's own, as well as the AI calls it made, and they are the person's Sparks as tasks", {
    timeout: TEST_MS,
  }, async () => {
    // The Hub's app that starts a task with the notes it is given: the task is the app's work, booked by the source its run keeps.
    model.hub = "tasker";
    const task = scriptedModel([{ text: ["Done."] }]);
    model.streamFn = splitModel(scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "write it up"'] }, { text: ["Started it."] }]), task);
    const current = await device(`hub-app-task-spend-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": manifestOf("tasker") } });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Use my notes app" });
    await said(current, "Started it.");
    await current.until((frame) => frame.type === "run_end", WAIT_MS);
    const cost = sparksOf(TURN_USD * task.calls.length);
    // The devices are told once the ledger has booked it: no run of the app's own tool made a call, and the figure still moves.
    const spent = await current.until((frame) => frame.type === "apps" && (frame.hub?.["meeting-notes"]?.sparks?.today ?? 0) > 0, WAIT_MS);
    expect(spent.frame.type === "apps" && spent.frame.hub?.["meeting-notes"]?.sparks).toEqual({ today: cost, week: cost });
    expect(task.calls.length).toBeGreaterThan(0);
    // Under the person's Sparks it is the Hub apps' (whatever its kind), apart from their own chat's turns.
    const spentByCategory = await rows(current);
    expect(spentByCategory.apps).toBe(cost);
    expect(spentByCategory.tasks).toBeUndefined();
    expect(spentByCategory.chat).toBeGreaterThan(0);
  });

  it("says the app on the task it starts, on its start and in its record, and the chat that asked is not the source", { timeout: TEST_MS }, async () => {
    // The task an app's tool starts is the app's work (client protocol, rule 1029): its start and its record say the app and the tool, never the chat that called it.
    model.hub = "tasker";
    const task = scriptedModel([{ commands: ['sylo note add --text "The notes app wrote this"'] }, { text: ["Done."] }]);
    model.streamFn = splitModel(scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "write it up"'] }, { text: ["Started it."] }]), task);
    const userId = `hub-app-task-source-${crypto.randomUUID()}`;
    const current = await device(userId);
    current.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": manifestOf("tasker") } });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Use my notes app. The notes app wrote this" });
    const { frame: start } = await current.until((frame) => frame.type === "run_start", WAIT_MS);
    const from = { app: "a-meeting-notes", by: "app", action: "summarize" };
    expect(start).toMatchObject({ type: "run_start", source: from });
    await current.until((frame) => frame.type === "run_end", WAIT_MS);
    current.send({ type: "run_detail_get", opId: "detail-app", runId: start.type === "run_start" ? start.runId : "" });
    const { frame: detail } = await current.until((frame) => frame.type === "run_detail" && frame.opId === "detail-app", WAIT_MS);
    expect(detail).toMatchObject({ type: "run_detail", source: from });
    // What the task keeps says the app and the task too.
    const [note] = await runInDurableObject(syloStub(env, userId), (_instance, state) => new PlainStore(state.storage, "local").notes.list({ limit: 5 }));
    expect(note).toMatchObject({ text: "The notes app wrote this", source: { ...from, run: start.type === "run_start" ? start.runId : "" } });
  });

  it("tells the devices the last booking too: a task that books three times inside the second they are told in is told whole", {
    timeout: TEST_MS,
  }, async () => {
    // The announce is once a second at most, so bookings that come together share one frame. The frame that goes carries every booking made before it, not the
    // first alone: a task of three model calls ends on a figure of three, and a device told only the first would show the app costing less than it did, for good.
    model.hub = "tasker";
    const task = scriptedModel([{ commands: ["sylo time now"] }, { commands: ["sylo time now"] }, { text: ["Done."] }]);
    model.streamFn = splitModel(scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "write it up"'] }, { text: ["Started it."] }]), task);
    const current = await device(`hub-app-announce-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": manifestOf("tasker") } });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Use my notes app" });
    await said(current, "Started it.");
    await current.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(task.calls.length).toBe(3);
    const whole = sparksOf(TURN_USD * 3);
    expect(sparksOf(TURN_USD)).toBeLessThan(whole);
    const told = await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.sparks?.today === whole, WAIT_MS);
    expect(told.frame.type === "apps" && told.frame.hub?.["meeting-notes"]?.sparks).toEqual({ today: whole, week: whole });
  });

  it("is deleted from the person's apps when the Hub has withdrawn it, and the devices are told", { timeout: TEST_MS }, async () => {
    // This build's Hub already withdrew it: the person's device lists it from an older Hub, and their Sylo takes it out of the record.
    model.hub = "withdrawn";
    const userId = `hub-app-withdrawn-${crypto.randomUUID()}`;
    const current = await device(userId);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps" && (frame.apps ?? []).some((entry) => entry.app === "meeting-notes"), WAIT_MS);
    await current.until((frame) => frame.type === "apps" && !(frame.apps ?? []).some((entry) => entry.app === "meeting-notes"), WAIT_MS);
    // A device that connects afterwards is given the record without it.
    const later = await connect(userId);
    later.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
    const synced = await later.until((frame) => frame.type === "apps", WAIT_MS);
    expect(synced.frame.type === "apps" && synced.frame.apps?.map((entry) => entry.app)).toEqual(DEFAULT_APPS.map((entry) => entry.app));
  });
});
