// Flights and stays to pick from, end to end in workerd, on the path a travel ask takes: the turn reads the Hub's skill and hands the search to a
// browser task. The browser task's catalogue holds `sylo ui` (rule 83) and the block it writes reaches the person's device whole (the client protocol,
// rules 937 to 939), however the task writes the list, over several lines or in one.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 60_000;

const block = (line: string): string => ["```sylo-ui", "root = Stack([p])", line, "```"].join("\n");

/** The one-line form of a fares list of two, as the loop commits it: its root first and each component a statement of its own. */
const committed = (list: string): string => ["```sylo-ui", "root = Stack([c1])", list.replace(/^p = /u, "c1 = "), "```"].join("\n");

const ASKS = [
  {
    skill: "book-a-flight",
    component: "fares",
    ask: "find me flights from New York to London next Friday, back the Sunday after",
    start: 'sylo task start --browser --title "Finding flights to London" --brief "Return flights JFK to London, out Fri 6 Nov, back Sun 8 Nov, 1 adult."',
    line: "Two nonstops. I'd take the BA one: a bag in the fare.",
    block: block(
      'p = Fares([Fare("British Airways", "JFK", "LHR", "6:30pm", "6:40am", "7h 10m", "Nonstop", "$812", "1 bag", "Kayak"), Fare("Virgin Atlantic", "JFK", "LHR", "7:15pm", "7:20am", "7h 5m", "Nonstop", "$821", "Cabin bag only", "Kayak")], "Fri 6 Nov")',
    ),
  },
  {
    skill: "book-a-hotel",
    component: "stays",
    ask: "find a hotel in Shoreditch for those nights",
    start: 'sylo task start --browser --title "Finding Shoreditch hotels" --brief "A hotel in Shoreditch, London, Fri 6 Nov to Sun 8 Nov, 1 adult."',
    line: "I'd take the Hoxton: the best rated, and free to cancel.",
    block: block(
      `p = Stays([${[
        'Stay("The Hoxton, Shoreditch", "Shoreditch", "£412 for 2 nights", "8.9", "Free cancellation", "Booking.com")',
        'Stay("citizenM Shoreditch", "Shoreditch", "£356 for 2 nights", "8.6", "Room only", "Booking.com")',
      ].join(", ")}])`,
    ),
  },
] as const;

describe("a travel ask whose turn reads the skill and starts a browser task", () => {
  it.each(ASKS)("has the browser task for $skill end on a block the device gets whole", { timeout: TEST_MS }, async (each) => {
    const device = await connect(`travel picks ${each.skill}`, env);
    await device.open(0, PROTOCOL_MINOR);
    const task = scriptedModel([{ commands: [`sylo ui show --component ${each.component}`] }, { text: [`${each.line}\n\n${each.block}`] }]);
    // The task's own reply tells the person, and keeps the block as written: no turn of the conversation reads it first (rule 82).
    const script = [{ commands: [`sylo skill read --name ${each.skill}`] }, { commands: [each.start] }, { text: ["On it."] }];
    const conversation = readingModel((results, call) => script[call - 1] ?? { text: [(results.at(-1) ?? "").split("\n\n").slice(1).join("\n\n")] });
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: each.ask });

    // The line and the block are one message of the conversation's.
    const { frame } = await device.until((arrival) => arrival.type === "message" && arrival.from === "sylo" && arrival.text.includes("sylo-ui"), WAIT_MS);
    // `sylo ui show` is in its catalogue: it reads the component's page, not `unknown_namespace`.
    const [shown] = commandResults(task.calls[1]?.messages ?? []);
    expect(shown).toContain(each.component === "fares" ? "Fares([Fare(" : "Stays([Stay(");
    expect(shown).not.toContain("unknown_namespace");
    // The block reaches a device that draws it as it was written, in the task's own reply.
    const text = frame.type === "message" ? frame.text : "";
    expect(text.startsWith(`${each.line}\n\n${each.block}`)).toBe(true);
    expect(frame.type === "message" ? frame.runId : undefined).toEqual(expect.any(String));
  });
});

// What a model writes when it lays five fares out one to a line, as the owner's flight ask on staging: a statement over several lines, which the
// block's reading by line (rule 270) drops whole, so the loop's repair has to read it as one (rule 271) or nothing is left to tap.
const FARES_OVER_LINES = [
  "```sylo-ui",
  "root = Stack([p])",
  "p = Fares([",
  '  Fare("British Airways", "JFK", "LHR", "6:30pm", "6:40am +1", "7h 10m", "Nonstop", "$812", "1 bag", "Kayak"),',
  '  Fare("Virgin Atlantic", "JFK", "LHR", "7:15pm", "7:20am +1", "7h 5m", "Nonstop", "$821", "Cabin bag only", "Kayak")',
  '], "Fri 6 Nov")',
  "```",
].join("\n");

const FLIGHT_ASKS = [
  "find me flights from New York to London next Friday, back the Sunday after",
  "Please look again for flights New York to London, leaving Fri 6 Nov and back Sun 8 Nov, and show me the fares",
] as const;
const START = 'sylo task start --browser --title "Finding flights to London" --brief "Return flights JFK to London, out Fri 6 Nov, back Sun 8 Nov, 1 adult."';
const TWO_FARES =
  'p = Fares([Fare("British Airways", "JFK", "LHR", "6:30pm", "6:40am +1", "7h 10m", "Nonstop", "$812", "1 bag", "Kayak"), Fare("Virgin Atlantic", "JFK", "LHR", "7:15pm", "7:20am +1", "7h 5m", "Nonstop", "$821", "Cabin bag only", "Kayak")], "Fri 6 Nov")';

// The task's own reply is told to the person as written (rule 82); the conversation only says it is on it.
const telling = () => {
  const script = [{ commands: ["sylo skill read --name book-a-flight"] }, { commands: [START] }, { text: ["On it."] }];
  return readingModel((results, call) => script[call - 1] ?? { text: [(results.at(-1) ?? "").split("\n\n").slice(1).join("\n\n")] });
};

describe("a flights ask whose task writes its list in a way that used to leave nothing on screen", () => {
  it.each(FLIGHT_ASKS)("puts the fares on the device when the task lays them out over several lines (%s)", { timeout: TEST_MS }, async (ask) => {
    const device = await connect(`travel lines ${ask.length}`, env);
    await device.open(0, PROTOCOL_MINOR);
    const task = scriptedModel([
      { commands: ["sylo ui show --component fares"] },
      { text: [`I'd take the BA one.\n\n${FARES_OVER_LINES}\n\nTap a fare and I'll take it from there.`] },
    ]);
    model.streamFn = splitModel(telling(), task);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });

    const { frame } = await device.until((arrival) => arrival.type === "message" && arrival.from === "sylo" && arrival.text.includes("sylo-ui"), WAIT_MS);
    expect(frame.type === "message" ? frame.text : "").toContain(`I'd take the BA one.\n\n${committed(TWO_FARES)}\n\nTap a fare and I'll take it from there.`);
  });

  it("leaves a task whose list came with its answer alone", { timeout: TEST_MS }, async () => {
    const device = await connect("travel listed", env);
    await device.open(0, PROTOCOL_MINOR);
    const task = scriptedModel([{ commands: ["sylo ui show --component fares"] }, { text: [`I'd take the BA one.\n\n${block(TWO_FARES)}`] }]);
    model.streamFn = splitModel(telling(), task);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: FLIGHT_ASKS[0] });
    await device.until((arrival) => arrival.type === "message" && arrival.from === "sylo" && arrival.text.includes("sylo-ui"), WAIT_MS);
    await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "run_end" || frame.type === "run_update")).toBe(true), {
      timeout: WAIT_MS,
    });
    expect(task.calls).toHaveLength(2);
  });
});
