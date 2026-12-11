// The card under a reply for a to-do or a reminder, end to end in workerd (client protocol, rule 1011): a turn whose command committed a change leaves one
// `receipt` frame for it, with the item's words and the count of To Do that Tasks shows, whatever the reply says, and a device that joins later is told it again.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import type { ReceiptFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { RECEIPT_SCHEDULE_MINOR } from "@sylo/protocol/client/receipts";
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

async function setUp(): Promise<{ device: Device; person: TestPerson }> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  const { id: _, ...session } = person.session(keyOf(await device.open(0, LOOK_MINOR)));
  device.send(session);
  await device.drain();
  return { device, person };
}

async function say(device: Device, scripted: ScriptedModel, text: string, calls = 2): Promise<void> {
  model.streamFn = scripted.streamFn;
  // the device is idle before the ask, so "idle" only means the turn is over once it has been told something else after the ask
  const from = device.arrivals.length;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(calls), { timeout: 8000 });
  await vi.waitFor(
    () => {
      const states = device.arrivals.slice(from).flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
      expect(states.some((state) => state !== "idle")).toBe(true);
      expect(states.at(-1)).toBe("idle");
    },
    { timeout: 8000 },
  );
}

const cards = (device: Device): ReceiptFrame[] => device.arrivals.flatMap(({ frame }) => (frame.type === "receipt" ? [frame] : []));

// each test drives whole turns through a real Sylo object: more than the default 5 s on a loaded machine
describe("the card under a reply for a to-do or a reminder", { timeout: 40_000 }, () => {
  it("leaves one card for an add with the item's words and the count Tasks shows, and Tasks gains the row", async () => {
    const { device } = await setUp();
    await say(device, scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'"] }, { text: ["Added."] }]), "Add buy oat milk to my to-dos.");
    const told = cards(device);
    expect(told).toHaveLength(1);
    const plate = shown(device);
    expect(plate.rows.map((row) => row.title)).toContain("Buy oat milk");
    expect(told[0]).toMatchObject({ kind: "todo", change: "added", standing: "current", shown: { title: "Buy oat milk", count: plate.count } });
    expect(told[0]?.turn).toBeTruthy();
    expect(told[0]?.target).toBe(plate.rows.find((row) => row.title === "Buy oat milk")?.id);
  });

  it("leaves no card when the model says it added something and ran nothing", async () => {
    const { device } = await setUp();
    await say(
      device,
      scriptedModel([{ text: ["Added oat milk to your list."] }, { text: ["Added oat milk to your list."] }]),
      "Add buy oat milk to my to-dos.",
      1,
    );
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Added oat milk"));
    expect(cards(device)).toEqual([]);
    expect(shown(device).rows.map((row) => row.title)).not.toContain("Buy oat milk");
  });

  it("leaves a card for a tick and for a put-back, each with the count after it", async () => {
    const { device } = await setUp();
    await say(device, scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'"] }, { text: ["Added."] }]), "Add buy oat milk to my to-dos.");
    const before = shown(device).count;
    await say(device, scriptedModel([{ commands: ["sylo todo done --title 'oat milk'"] }, { text: ["Done."] }]), "Tick off the oat milk.");
    await say(device, scriptedModel([{ commands: ["sylo todo undo --title 'oat milk'"] }, { text: ["Put back."] }]), "Put the oat milk back.");
    const told = cards(device);
    expect(told.map((card) => card.change)).toEqual(["added", "done", "undone"]);
    expect(told[1]?.shown).toMatchObject({ title: "Buy oat milk", count: before - 1 });
    expect(told[2]?.shown).toMatchObject({ title: "Buy oat milk", count: before });
    expect(shown(device).count).toBe(before);
  });

  it("leaves a card for a reminder set and one for a reminder cancelled, counted with the reminders", async () => {
    const { device } = await setUp();
    await say(
      device,
      scriptedModel([{ commands: ["sylo remind add --text 'Weekly summary' --at 17:00 --days fri --zone UTC"] }, { text: ["Set."] }]),
      "Every Friday at 5 remind me of the weekly summary.",
    );
    const set = cards(device)[0];
    expect(set).toMatchObject({
      kind: "reminder",
      change: "set",
      standing: "current",
      shown: { title: "Weekly summary", zone: "UTC", count: shown(device).count },
    });
    await say(device, scriptedModel([{ commands: [`sylo remind cancel --id ${set?.target}`] }, { text: ["Cancelled."] }]), "Cancel that reminder.");
    const told = cards(device);
    expect(told.map((card) => card.change)).toEqual(["set", "cancelled"]);
    expect(told[1]?.shown).toMatchObject({ title: "Weekly summary", count: shown(device).count });
  });

  it("draws the whole list in one card, every row in the order of Tasks, however many times the model reads it", async () => {
    const { device } = await setUp();
    await say(
      device,
      scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'", "sylo todo add --title 'Call the plumber'"] }, { text: ["Added."] }]),
      "Add buy oat milk and call the plumber to my to-dos.",
    );
    await say(device, scriptedModel([{ commands: ["sylo todo list", "sylo todo list"] }, { text: ["Here."] }]), "What is on my to-do list?");
    const listed = cards(device).filter((card) => card.change === "listed");
    expect(listed).toHaveLength(1);
    const plate = shown(device);
    expect(listed[0]?.shown).toMatchObject({ count: plate.count });
    const rows = (listed[0]?.shown?.rows ?? []) as { id: string; title: string }[];
    expect(rows.map((row) => row.id)).toEqual(plate.rows.map((row) => row.id));
    expect(rows.map((row) => row.title)).toEqual(plate.rows.map((row) => row.title));
  });

  it("tells a device that joins later each card again as it stood under its reply, with its words and count, and the list too", async () => {
    const { device, person } = await setUp();
    await say(
      device,
      scriptedModel([{ commands: ["sylo todo add --title 'Buy oat milk'", "sylo todo add --title 'Call the plumber'"] }, { text: ["Added."] }]),
      "Add both.",
    );
    await say(device, scriptedModel([{ commands: ["sylo todo done --title 'plumber'"] }, { text: ["Done."] }]), "Tick off the plumber.");
    await say(device, scriptedModel([{ commands: ["sylo todo list"] }, { text: ["Here."] }]), "What is on my list?");
    const count = shown(device).count;
    const joined = await connect(person.name);
    // a connection of the minor that tells a card at any standing gets what it showed; one below it gets the card it always got (below)
    const frames = await joined.open(0, RECEIPT_SCHEDULE_MINOR);
    const replayed = frames.filter((frame): frame is ReceiptFrame => frame.type === "receipt");
    const byChange = (change: string, title: string) => replayed.find((card) => card.change === change && JSON.stringify(card.shown ?? {}).includes(title));
    expect(replayed.map((card) => `${card.change}`)).toEqual(expect.arrayContaining(["added", "done", "listed"]));
    // the list's card as it stood under its reply: every row, the count of that moment
    const listed = replayed.filter((card) => card.change === "listed");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.shown).toMatchObject({ count });
    // the milk is still to do; the plumber was ticked, so the card that added it says it has changed and still shows what it showed
    expect(byChange("added", "Buy oat milk")?.standing).toBe("current");
    expect(byChange("added", "Buy oat milk")?.shown).toMatchObject({ title: "Buy oat milk", count: expect.any(Number) });
    const changed = replayed.find((card) => card.change === "added" && card.standing === "changed");
    expect(changed, JSON.stringify(replayed)).toBeDefined();
    expect(changed?.shown, JSON.stringify(changed)).toMatchObject({ title: "Call the plumber" });
    expect(byChange("done", "Call the plumber")?.shown).toMatchObject({ title: "Call the plumber", count: expect.any(Number) });
    // below that minor a card whose item has changed carries no words, as before
    const older = (await (await connect(person.name)).open(0, LOOK_MINOR)).filter((frame): frame is ReceiptFrame => frame.type === "receipt");
    expect(older.find((card) => card.change === "added" && card.standing === "changed")).toBeDefined();
    expect(older.find((card) => card.change === "added" && card.standing === "changed")?.shown).toBeUndefined();
  });

  it("tells the list again after a change in the turn that read it, so no card contradicts the one under it, and a sync tells the newest", async () => {
    const { device, person } = await setUp();
    await say(
      device,
      scriptedModel([{ commands: ["sylo todo list", "sylo todo add --title 'Buy oat milk'"] }, { text: ["Added."] }]),
      "Show my list, then add buy oat milk.",
    );
    const told = cards(device);
    expect(told.map((card) => card.change)).toEqual(["listed", "added", "listed"]);
    const [before, , after] = told;
    expect(told).toHaveLength(3);
    const countOf = (card: ReceiptFrame | undefined): number => (card?.shown as { count: number } | undefined)?.count ?? Number.NaN;
    expect(countOf(after)).toBe(countOf(before) + 1);
    expect(after?.shown).toMatchObject({ count: shown(device).count });
    expect(told[1]?.shown).toMatchObject({ title: "Buy oat milk", count: shown(device).count });
    const joined = await connect(person.name);
    const replayed = (await joined.open(0, RECEIPT_SCHEDULE_MINOR)).filter(
      (frame): frame is ReceiptFrame => frame.type === "receipt" && frame.change === "listed",
    );
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.shown).toMatchObject({ count: shown(device).count });
    // a connection below that minor is told the list live only, and an item's card without the count it showed then
    const older = (await (await connect(person.name)).open(0, LOOK_MINOR)).filter((frame): frame is ReceiptFrame => frame.type === "receipt");
    expect(older.filter((card) => card.change === "listed")).toEqual([]);
    expect(older.find((card) => card.change === "added")?.shown).toEqual({ title: "Buy oat milk" });
  });
});
