// The feed's brief changed by the model, end to end in an account's Sylo in workerd: a turn that answers the person changes it with no card and tells every device.

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type Scripted } from "@sylo/loop/testing";
import { type ClientFrame, REPLY_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));

// The web as the tests' own: one page of results, so a turn can read outside content.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]),
  }),
}));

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

async function unlock(device: Device, person: TestPerson, frames: readonly ServerFrame[]): Promise<void> {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
}

async function open(): Promise<{ person: TestPerson; device: Device }> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  await unlock(device, person, await device.open(0, REPLY_MINOR));
  return { person, device };
}

const BRIEF = "More Formula 1, less crypto";
const CHANGE = `sylo feed brief-set --text "${BRIEF}"`;

let sends = 0;

/** One message of the person's, answered by `script` and then "End n.": what the brief-set's result said (if the script ran one), and the frames the turn sent. */
async function turn(device: Device, text: string, script: Scripted[]): Promise<{ results: string[]; frames: ServerFrame[] }> {
  sends += 1;
  const end = `End ${sends}.`;
  const model = readingModel((_results, call) => script[call - 1] ?? { text: [end] });
  wire.model = model.streamFn;
  const from = device.arrivals.length;
  device.send({ type: "send", clientMessageId: `m-${sends}`, text });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 15_000);
  const last = model.calls.at(-1)?.messages ?? [];
  const results = last.flatMap((message) =>
    message.role === "toolResult" ? [message.content.map((part) => (part.type === "text" ? part.text : "")).join("")] : [],
  );
  return { results, frames: device.arrivals.slice(from).map((arrival) => arrival.frame) };
}

const briefsIn = (frames: readonly ServerFrame[]): string[] =>
  frames.flatMap((frame) => (frame.type === "feed_brief" && frame.brief.edited ? [frame.brief.text] : []));
const cardsIn = (frames: readonly ServerFrame[]): number => frames.filter((frame) => frame.type === "confirm_card").length;

describe("changing the feed's brief in a turn of an account's Sylo", () => {
  it("changes it in a turn that read nothing, with no card, and tells every device", async () => {
    const { device } = await open();
    const { results, frames } = await turn(device, "I'd like more Formula 1 and less crypto in my feed", [{ commands: [CHANGE] }]);
    expect(results.join("\n")).toContain("Changed the brief");
    expect(briefsIn(frames)).toEqual([BRIEF]);
    expect(cardsIn(frames)).toBe(0);
  }, 30_000);
});
