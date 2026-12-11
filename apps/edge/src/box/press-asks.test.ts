// A press held for the person's go-ahead in a browser task (the commands spec, rule 85), end to end: a press presses at once and a question reaches the person themselves,
// with no take-over on their devices. Nothing reads a press
// here (no model), so the click is held as one never read is.

import { HELD_PRESS, UNJUDGED } from "@sylo/cli/namespaces/browser";
import { textOf } from "@sylo/loop/testing";
import { TAPPED_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { LOGIN, type Mocked, readByTask, type SetUpOptions, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): readonly string[] {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  return [];
}

const TASK: SetUpOptions["task"] = [{ commands: ["sylo browser observe"] }, { commands: ["sylo browser click --ref e3"] }, { text: ["Held."] }];

const lab = (): SetUpOptions => ({ task: TASK, modes: true });

async function pressed(world: World): Promise<string> {
  world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
  await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThanOrEqual(4), { timeout: WAIT_MS });
  return readByTask(world.task).join("\n");
}

const QUESTION = "Sign in at Example now?";
const ASKING: SetUpOptions["task"] = [
  { commands: ["sylo browser observe"] },
  { commands: ["sylo browser click --ref e3"] },
  { commands: [`sylo task ask --question '${QUESTION}' --option 'Yes, go ahead' --option 'Not now'`] },
];

describe("a press the task meets held for the person's go-ahead", () => {
  it(
    "in lab, which has no gates, presses at once: no go-ahead text, no hand-over",
    async () => {
      const world = await setUpWorld(mocked, serve, LOGIN, lab());
      const read = await pressed(world);
      expect(read).not.toContain(HELD_PRESS.message);
      expect(read).not.toContain(UNJUDGED.message);
      expect(world.box.brokers[0]?.ops()).toContain("click");
    },
    WAIT_MS * 3,
  );

  it(
    "in lab its question reaches the person themselves, once, with no take-over, where the conversation would have answered it for them",
    async () => {
      const world = await setUpWorld(mocked, serve, LOGIN, { ...lab(), task: ASKING });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const { frame } = await world.phone.until((each) => each.type === "run_update" && each.state === "waiting", WAIT_MS);
      expect(frame).toMatchObject({ type: "run_update", state: "waiting" });
      const arrived = world.phone.arrivals.map((each) => JSON.stringify(each.frame));
      expect(arrived.filter((line) => line.includes(QUESTION))).not.toEqual([]);
      expect(world.phone.arrivals.filter((each) => each.frame.type === "run_update" && "handover" in each.frame && each.frame.handover === true)).toEqual([]);
      // only the question card: nothing else said that the task needs them
      expect(arrived.filter((line) => /take control|needs you/iu.test(line))).toEqual([]);
    },
    WAIT_MS * 3,
  );

  it(
    "in lab a tap on its question's buttons reaches that task however much was said since, which goes on with the answer",
    async () => {
      const world = await setUpWorld(mocked, serve, LOGIN, { ...lab(), task: ASKING, minor: TAPPED_MINOR });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const { frame: asked } = await world.phone.until((each) => each.type === "message" && each.from === "sylo" && each.text.includes(QUESTION), WAIT_MS);
      if (asked.type !== "message" || asked.from !== "sylo") {
        throw new Error("no question");
      }
      // the answers are the buttons of that one message
      expect(asked.text).toContain('Button("Yes, go ahead")');
      // the conversation says something else meanwhile: a typed answer would no longer reach the task, but a tap on its own question still does
      world.phone.send({ type: "send", clientMessageId: "m-2", text: "Is that safe?" });
      await world.phone.until(
        (each) => each.type === "message" && each.from === "sylo" && each.seq > asked.seq && each.runId === undefined && each.text === "Done.",
        WAIT_MS,
      );
      const before = world.task.calls.length;
      world.phone.send({ type: "send", clientMessageId: "tap-1", text: "Yes, go ahead", tapped: asked.messageId });
      await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThan(before), { timeout: WAIT_MS });
      const heard = (world.task.calls.at(-1)?.messages ?? []).filter((message) => message.role === "user").map(textOf);
      expect(heard.at(-1)).toBe("Yes, go ahead");
    },
    WAIT_MS * 3,
  );
});
