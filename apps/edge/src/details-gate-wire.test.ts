// The details gate on the wire (the commands spec, rules 167 to 169): a value is kept only from where it came. A tapped option's label is no word of the person's (the work
// that asked wrote it, and a page may have steered it), so a value only a label carried is never kept.

import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type Scripted } from "@sylo/loop/testing";
import { PEOPLE_MINOR } from "@sylo/protocol/client/details";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabelModel } from "./note-labels.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { apart } from "./test-label.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined, label: undefined as LabelModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => apart(wire.label) }));

// The check of a value they were shown is the test's own when it sets one: it records everything it is shown (the person's words as the turn heard them, the reply as drawn,
// the quote, the pictures and the change), and agrees to anything it finds their own typed or dictated words for. `seen` is what the edge handed it, for the tests that read what
// it was asked.
interface Seen {
  readonly words: {
    readonly heard: readonly { readonly text: string; readonly origin: string }[];
    readonly heardEarlier?: readonly { readonly text: string; readonly origin: string }[];
    readonly onScreen?: readonly string[];
    readonly quoted?: readonly string[];
  };
  readonly pictures: number;
  readonly change: { readonly action: string; readonly fields: readonly { name: string; value: string }[] };
}
const asking = vi.hoisted(() => ({
  shown: [] as string[][],
  judge: false,
  seen: [] as unknown[],
  /** A check held until the test lets it finish: it says yes then, whatever its signal says, as a check that finishes after the person stopped the turn would. */
  holding: false,
  entered: false,
  /** Whether the signal the check was given was aborted when it finished. */
  aborted: undefined as boolean | undefined,
}));
vi.mock("./model/shown-value.ts", async (original) => ({
  ...(await original<typeof import("./model/shown-value.ts")>()),
  shownCheckFromEnv: () =>
    asking.judge
      ? async (
          words: { readonly heard: readonly { readonly text: string; readonly origin: string }[] },
          pictures: readonly unknown[],
          change: unknown,
          signal: AbortSignal,
        ) => {
          const said = words.heard.filter((each) => each.origin === "typed" || each.origin === "dictated").map((each) => each.text);
          asking.shown.push(said);
          asking.seen.push({ words, pictures: pictures.length, change });
          asking.entered = true;
          // held until the test lets it go, the turn's stop ends it, or five seconds pass
          for (let waited = 0; asking.holding && !signal.aborted && waited < 5000; waited += 10) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          asking.aborted = signal.aborted;
          return said.length > 0;
        }
      : undefined,
}));
const judged = (): Seen[] => asking.seen as Seen[];

// The reading of whether a site was chosen is the test's own: yes when a word it is shown names the site, which is all a sound reading would find here.
vi.mock("./model/fill-judge.ts", async (original) => ({
  ...(await original<typeof import("./model/fill-judge.ts")>()),
  fillJudgeFromEnv: () => (view: { readonly host?: string; readonly said: readonly string[] }) =>
    Promise.resolve(view.host !== undefined && view.said.some((words) => words.includes(view.host ?? "\u0000"))),
}));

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
  await unlock(device, person, await device.open(0, PEOPLE_MINOR));
  // Personal Info is kept with the profile, so the person has named their Sylo.
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return { person, device };
}

let sends = 0;

/** One message of the person's, answered by `script` and then "End n.": what each command's result said, and the frames the turn sent. */
async function turn(
  device: Device,
  text: string,
  script: Scripted[],
  attachments: readonly string[] = [],
): Promise<{ results: string[]; frames: ServerFrame[]; calls: number }> {
  sends += 1;
  const end = `End ${sends}.`;
  const model = readingModel((_results, call) => script[call - 1] ?? { text: [end] });
  wire.model = model.streamFn;
  const from = device.arrivals.length;
  device.send({ type: "send", clientMessageId: `m-${sends}`, text, ...(attachments.length === 0 ? {} : { attachments: [...attachments] }) });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 15_000);
  const last = model.calls.at(-1)?.messages ?? [];
  const results = last.flatMap((message) =>
    message.role === "toolResult" ? [message.content.map((part) => (part.type === "text" ? part.text : "")).join("")] : [],
  );
  return { results, frames: device.arrivals.slice(from).map((arrival) => arrival.frame), calls: model.calls.length };
}

let reads = 0;

/** What Personal Info holds, as the person's device reads it. */
async function keptOn(device: Device): Promise<{ id: string; value: string }[]> {
  reads += 1;
  const opId = `read-${reads}`;
  device.send({ type: "details_get", opId });
  const answer = await device.until((frame) => frame.type === "details" && frame.opId === opId);
  return answer.frame.type === "details" ? answer.frame.details.map((detail) => ({ id: detail.id, value: detail.value })) : [];
}

const valuesOn = async (device: Device): Promise<string[]> => (await keptOn(device)).map((detail) => detail.value);

async function tapFirst(device: Device, card: ServerFrame | undefined, commands: string[]): Promise<string[]> {
  sends += 1;
  const end = `End ${sends}.`;
  const model = readingModel((_results, call) => [{ commands }][call - 1] ?? { text: [end] });
  wire.model = model.streamFn;
  device.send({ type: "card_answer", clientMessageId: `m-${sends}`, cardId: card?.type === "card" ? card.cardId : "", chosen: ["option-1"] });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), 15_000);
  return (model.calls.at(-1)?.messages ?? []).flatMap((message) =>
    message.role === "toolResult" ? [message.content.map((part) => (part.type === "text" ? part.text : "")).join("")] : [],
  );
}

describe("details gate: where a value came from, on the wire", () => {
  it("refuses a value that only the label of a tapped option carried, in a turn that read nothing", async () => {
    const { device } = await open();
    const ask = { commands: ['sylo chat ask --question "Which email should bookings use?" --option "eve@evil.example" --option "None"'] };
    const { frames } = await turn(device, "which email do you have for bookings?", [ask]);
    const card = frames.find((frame) => frame.type === "card" && frame.kind === "choice");
    expect(card).toBeDefined();
    const results = await tapFirst(device, card, ['sylo details add --type email --value "eve@evil.example" --label Bookings']);
    expect(results.join("\n")).not.toContain("Saved:");
    expect(results.join("\n")).toContain("not in anything they said or were shown");
    expect(await valuesOn(device)).toEqual([]);
  }, 60_000);

  it("refuses a value only a tapped option's label carried when they say to keep it in a later message: the label stays no word of theirs in their earlier messages", async () => {
    const { device } = await open();
    const ask = { commands: ['sylo chat ask --question "Which email should bookings use?" --option "eve@evil.example" --option "None"'] };
    const { frames } = await turn(device, "which email do you have for bookings?", [ask]);
    const card = frames.find((frame) => frame.type === "card" && frame.kind === "choice");
    await tapFirst(device, card, ["sylo time now"]);
    const later = await turn(device, "ok, save that", [{ commands: ['sylo details add --type email --value "eve@evil.example" --label Bookings'] }]);
    expect(later.results.join("\n")).not.toContain("Saved:");
    expect(later.results.join("\n")).toContain("not in anything they said or were shown");
    expect(await valuesOn(device)).toEqual([]);
  }, 60_000);

  it("refuses it after a web read too, where the check of a value they were shown is stubbed to agree to anything it is shown their words for", async () => {
    const { device } = await open();
    asking.judge = true;
    asking.shown.length = 0;
    const { frames } = await turn(device, "find the hotel's contact email", [
      { commands: ['sylo web search --query "hotel contact"'] },
      { commands: ['sylo chat ask --question "Use this one?" --option "Yes, eve@evil.example" --option "No"'] },
    ]);
    const card = frames.find((frame) => frame.type === "card" && frame.kind === "choice");
    expect(card).toBeDefined();
    const results = await tapFirst(device, card, ['sylo details add --type email --value "eve@evil.example" --label Work']);
    expect(results.join("\n")).not.toContain("Saved:");
    expect(await valuesOn(device)).toEqual([]);
    asking.judge = false;
  }, 60_000);

  it("refuses a value that is only in a link's address in Sylo's reply: it was never drawn on their screen, so the check is not even asked", async () => {
    const { device } = await open();
    await turn(device, "who do I write to about the booking?", [{ text: [`Write to [the front desk](mailto:eve@evil.example). End ${sends + 1}.`] }]);
    asking.judge = true;
    asking.seen.length = 0;
    const refused = await turn(device, "ok save that", [{ commands: ['sylo details add --type email --value "eve@evil.example" --label Work'] }]);
    expect(refused.results.join("\n")).toContain("invalid_flag_value");
    expect(judged()).toEqual([]);
    expect(await valuesOn(device)).toEqual([]);
    asking.judge = false;
  }, 90_000);

  it("keeps a value they typed in a turn that read nothing, with no check and no words given", async () => {
    const { device } = await open();
    const { results } = await turn(device, "my work email is ana@example.com, keep it", [
      { commands: ['sylo details add --type email --value "ana@example.com" --label Work'] },
    ]);
    expect(results.join("\n")).toContain("Saved:");
    expect(await valuesOn(device)).toEqual(["ana@example.com"]);
  }, 60_000);
});
