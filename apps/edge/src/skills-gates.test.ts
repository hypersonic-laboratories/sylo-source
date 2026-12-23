import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SERVER_MINOR } from "./sylo.ts";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

void env;

// The Hub's skills are read from the seed, whose head lives 30 days: the clock is held at its signing, not at the day the tests run.
beforeEach(() => holdClock());
afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

const WAIT_MS = 15_000;
const TEST_MS = 40_000;
const HINT = "A skill may fit this: sylo skill read --name";
const FLIGHT_BRIEF = "Search flights for a one-way trip from SFO to JFK next Friday morning and book the best one.";

/** The newest message of the person's in the model's first call in `scripted`: for a task, its first message, the task and what follows its brief. */
function lastMessage(scripted: ScriptedModel): string {
  const users = (scripted.calls[0]?.messages ?? []).filter((message) => message.role === "user");
  return textOf(users.at(-1) as never);
}

/** Opens a device. */
async function open(userId: string): Promise<Device> {
  const device = await connect(userId, env);
  await device.open(0, SERVER_MINOR);
  return device;
}

/** Your Sylo starts a task with `brief` on a message of the person's, the task is run by `task`, and the task's first message is returned once it ends. */
async function taskFirstMessage(userId: string, brief: string, options: { readonly ask?: string } = {}): Promise<string> {
  const conversation = scriptedModel([{ commands: [`sylo task start --title "Finding it" --brief "${brief}"`] }, { text: ["On it."] }], {
    text: ["UNSCRIPTED"],
  });
  const task = scriptedModel([{ text: ["Done, nothing more to do here."] }]);
  model.streamFn = splitModel(conversation, task);
  const device = await open(userId);
  device.send({ type: "send", clientMessageId: "m-1", text: options.ask ?? "Please find that for me" });
  await device.until((frame) => frame.type === "run_end", WAIT_MS);
  // The task's own reply tells them; the test ends after it.
  await device.until((frame) => frame.type === "message" && frame.text === "Done, nothing more to do here.", WAIT_MS);
  await vi.waitFor(() => expect(device.arrivals.findLast((arrival) => arrival.frame.type === "presence")?.frame).toMatchObject({ state: "idle" }), {
    timeout: WAIT_MS,
  });
  return lastMessage(task);
}

describe("a task", () => {
  it(
    "is given the line after its brief when the person's own message started it and the brief names the skill",
    async () => {
      const first = await taskFirstMessage("skill-gates-task", FLIGHT_BRIEF);
      expect(first).toContain(FLIGHT_BRIEF);
      expect(first).toContain(`${HINT} flight-booking.`);
      // After the brief.
      expect(first.indexOf(HINT)).toBeGreaterThan(first.indexOf(FLIGHT_BRIEF));
    },
    TEST_MS,
  );

  it(
    "is given none when its brief holds one word of a skill's name and no more, which a message with the same words would be given",
    async () => {
      // "flights" is a word of Book a flight's name, and the brief is about a purchase.
      const first = await taskFirstMessage("skill-gates-loose", "Find headphones for flights under 300 dollars and compare them.");
      expect(first).toContain("headphones for flights");
      expect(first).not.toContain("A skill may fit this");
    },
    TEST_MS,
  );
});

describe("a task whose brief names no skill, started by the one message of a turn that was given a skill's line", () => {
  const Ask = "Find me flights to Lisbon on the 14th";
  // The brief says nothing the matcher reads as a skill: the line can only be the turn's.
  const Brief = "Direct from London to Lisbon on 14 November, the cheapest.";

  it(
    "is given that line when the person's message was given one",
    async () => {
      const first = await taskFirstMessage("skill-gates-turn-line-full", Brief, { ask: Ask });
      expect(first).toContain("A skill may fit this");
      expect(first).toContain("sylo skill read --name flight-booking");
    },
    TEST_MS,
  );
});
