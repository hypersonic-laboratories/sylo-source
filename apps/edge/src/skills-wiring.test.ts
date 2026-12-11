// A turn that reads a skill, in workerd (the commands spec, rule 184): the person's own turn is held to none of the skill's commands, because a skill supplies
// steps and never the ask; the skill is kept for the tasks the turn starts, and the turn's end ends the mark. The skills are the Hub's staging seed this build carries.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect } from "./test-device.ts";
import { replied } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The clock is held for each test: the prompts compared are made from the time, to the minute.
beforeEach(() => holdClock());

afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  // A call a finished test's object still makes finds no script, and not the next test's.
  model.streamFn = undefined;
});

const WAIT_MS = 15_000;

describe("a turn that reads a skill", () => {
  it("is refused nothing the skill does not use, is told so, and nothing of the skill is kept once the turn ends", async () => {
    const name = "skill-wiring-turn";
    const device = await connect(name, env);
    await device.open(0, SERVER_MINOR);
    const marks = () =>
      runInDurableObject(syloStub(env, name), (_instance, state) => [...state.storage.kv.list({ prefix: "skills.followed:" })].map(([key]) => key));
    const first = scriptedModel([
      { commands: ["sylo skill read --name watch-a-price"] },
      { commands: ['sylo note search --query "hedgehog"'] },
      { text: ["Watching it."] },
    ]);
    model.streamFn = first.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "Watch the price of my flight" });
    await replied(device, "Watching it.");
    // The model read the guide's header: a guide helps and holds it to nothing.
    expect(textOf(first.calls[1]?.messages.at(-1))).toMatch(/Guide keep-watch: how to go about this kind of work\. Use what helps; it holds you to nothing\./);
    expect(textOf(first.calls[1]?.messages.at(-1))).not.toContain("only these commands run here");
    // A command the skill does not list runs: the person's ask decides, not the skill.
    expect(textOf(first.calls[2]?.messages.at(-1))).not.toContain("follows the skill");
    await vi.waitFor(async () => expect(await marks()).toEqual([]), { timeout: WAIT_MS });

    // The next turn follows no skill: the same command runs.
    const second = scriptedModel([{ commands: ['sylo note search --query "hedgehog"'] }, { text: ["Nothing yet."] }]);
    model.streamFn = second.streamFn;
    device.send({ type: "send", clientMessageId: "m-2", text: "Anything about hedgehogs?" });
    await replied(device, "Nothing yet.");
    expect(textOf(second.calls[1]?.messages.at(-1))).not.toContain("follows the skill");
  }, 40_000);
});

describe("a message about a skill", () => {
  // The newest message of the person's the call holds: a later turn's call holds the earlier messages too, as the person's words alone.
  const userMessage = (call: { messages: readonly unknown[] } | undefined): string =>
    textOf((call?.messages ?? []).filter((message) => (message as { role?: string }).role === "user").at(-1) as never);

  it("is given one line naming the skill after the message, a small ask or small talk none, and the prompt prefix the same either way", async () => {
    const name = "skill-wiring-match";
    const device = await connect(name, env);
    await device.open(0, SERVER_MINOR);
    const about = scriptedModel([{ text: ["Cancelling it is a card away."] }]);
    model.streamFn = about.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "Cancel my Netflix subscription." });
    await replied(device, "Cancelling it is a card away.");
    expect(userMessage(about.calls[0])).toContain("Cancel my Netflix subscription.");
    expect(userMessage(about.calls[0])).toContain("sylo skill read --name act-on-a-website");

    const chat = scriptedModel([{ text: ["Twelve and a half."] }]);
    model.streamFn = chat.streamFn;
    device.send({ type: "send", clientMessageId: "m-2", text: "What's 15% of 84?" });
    await replied(device, "Twelve and a half.");
    expect(userMessage(chat.calls[0])).toContain("What's 15% of 84?");
    expect(userMessage(chat.calls[0])).not.toContain("sylo skill read");
    // The line is in the message, never in the prompt: the prefix is the same for a message with a hint and a message without.
    const prefix = (call: { messages: readonly unknown[] } | undefined): string =>
      textOf((call?.messages ?? []).find((message) => (message as { role?: string }).role === "system") as never);
    expect(prefix(about.calls[0])).toBe(prefix(chat.calls[0]));
  }, 40_000);
});
