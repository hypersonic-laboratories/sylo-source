// What the model reads for "what is on my to-do list?" is what their Tasks shows under To Do, end to end in workerd (SYLO asks-fix-6): the reminders they
// set, the items they or Sylo wrote, and the app's own first steps still open, through the real desks of a real Sylo object.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { toDoOf } from "@sylo/protocol/client/to-do";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

void env;
const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

// What Tasks shows under To Do, from the two frames the device was last sent and the one function it draws them with.
function shown(device: Device) {
  const frames = device.arrivals.map(({ frame }) => frame);
  const todos = frames.filter((frame) => frame.type === "todos").at(-1);
  const reminders = frames.filter((frame) => frame.type === "reminders").at(-1);
  if (todos?.type !== "todos") {
    throw new Error("the device was sent no list");
  }
  return toDoOf({
    reminders: reminders?.type === "reminders" ? reminders.reminders : [],
    list: { items: todos.items, order: todos.order, offered: todos.offered ?? [] },
  });
}

function keyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

async function setUp(): Promise<Device> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  const { id: _, ...session } = person.session(keyOf(await device.open(0, LOOK_MINOR)));
  device.send(session);
  await device.drain();
  return device;
}

async function say(device: Device, scripted: ScriptedModel, text: string): Promise<string[]> {
  model.streamFn = scripted.streamFn;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(1), { timeout: 8000 });
  await vi.waitFor(() => expect(device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1)).toBe("idle"), {
    timeout: 8000,
  });
  // The history carries the earlier turns' results too: this turn's are the ones after its message.
  const messages = scripted.calls.at(-1)?.messages ?? [];
  return commandResults(messages.slice(messages.map((message) => message.role).lastIndexOf("user") + 1));
}

// each test drives a whole turn through a real Sylo object, several times: more than the default 5 s on a loaded machine
describe("sylo todo list is the Tasks list", { timeout: 30_000 }, () => {
  it("lists every row their Tasks shows under To Do, in its order, under its count: reminders, items and first steps by name", async () => {
    const device = await setUp();
    await say(
      device,
      scriptedModel([
        {
          commands: [
            "sylo todo add --title 'Buy oat milk'",
            "sylo remind add --text 'Drink water' --at 08:00 --at 10:00 --days daily --zone UTC",
            "sylo remind add --text 'Check the build' --at 09:00 --days weekdays --zone UTC",
          ],
        },
        { text: ["Done."] },
      ]),
      "Add buy oat milk to my to-dos, and remind me every 2 hours to drink water and weekdays at 9 to check the build.",
    );
    const read = (await say(device, scriptedModel([{ commands: ["sylo todo list"] }, { text: ["Here."] }]), "What is on my to-do list?")).join("\n");
    // the rows and the count are the ones the person's Tasks shows under To Do: what the device was last told of the list and of the reminders
    const plate = shown(device);
    expect(plate.count).toBeGreaterThan(3);
    expect(plate.rows.map((row) => row.kind)).toContain("first-step");
    // the count with its groups (reminders, added, first steps), so no reply has room to count fewer than the screen
    expect(read).toMatch(new RegExp(`^Tasks To Do: ${plate.count} \\([^)]+\\), in the order of Tasks:\n`));
    expect(read).toContain(`That is the whole count: say ${plate.count}, with every group in it.`);
    const rows = read.split("\n").filter((line) => /^\d+\. /.test(line));
    expect(rows).toHaveLength(plate.count);
    for (const [at, row] of plate.rows.entries()) {
      expect(rows[at]).toContain(row.title);
    }
    expect(read).not.toMatch(/not listed|to do:/);
  });

  it("ends the answer to an add with the count of their To Do, so a reply from memory still counts all of it", async () => {
    const device = await setUp();
    await say(
      device,
      scriptedModel([{ commands: ["sylo remind add --text 'Drink water' --at 08:00 --at 10:00 --days daily --zone UTC"] }, { text: ["Done."] }]),
      "Remind me to drink water.",
    );
    const added = (
      await say(device, scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'"] }, { text: ["Done."] }]), "Add buy oat milk to my to-dos.")
    ).join("\n");
    const plate = shown(device);
    expect(plate.rows.filter((row) => row.kind === "first-step").length).toBeGreaterThan(0);
    expect(added).toMatch(
      new RegExp(
        `Tasks To Do: ${plate.count} \\([^)]+\\)\\. The person sees this change and the count on a card under your reply\\. Say what is on the list only from sylo todo list\\.`,
      ),
    );
  });

  it("gives the next turn no line of the items alone to answer from: the chat prompt's Lately has no to-do, so the answer is read from the list", async () => {
    const device = await setUp();
    await say(device, scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'"] }, { text: ["Done."] }]), "Add buy oat milk to my to-dos.");
    const asked = scriptedModel([{ commands: ["sylo todo list"] }, { text: ["Here."] }]);
    await say(device, asked, "What is on my to-do list?");
    // the system prompt of every call of the turn, which is where its Lately block is
    const prompts = asked.calls.map((call) => textOf(call.messages.find((message) => message.role === "system")));
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      expect(prompt).not.toContain("- To do:");
      expect(prompt).not.toContain("Buy oat milk");
    }
  });
});
