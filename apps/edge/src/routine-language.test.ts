// A look routine's page is drawn in the language the person's app told (lab only), and its run is told that language too, end to end in workerd.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, scriptedModel, splitModel } from "@sylo/loop/testing";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// The web as the tests' own: one page of results, so a turn can read outside content.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<{ title: string; url: string; snippet: string }[]> =>
      Promise.resolve([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]),
  }),
}));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 20_000;
const FLOW_MS = 120_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

async function setUp(mode: "lab" | undefined, tag: string | undefined) {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  if (mode !== undefined) {
  }
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, SERVER_MINOR, "test/1.0", ["reply_language"])).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  if (tag !== undefined) {
    device.send({ type: "language_set", tag });
  }
  await device.drain();
  return { person, backend, device };
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

function later(): string {
  const at = new Date(Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

/** The Morning plan, run now once: what its model was sent and what it said. */
async function planRun(mode: "lab" | undefined, tag: string | undefined, lateTag?: string): Promise<{ readonly sent: string; readonly said: string[] }> {
  const world = await setUp(mode, tag);
  const { person, backend, device } = world;
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });
  const conversation = scriptedModel([
    { commands: [`sylo schedule create --title 'Morning plan' --instructions 'Look at their day' --at ${later()} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ]);
  const plan = `\`\`\`sylo-plan\n${JSON.stringify({ for: "day", date: "2026-11-03", events: [{ at: "09:30", title: "Standup" }] })}\n\`\`\``;
  const task = scriptedModel([{ text: [plan] }]);
  const split = splitModel(conversation, task);
  model.streamFn = (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : split(modelArg, context, options);
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = frame as RoutineCardFrame;
  const routine = person.routineIntent(card, { look: true });
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await idle(device);
  await runInDurableObject(stubOf(person.name), (_instance, state) => {
    state.storage.sql.exec("UPDATE routines SET slot = ? WHERE routine = ?", "plan", routine.routine);
  });
  const requestId = `run-${crypto.randomUUID()}`;
  device.send({ type: "routine_run", requestId, routine: routine.routine });
  await device.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  const running = runInDurableObject(stubOf(person.name), (instance) => instance.alarm());
  if (lateTag !== undefined) {
    // the app says its language a moment after the run was due: the run waits for it
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(task.calls.length).toBe(0);
    device.send({ type: "language_set", tag: lateTag });
  }
  await running;
  await vi.waitFor(() => expect(task.calls.length).toBe(1), { timeout: WAIT_MS });
  const said = (): string[] =>
    device.arrivals.flatMap((arrival) =>
      arrival.frame.type === "message" && arrival.frame.from === "sylo" && arrival.frame.text.includes("Standup") ? [arrival.frame.text] : [],
    );
  await vi.waitFor(() => expect(said()).toHaveLength(1), { timeout: WAIT_MS });
  return { sent: JSON.stringify(task.calls[0]?.messages), said: said() };
}

describe("a Morning plan in the person's language", { timeout: FLOW_MS }, () => {
  it.each([
    ["ko", "Korean", "**11월 3일 화요일**", '"오늘 일정"'],
    ["es", "Spanish", "**martes 3 nov**", '"Hoy"'],
  ])("lab, %s: the run is told the language and the page is drawn in it", async (tag, name, heading, tile) => {
    const { sent, said } = await planRun("lab", tag);
    expect(sent).toContain(`They read ${name}`);
    // the form and the routine's words are English, so the page's own words are asked for in the language by name
    expect(sent).toContain(`write every title, theme, note, detail and idea of the input in ${name}`);
    expect(said[0]).toContain(heading);
    expect(said[0]).toContain(tile);
  });

  it("lab: a first run before the app has said its language waits for it, and then writes and draws in it", async () => {
    const { sent, said } = await planRun("lab", undefined, "ko");
    expect(sent).toContain("They read Korean");
    expect(said[0]).toContain("**11월 3일 화요일**");
  });

  it("lab, English: unchanged", async () => {
    const { sent, said } = await planRun("lab", "en");
    expect(sent).not.toContain("They read");
    expect(sent).not.toContain("write every title, theme, note");
    expect(said[0]).toContain("**Tuesday 3 Nov**");
  });
});
