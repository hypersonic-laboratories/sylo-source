// The autonomy level and the confirm card (client protocol, rules 222 to 233; commands spec, rules 72 to 76), end to end in workerd on a
// dev user's own Durable Object: a device sets the level and every device is told; at proactive and transcendence your Sylo acts exactly
// as before; at conservative its write actions in a turn, a reaction turn and a background task wait for the person's yes on a confirm
// card, and a no or no answer runs nothing; and nothing your Sylo does sets the level.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { syloCommandLine } from "@sylo/cli/catalog";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import {
  AUTONOMY_MINOR,
  type AutonomyFrame,
  type AutonomyLevel,
  type ClientFrame,
  type ConfirmCardFrame,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTONOMY_SETS_A_MINUTE } from "./autonomy.ts";
import { PlainStore } from "./plain-store.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 40_000;

function ask(on: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  on.send(...frames);
  return on.drain();
}

function autonomyOf(frames: readonly ServerFrame[]): AutonomyFrame[] {
  return frames.flatMap((frame) => (frame.type === "autonomy" ? [frame] : []));
}

function types(frames: readonly ServerFrame[]): string[] {
  return frames.map((frame) => frame.type);
}

/** The answer to the set `opId` among `frames`. */
function resultOf(frames: readonly ServerFrame[], opId: string): ServerFrame | undefined {
  return frames.find((frame) => frame.type === "autonomy_result" && frame.opId === opId);
}

/** The marker the level's versions count in, as the device's sync showed it. */
async function markerOf(on: Device, client?: string): Promise<string> {
  const [frame] = autonomyOf(await on.open(0, AUTONOMY_MINOR, client));
  if (frame === undefined) {
    throw new Error("no autonomy in the sync");
  }
  return frame.store;
}

function setLevel(on: Device, opId: string, level: AutonomyLevel, version: number, store: string): Promise<ServerFrame[]> {
  return ask(on, { type: "autonomy_set", opId, level, version, store });
}

/** What a client's `hello.client` ends with to carry the mark of Transcendence acting first. */
const MARKED = "test/1.0+acts-first";

/** A device of the newest minor, connected and synced, with the marker it read. */
async function joined(userId: string, client?: string): Promise<{ readonly device: Device; readonly store: string }> {
  const opened = await connect(userId);
  return { device: opened, store: await markerOf(opened, client) };
}

/** The person's level set to `level` from version 0 by `on`. */
async function chooses(on: Device, store: string, level: AutonomyLevel): Promise<void> {
  expect(resultOf(await setLevel(on, crypto.randomUUID(), level, 0, store), "")).toBeUndefined();
}

function isReply(frame: ServerFrame, text: string): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.text === text;
}

/** The turn's checkpoint is gone: the turn is over. */
async function turnOver(userId: string): Promise<void> {
  await vi.waitFor(
    async () =>
      expect(
        await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
          return (await new PlainStore(state.storage, "local").checkpoints.get(FRONT_TURN_KEY)) !== undefined;
        }),
      ).toBe(false),
    { timeout: WAIT_MS },
  );
}

function cardsOn(on: Device): ConfirmCardFrame[] {
  return on.arrivals.flatMap(({ frame }) => (frame.type === "confirm_card" ? [frame] : []));
}

/** The notes the person's store holds, oldest first. */
function kept(userId: string): Promise<string[]> {
  return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    const notes = await new PlainStore(state.storage, "local").notes.list({ limit: 50 });
    return notes.map((note) => `${note.by}: ${note.text}`).reverse();
  });
}

function resultsAt(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

function promptAt(scripted: ScriptedModel, call: number): string {
  return textOf(scripted.calls[call]?.messages.find((message) => message.role === "system"));
}

const NOTE_ADD = 'sylo note add --text "Dentist on Friday at 10"';

describe("the autonomy level on the wire", () => {
  it("is in the sync of a connection of its minor, after the setting, as proactive until one is set; an older connection gets none", async () => {
    const opened = await connect("autonomy in the sync");
    const sync = await opened.open(0, AUTONOMY_MINOR);
    const [frame] = autonomyOf(sync);
    expect(frame).toMatchObject({ type: "autonomy", version: 0, level: "proactive", acts: "proactive" });
    expect(frame?.at).toBeUndefined();
    expect(types(sync).indexOf("autonomy")).toBe(types(sync).indexOf("pages") + 1);
    const older = await connect("autonomy in the sync");
    expect(types(await older.open(0, AUTONOMY_MINOR - 1))).not.toContain("autonomy");
  });

  it("keeps a level a device sets, tells every connection of its minor before it answers, and nothing to an older one", async () => {
    const userId = "autonomy set";
    const { device: one, store } = await joined(userId);
    const { device: other } = await joined(userId);
    const older = await connect(userId);
    await older.open(0, AUTONOMY_MINOR - 1);
    const frames = await setLevel(one, "op-1", "conservative", 0, store);
    expect(types(frames)).toEqual(["autonomy", "autonomy_result"]);
    expect(frames[0]).toMatchObject({ type: "autonomy", version: 1, level: "conservative", acts: "conservative", store });
    expect(frames[1]).toEqual({ type: "autonomy_result", opId: "op-1", outcome: "done" });
    expect(autonomyOf(await other.drain())).toEqual([frames[0]]);
    expect(autonomyOf(await older.drain())).toEqual([]);
    // Transcendence is kept, and every device is told it acts as proactive.
    const coming = await setLevel(one, "op-2", "transcendence", 1, store);
    expect(coming[0]).toMatchObject({ type: "autonomy", version: 2, level: "transcendence", acts: "proactive" });
    expect(autonomyOf(await (await connect(userId)).open(0, AUTONOMY_MINOR))[0]).toMatchObject({ level: "transcendence", acts: "proactive", version: 2 });
  });

  it("changes nothing from another version: the device alone is shown the level as it is, then refused with changed", async () => {
    const userId = "autonomy changed";
    const { device: one, store } = await joined(userId);
    const { device: other } = await joined(userId);
    await setLevel(one, "op-1", "conservative", 0, store);
    await other.drain();
    const frames = await setLevel(other, "op-2", "transcendence", 0, store);
    expect(frames.map((frame) => frame.type)).toEqual(["autonomy", "autonomy_result"]);
    expect(frames[0]).toMatchObject({ level: "conservative", version: 1 });
    expect(resultOf(frames, "op-2")).toEqual({ type: "autonomy_result", opId: "op-2", outcome: "refused", code: "changed" });
    expect(autonomyOf(await one.drain())).toEqual([]);
  });

  it("answers the level already kept as done, whatever version it names, and tells no one", async () => {
    const userId = "autonomy again";
    const { device: one, store } = await joined(userId);
    await setLevel(one, "op-1", "conservative", 0, store);
    const again = await setLevel(one, "op-1", "conservative", 0, store);
    expect(again).toEqual([{ type: "autonomy_result", opId: "op-1", outcome: "done" }]);
  });

  it("refuses a set under another store's marker as stale, before it reads the level, even for the level kept", async () => {
    const userId = "autonomy stale";
    const { device: one, store } = await joined(userId);
    await setLevel(one, "op-1", "conservative", 0, store);
    expect(await setLevel(one, "op-2", "conservative", 1, "another-store")).toEqual([
      { type: "autonomy_result", opId: "op-2", outcome: "refused", code: "stale" },
    ]);
    expect(await setLevel(one, "op-3", "proactive", 1, "another-store")).toEqual([
      { type: "autonomy_result", opId: "op-3", outcome: "refused", code: "stale" },
    ]);
  });

  it(`carries out ${AUTONOMY_SETS_A_MINUTE} sets a minute for a person and refuses the next as busy`, async () => {
    const userId = "autonomy busy";
    const { device: one, store } = await joined(userId);
    const levels: AutonomyLevel[] = ["conservative", "proactive"];
    for (let index = 0; index < AUTONOMY_SETS_A_MINUTE; index++) {
      const frames = await setLevel(one, `op-${index}`, levels[index % 2] ?? "proactive", index, store);
      expect(resultOf(frames, `op-${index}`)).toMatchObject({ outcome: "done" });
    }
    expect(resultOf(await setLevel(one, "op-last", "conservative", AUTONOMY_SETS_A_MINUTE, store), "op-last")).toEqual({
      type: "autonomy_result",
      opId: "op-last",
      outcome: "refused",
      code: "busy",
    });
  });

  it("takes neither frame from an older device: it can't set the level, and can't answer a card", async () => {
    const older = await connect("autonomy older");
    await older.open(0, AUTONOMY_MINOR - 1);
    const refused = { type: "error", code: "unknown_frame", version: SERVER_VERSION };
    expect(await ask(older, { type: "autonomy_set", opId: "op-1", level: "conservative", version: 0, store: "x" })).toEqual([refused]);
    expect(await ask(older, { type: "confirm_answer", cardId: "card-1", yes: true })).toEqual([refused]);
  });

  it("refuses an answer to a confirm card it doesn't hold as invalid_frame", async () => {
    const { device: one } = await joined("autonomy no card");
    expect(await ask(one, { type: "confirm_answer", cardId: "card-1", yes: true })).toEqual([
      { type: "error", code: "invalid_frame", version: SERVER_VERSION },
    ]);
  });

  it("reads a level that can't be read as unavailable, acted on as conservative, and a set at its version writes it anew", async () => {
    const userId = "autonomy damaged";
    const { device: one, store } = await joined(userId);
    await setLevel(one, "op-1", "conservative", 0, store);
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      state.storage.sql.exec("UPDATE autonomy SET payload = ?, version = 4", '{"v":2,"level":"full","at":1}');
    });
    const [frame] = autonomyOf(await (await connect(userId)).open(0, AUTONOMY_MINOR));
    expect(frame).toEqual({ type: "autonomy", version: 4, unavailable: true, acts: "conservative", store });
    const mended = await setLevel(one, "op-2", "proactive", 4, store);
    expect(mended[0]).toMatchObject({ level: "proactive", acts: "proactive", version: 5 });
  });
});

describe("what each level lets your Sylo do", () => {
  it("at proactive, the default, asks nothing: a turn's note is kept as it always was, and the prompt says it is Proactive", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "proactive acts";
    const { device: one } = await joined(userId);
    const scripted = scriptedModel([{ commands: [NOTE_ADD] }, { text: ["Noted."] }]);
    model.streamFn = scripted.streamFn;
    one.send({ type: "send", clientMessageId: "m-1", text: "Dentist Friday at 10" });
    await one.until((frame) => isReply(frame, "Noted."), WAIT_MS);
    await turnOver(userId);
    expect(cardsOn(one)).toEqual([]);
    expect(await kept(userId)).toEqual(["sylo: Dentist on Friday at 10"]);
    expect(promptAt(scripted, 0)).toContain("Your autonomy level is Proactive: act without being asked.");
  });

  it("at transcendence, a turn's note is kept with no card (it never needed one), and the prompt gives the level's own words", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "transcendence acts";
    const { device: one, store } = await joined(userId, MARKED);
    await chooses(one, store, "transcendence");
    const scripted = scriptedModel([{ commands: [NOTE_ADD] }, { text: ["Noted."] }]);
    model.streamFn = scripted.streamFn;
    one.send({ type: "send", clientMessageId: "m-1", text: "Dentist Friday at 10" });
    await one.until((frame) => isReply(frame, "Noted."), WAIT_MS);
    await turnOver(userId);
    expect(cardsOn(one)).toEqual([]);
    expect(await kept(userId)).toEqual(["sylo: Dentist on Friday at 10"]);
    expect(promptAt(scripted, 0)).toContain(
      "Your autonomy level is Transcendence: you're one with them. Think and act like them: act first, then tell them after.",
    );
  });

  it("at conservative, asks nothing about reading, nor about an emoji on the person's message", { timeout: TEST_MS }, async () => {
    const userId = "conservative reads";
    const { device: one, store } = await joined(userId);
    await chooses(one, store, "conservative");
    const scripted = scriptedModel([{ commands: ["sylo note list", "sylo chat react --emoji 👍"] }, { text: ["Nothing yet."] }]);
    model.streamFn = scripted.streamFn;
    one.send({ type: "send", clientMessageId: "m-1", text: "What do you know about me?" });
    await one.until((frame) => isReply(frame, "Nothing yet."), WAIT_MS);
    await turnOver(userId);
    expect(cardsOn(one)).toEqual([]);
    expect(resultsAt(scripted, 1)[1]).toContain("Reacted");
  });

  it("at transcendence, starts a background task with no card", { timeout: TEST_MS }, async () => {
    const userId = "transcendence task";
    const { device: one, store } = await joined(userId, MARKED);
    await chooses(one, store, "transcendence");
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Opening hours" --brief "Find them and note them."'] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ['sylo note add --text "Open 9 to 5"'] }, { text: ["Open 9 to 5."] }]);
    model.streamFn = splitModel(conversation, task);
    one.send({ type: "send", clientMessageId: "m-1", text: "Look up the opening hours" });
    await one.until((frame) => frame.type === "run_end", WAIT_MS);
    // The task's own reply tells them (the commands spec, rule 82); nothing outlives the test.
    await one.until((frame) => isReply(frame, "Open 9 to 5."), WAIT_MS);
    expect(cardsOn(one)).toEqual([]);
  });
});

describe("only the person sets the level", () => {
  it("has no command that sets, reads or changes it, in any catalogue a deployment offers, but the vault's request that the person set it on their device", () => {
    for (const options of [{ testActions: false }, { testActions: true }, { testActions: true, hands: true }]) {
      const { catalog } = syloCommandLine(options);
      // `sylo vault autonomy` sets nothing: it asks the person's device, where they set it after their own check (commands spec, rules 163 to 165)
      expect(
        catalog.actions.filter((action) => JSON.stringify(action).toLowerCase().includes("autonom")).map((action) => `${action.namespace} ${action.action}`),
      ).toEqual(["vault autonomy"]);
      const others = {
        namespaces: catalog.namespaces.filter((each) => each.name !== "vault"),
        actions: catalog.actions.filter((each) => each.namespace !== "vault"),
      };
      const words = JSON.stringify(others).toLowerCase();
      expect(words).not.toContain("autonom");
      expect(words).not.toContain("conservative");
      expect(words).not.toContain("transcendence");
    }
  });
});
