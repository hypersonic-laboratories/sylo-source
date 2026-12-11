// A bare "yes" to a removal's "all?" question is read by the turn's model, which removes the rows with its own commands (lab, scripted model). The object is `ModesSylo` (vitest.main.ts), as pending-flow.test.ts.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, isIntakeCall, readingModel, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const FLOW_MS = 90_000;
afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
  (globalThis as { loopModes?: string | undefined }).loopModes = undefined;
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

async function setUp(mode: "lab" | undefined) {
  const person = new TestPerson();
  serve(new TestBackend(person));
  if (mode !== undefined) {
    (globalThis as { loopModes?: string }).loopModes = `${encodeBase64url(person.account)}=${mode}`;
  }
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
  const welcome = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, device };
}

type World = Awaited<ReturnType<typeof setUp>>;

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
const repliesOf = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));

/** One message of the person's: the intake plans `items`, the turn's model (when it runs) answers with `replies`; waits until the object is idle and a reply has arrived. */
async function say(world: World, text: string, items: readonly object[], replies: readonly Scripted[] = []) {
  const { device } = world;
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items })] }, { answersIntake: true });
  const conversation = scriptedModel(replies);
  model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options);
  const heard = repliesOf(device).length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(intake.calls.length + conversation.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
  // The reply itself, not a count of frames: the ack and presence frames of an earlier idle also grow `arrivals`, and under load a turn's reply comes after them.
  await vi.waitFor(() => expect(repliesOf(device).length).toBeGreaterThan(heard), { timeout: WAIT_MS });
  await idle(device);
  return { conversation, intake };
}

const answer = (words: string, act?: object): object => ({ words, route: "answer", ...(act === undefined ? {} : { act }) });

describe("a yes to a removal's 'all?' question is the turn's model's to read", { timeout: FLOW_MS }, () => {
  it("'Delete all my to-dos' asks, a bare 'Yes please' removes nothing in code, and the model's own remove commands take both rows off", async () => {
    const world = await setUp("lab");
    for (const title of ["buy milk", "buy eggs"]) {
      const words = `Add a to-do: ${title}`;
      await say(world, words, [answer(words)], [{ commands: [`sylo todo add --title '${title}'`] }, { text: ["Added."] }]);
    }
    const remove = "Delete all my to-dos";
    await say(world, remove, [answer(remove, { remove: { kind: "todo", words: "" } })]);
    expect(repliesOf(world.device).at(-1)).toBe("Remove all 2 items from your list?");
    const yes = await say(
      world,
      "Yes please",
      [answer("Yes please")],
      [{ commands: ["sylo todo remove --title 'buy milk'", "sylo todo remove --title 'buy eggs'"] }, { text: ["Both are off your list."] }],
    );
    expect(repliesOf(world.device).at(-1)).toBe("Both are off your list.");
    const results = commandResults(yes.conversation.calls.at(-1)?.messages ?? []);
    expect(
      results.filter((each) => /taken off Tasks/u.test(each)),
      results.join(" | "),
    ).toHaveLength(2);
  });

  it("'Cancel all my reminders' asked, a bare 'Yes please' cancels nothing in code, and the model's own cancel commands end both", async () => {
    const world = await setUp("lab");
    const at = `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T08:00`;
    for (const text of ["call the dentist", "buy flowers"]) {
      const words = `Remind me to ${text} tomorrow at 8`;
      await say(world, words, [answer(words)], [{ commands: [`sylo remind add --text '${text}' --at ${at} --zone UTC`] }, { text: ["Set."] }]);
    }
    await say(world, "Cancel all my reminders", [answer("Cancel all my reminders")], [{ text: ["All 2 reminders?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("All 2 reminders?");
    const ids = (listed: string): string[] => [...listed.matchAll(/\bm-[a-z0-9]+\b/gu)].map((each) => each[0]);
    const reading = readingModel((seen, call) => {
      if (call === 1) {
        return { commands: ["sylo remind list"] };
      }
      const [first, second] = ids(seen.find((each) => /^m-[a-z0-9]+: /u.test(each)) ?? "");
      return call === 2 ? { commands: [`sylo remind cancel --id ${first}`, `sylo remind cancel --id ${second}`] } : { text: ["Both are cancelled."] };
    });
    const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [answer("Yes please")] })] }, { answersIntake: true });
    model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : reading).streamFn(modelArg, context, options);
    world.device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Yes please" });
    await vi.waitFor(() => expect(repliesOf(world.device).at(-1)).toBe("Both are cancelled."), { timeout: WAIT_MS });
    await idle(world.device);
    const results = commandResults(reading.calls.at(-1)?.messages ?? []);
    expect(
      results.filter((each) => /Reminder cancelled/u.test(each)),
      results.join(" | "),
    ).toHaveLength(2);
  });

  it("'Remove my buy to-do' asks which, 'all' lapses the question to the model, a bare 'Yes' after it, and the model's own remove commands take both rows off", async () => {
    const world = await setUp("lab");
    for (const title of ["buy milk", "buy eggs"]) {
      const words = `Add a to-do: ${title}`;
      await say(world, words, [answer(words)], [{ commands: [`sylo todo add --title '${title}'`] }, { text: ["Added."] }]);
    }
    const remove = "Remove my buy to-do";
    await say(world, remove, [answer(remove, { remove: { kind: "todo", words: "buy" } })]);
    expect(repliesOf(world.device).at(-1)).toContain("Which item do you mean?");
    // "all" picks no row: code takes nothing and the turn's model answers it
    const all = await say(world, "all", [answer("all")], [{ text: ["Both of them?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("Both of them?");
    expect(all.conversation.calls.length).toBeGreaterThan(0);
    const yes = await say(
      world,
      "Yes",
      [answer("Yes")],
      [{ commands: ["sylo todo remove --title 'buy milk'", "sylo todo remove --title 'buy eggs'"] }, { text: ["Both are off your list."] }],
    );
    expect(repliesOf(world.device).at(-1)).toBe("Both are off your list.");
    const results = commandResults(yes.conversation.calls.at(-1)?.messages ?? []);
    expect(
      results.filter((each) => /taken off Tasks/u.test(each)),
      results.join(" | "),
    ).toHaveLength(2);
  });
});
