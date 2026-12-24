// For the home's tests only: a home with a phone on its chat and a model that runs one `sylo` line, so a test reads back what the model would. The relay, the
// keeper and the model are the test's, so a row can answer differently where the test's phone or relay offers less than a real one, and says so.
import { pictureBytes } from "@sylo/edge/src/test-image-engine.ts";
import { expect } from "vitest";
import { buildOnce, type Frame, type GatewayAnswer, type Home, Phone, startHome } from "./test-runtime.ts";
import { until } from "./testing.ts";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const USAGE = { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 };

function events(list: readonly unknown[]): Uint8Array {
  return ENCODER.encode(`${list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

function commandStream(command: string, id: string): Uint8Array {
  const call = { index: 0, id, type: "function", function: { name: "sylo", arguments: JSON.stringify({ command }) } };
  return events([
    { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: USAGE },
  ]);
}

export function textStream(text: string): Uint8Array {
  return events([
    { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: USAGE },
  ]);
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("") : "";
}

export interface Row {
  readonly family: string;
  /** What follows `sylo`. */
  readonly command: string;
  /** `works`, or the code it's refused with. */
  readonly answers: string;
  /** What the model reads. */
  readonly says: RegExp;
  /** Why a refusal is what a home should say today: `gap` for something a home should do and can't yet, `test` for a limit of this test's phone or relay. */
  readonly refused?: "by design" | "gap" | "test";
}

export const WORKS = "works";
/** A time a reminder may be set for: at most a year ahead. */
const SOON = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 16);

export const ROWS: readonly Row[] = [
  { family: "about", command: "about show --topic your-sylo", answers: WORKS, says: /Journal/ },
  { family: "app", command: "app search --query calendar", answers: "unavailable", says: /person's phone/, refused: "test" },
  { family: "calc", command: "calc eval --expr 2+2", answers: WORKS, says: /^4/ },
  { family: "calendar", command: "calendar list", answers: "unavailable", says: /person's phone/, refused: "test" },
  { family: "call", command: "call get", answers: "unavailable", says: /Phone calls aren't available here/, refused: "test" },
  { family: "chat", command: "chat ask --question Which --option A --option B", answers: WORKS, says: /Asked/ },
  {
    family: "computer",
    command: 'computer run --code "print(1)" --language python',
    answers: "unavailable",
    says: /no computer of your own/,
    refused: "by design",
  },
  { family: "computer", command: "computer files", answers: "unavailable", says: /Their Mac isn't connected/, refused: "by design" },
  { family: "details", command: "details list", answers: WORKS, says: /No details kept yet/ },
  { family: "doc", command: "doc write --title Note --text hello", answers: WORKS, says: /version 1, 5 bytes/ },
  { family: "doc", command: "doc list", answers: WORKS, says: /"Note", version 1/ },
  { family: "feed", command: "feed list", answers: WORKS, says: /no posts yet/ },
  { family: "feed", command: "feed brief", answers: WORKS, says: /starting brief/ },
  // This test's phone holds no Files key. Saving and listing are in `at-home/blobs.test.ts`, and were run by hand on a real home.
  { family: "files", command: "files list", answers: "not_allowed", says: /keeps no Files yet/, refused: "test" },
  { family: "image", command: 'image make --prompt "a hedgehog"', answers: WORKS, says: /64 x 48|64x48/ },
  { family: "journal", command: "journal day --day 2026-11-03", answers: WORKS, says: /Nothing is in the journal for 2026-11-03/ },
  { family: "mail", command: "mail search --query hello", answers: "unavailable", says: /person's phone/, refused: "test" },
  // The default mode names the note ("Saved note #1."); lab's one memory writer answers "Saved." for a note the person asked for.
  { family: "note", command: "note add --text hello", answers: WORKS, says: /^Saved( note|\.)/ },
  { family: "note", command: "note list", answers: WORKS, says: /hello/ },
  { family: "page", command: "page list", answers: WORKS, says: /person\/you/ },
  { family: "people", command: "people list", answers: WORKS, says: /No contacts yet/ },
  { family: "remind", command: `remind add --text hello --at "${SOON}" --zone UTC`, answers: WORKS, says: /hello/ },
  { family: "remind", command: "remind list", answers: WORKS, says: /hello/ },
  { family: "schedule", command: "schedule list", answers: WORKS, says: /No routines yet/ },
  { family: "skill", command: "skill search --query travel", answers: WORKS, says: /pack-for-a-trip/ },
  { family: "task", command: "task peek", answers: WORKS, says: /No tasks are going/ },
  // A refusal the model is meant to read and act on, never "failed unexpectedly".
  { family: "task", command: "task windows", answers: "not_connected", says: /Their Chrome is not connected/, refused: "by design" },
  { family: "time", command: "time now", answers: WORKS, says: /UTC/ },
  { family: "todo", command: "todo add --title hello", answers: WORKS, says: /Added "hello"/ },
  { family: "todo", command: "todo list", answers: WORKS, says: /hello/ },
  { family: "ui", command: "ui show --component table", answers: WORKS, says: /Table/ },
  // A clip is kept in Files, which this test's phone holds no key for. The clip made through the gateway is in `apps/edge/src/home/gateway.test.ts`.
  { family: "video", command: 'video make --prompt "a hedgehog"', answers: "unavailable", says: /Files isn't open yet/, refused: "test" },
  { family: "web", command: "web search --query hello", answers: WORKS, says: /Result from the gateway/ },
];

/** Families with no row, and why. */
export const NOT_RUN: Readonly<Record<string, string>> = {
  weather: "asks a public weather service",
  bundle: "reads the sealed registry of the cloud object, which a home does not keep yet; there it answers that bundles are not offered",
  vault: "asks the person's device, and waits for it longer than this file may take",
};

/** A home on its chat: `run` has the model say a line and gives back what it reads. */
export interface CommandHome {
  readonly home: Home;
  readonly phone: Phone;
  run(words: string): Promise<string>;
  stop(): Promise<void>;
}

/** A message of a turn's request to the model, as the gateway is sent it. */
interface TurnMessage {
  readonly role: string;
  readonly content?: unknown;
  readonly tool_call_id?: string;
}

export async function startCommandHome(root: string, environment: "local" | "staging"): Promise<CommandHome> {
  /** The command the run in hand asked for, and the ids of the calls that said it: its answer is the result paired with one of them. */
  let asked: { readonly command: string; readonly calls: Set<string> } | undefined;
  let calls = 0;
  let sent = 0;
  const read: string[] = [];
  /** A turn model's answer, which runs the command a run asked for and reads back what it answered. */
  const turn = (messages: readonly TurnMessage[]): GatewayAnswer => {
    // What the run's command answered is the result paired with a call that said it, wherever it sits: the loop may add a note after it (a task's start
    // does), and a turn of another message (a reminder's, a worker's report) may land meanwhile with results of its own.
    const answered = asked === undefined ? undefined : messages.find((each) => each.role === "tool" && asked?.calls.has(each.tool_call_id ?? "") === true);
    if (answered !== undefined) {
      read.push(textOf(answered.content));
      asked = undefined;
      return { status: 200, body: textStream("Done.") };
    }
    // A turn whose command has answered (one no run asked for, or a note after the run's own answer) says it's done, and runs nothing more.
    const lastUser = messages.map((each) => each.role).lastIndexOf("user");
    if (messages.some((each, at) => at > lastUser && each.role === "tool")) {
      return { status: 200, body: textStream("Done.") };
    }
    // Otherwise the turn says the run's command; a turn with no run in hand (the report of a worker that ended) runs `time now`, nothing a test counts.
    calls += 1;
    const id = `call-${calls}`;
    asked?.calls.add(id);
    return { status: 200, body: commandStream(asked?.command ?? "sylo time now", id) };
  };
  const answer = (request: Frame, body: Uint8Array): GatewayAnswer => {
    if (request.role === "embedding") {
      return { status: 200, body: ENCODER.encode(JSON.stringify({ vectors: [] })) };
    }
    if (request.role === "search") {
      const results = [{ title: "Result from the gateway", url: "https://example.com/", snippet: "A page." }];
      return { status: 200, body: ENCODER.encode(JSON.stringify({ results })) };
    }
    if (request.role === "picture") {
      return { status: 200, body: pictureBytes("png") };
    }
    if (request.role !== "turn") {
      return { status: 200, body: textStream("ok") };
    }
    return turn((JSON.parse(DECODER.decode(body)) as { messages: TurnMessage[] }).messages);
  };
  const home = await startHome(root, buildOnce(root, environment));
  try {
    home.relay.answer = answer;
    const phone = await Phone.open(home.world, home.relay);
    await phone.connect();
    return {
      home,
      phone,
      run: async (words) => {
        const before = read.length;
        asked = { command: `sylo ${words}`, calls: new Set() };
        sent += 1;
        phone.say({ type: "send", clientMessageId: `m-${sent}`, text: `Run ${words}` });
        await until(() => read.length > before, 20_000, `what sylo ${words} answered`);
        return read[before] ?? "";
      },
      stop: () => home.stop(),
    };
  } catch (error) {
    await home.stop();
    throw error;
  }
}

/** Every family the model is offered has a row, or a reason in `notRun`: `index` is what `sylo help` answered. */
export function expectEveryFamily(index: string, rows: readonly Row[], notRun: Readonly<Record<string, string>>): void {
  const offered = [...index.matchAll(/^ {2}([a-z]+): /gm)].map((match) => match[1] ?? "");
  expect(offered.length).toBeGreaterThan(10);
  const known = new Set([...rows.map((row) => row.family), ...Object.keys(notRun)]);
  expect(
    offered.filter((family) => !known.has(family)),
    "A family a home offers has no row: add what it does at home.",
  ).toEqual([]);
}

/** What the model read is what the row states. */
export function expectRow(text: string, { answers, says, refused }: Row): void {
  expect(text, "Never the words for a handler that failed: a refusal the model can't read leaves it with nothing to tell the person.").not.toMatch(
    /internal_error/,
  );
  expect(text).toMatch(says);
  if (answers === WORKS) {
    expect(text).not.toMatch(/^error /);
    expect(refused).toBeUndefined();
  } else {
    expect(text.startsWith(`error ${answers}:`), text).toBe(true);
    expect(refused).toBeDefined();
  }
}
