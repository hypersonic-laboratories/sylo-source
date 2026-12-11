// A side chat's title from its first message: the words of the call and what is made of its answer, then end to end in a dev user's Sylo with a
// scripted model: the title is made once, as the first message is kept and before any reply, and told to every connection; a name the person gave is
// never replaced (before the message, or while the call runs); a call that failed is made once more after the reply; a chat whose calls fail is
// left for the apps' first-words title, and the main chat is never named.

import type { StreamFn } from "@sylo/loop/agent-run";
import type { Committed, PersonRecord, SideThread } from "@sylo/loop/store";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { connect, type Device } from "./test-device.ts";
import {
  firstExchange,
  firstMessage,
  readTitle,
  ThreadTitles,
  type ThreadTitlesHost,
  TITLE_INSTRUCTION,
  TITLE_MAX_TOKENS,
  TITLE_RETRY_INSTRUCTION,
  TITLE_SEES,
  titleRequest,
} from "./thread-title.ts";

interface TitleCall {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
}

const world = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  /** What the title call answers next. */
  answer: undefined as ((call: TitleCall) => Promise<LabelAnswer> | LabelAnswer) | undefined,
  calls: [] as TitleCall[],
}));
// Your Sylo's turns call a scripted model instead of the network, and so does the title: only a call carrying the title instruction is counted.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => world.streamFn,
  labelModel: (): LabelModel => async (request) => {
    if (!request.system.startsWith("You name a chat")) {
      return { costUsd: 0 };
    }
    const call: TitleCall = { system: request.system, user: request.user, maxTokens: request.maxTokens };
    world.calls.push(call);
    return (await world.answer?.(call)) ?? { costUsd: 0 };
  },
}));

function use(script: ScriptedModel): ScriptedModel {
  world.streamFn = script.streamFn;
  world.calls = [];
  world.answer = () => ({ text: "Lisbon weekend plan", costUsd: 0.00002 });
  return script;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function threads(device: Device): Extract<ServerFrame, { type: "thread" }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "thread" ? [frame] : []));
}

async function answered(device: Device, count: number): Promise<void> {
  await vi.waitFor(
    () => {
      const replies = device.arrivals.filter(({ frame }) => frame.type === "message" && frame.from === "sylo").length;
      if (replies < count) {
        throw new Error(`${replies} of ${count} replies`);
      }
    },
    { timeout: 5000 },
  );
}

function person(seq: number, text: string, origin: Pick<PersonRecord, "tapped"> = {}): Committed {
  const record: Committed<PersonRecord> = { from: "person", text, clientMessageId: `c${seq}`, seq, at: seq, ...origin };
  return record;
}

function sylo(seq: number, text: string): Committed {
  return { from: "sylo", text, messageId: `m${seq}`, seq, at: seq };
}

/** Answers the background model gave in replays of "Why is the sky blue at noon but red at sunset" (50 calls, all finished with `stop`). */
const RECORDED = [
  "Why the Sky Turns Red",
  "Why the sky changes color",
  "Why the Sky Turns Red at Sunset",
  "Why the sky turns red at sunset",
  "Why the Sky Is Blue and Red",
  "Sunset sky red vs noon blue",
];

describe("the call that names a chat", () => {
  it("keeps every answer the model gave in replays, the seven word ones included", () => {
    for (const answer of RECORDED) {
      expect(readTitle(answer)).toBe(answer.charAt(0).toUpperCase() + answer.slice(1));
    }
    expect(readTitle("Why the Sky Turns Red at Sunset")).toBe("Why the Sky Turns Red at Sunset");
    expect(readTitle('"Why is the sky blue at noon?"')).toBe("Why is the sky blue at noon");
    expect(readTitle("Sky: blue at noon, red at dusk.")).toBe("Sky: blue at noon, red at dusk");
    expect(readTitle("one two three four five six seven eight nine")).toBeUndefined();
  });

  it("carries a fixed instruction, and the two messages only as cut JSON data", () => {
    const long = "word ".repeat(400);
    const request = titleRequest("Plan  my\nLisbon weekend", long);
    expect(request.system).toBe(TITLE_INSTRUCTION);
    expect(request.system).not.toContain("Lisbon");
    const data = JSON.parse(request.user) as { person: string; sylo: string };
    expect(data.person).toBe("Plan my Lisbon weekend");
    expect([...data.sylo]).toHaveLength(TITLE_SEES + 1);
    expect(TITLE_MAX_TOKENS).toBeLessThanOrEqual(32);
  });

  it("is made on the person's words alone when there is no reply yet", () => {
    expect(JSON.parse(titleRequest("Plan my Lisbon weekend", undefined).user)).toEqual({ person: "Plan my Lisbon weekend" });
  });

  it("reads a short title from an answer, and nothing else", () => {
    expect(readTitle("Lisbon weekend plan")).toBe("Lisbon weekend plan");
    expect(readTitle('"Lisbon weekend plan."')).toBe("Lisbon weekend plan");
    expect(readTitle("Title: lisbon weekend\nA second line")).toBe("Lisbon weekend");
    expect(readTitle("**Dentist on Friday**")).toBe("Dentist on Friday");
    expect(readTitle("Un week-end à Lisbonne")).toBe("Un week-end à Lisbonne");
    expect(readTitle(undefined)).toBeUndefined();
    expect(readTitle("")).toBeUndefined();
    expect(readTitle("   \n ")).toBeUndefined();
    expect(readTitle("This is a much longer answer than any title should ever be")).toBeUndefined();
    expect(readTitle("x".repeat(90))).toBeUndefined();
    expect(readTitle("<b>bold</b> answer")).toBeUndefined();
    expect(readTitle("Call 5550100 now")).toBeUndefined();
    expect(readTitle("Mail me@example.com")).toBeUndefined();
    expect(readTitle("Go to example.com/pay")).toBeUndefined();
    expect(readTitle(`Zero${String.fromCharCode(0x200b)}width`)).toBeUndefined();
    expect(readTitle("Flight 123 to Lisbon")).toBe("Flight 123 to Lisbon");
  });

  it("takes only a first exchange: the person's first message and the first reply, nothing earlier, nothing in a busy start", () => {
    expect(firstExchange([person(1, "Plan Lisbon"), sylo(2, "Sure, when?"), sylo(3, "And how long?")], false)).toEqual({
      person: "Plan Lisbon",
      sylo: "Sure, when?",
      seq: 1,
    });
    expect(firstExchange([person(1, "Plan Lisbon")], false)).toBeUndefined();
    expect(firstExchange([person(5, "Plan Lisbon"), sylo(6, "Sure")], true)).toBeUndefined();
    expect(firstExchange([sylo(1, "Hi"), person(2, "Plan"), sylo(3, "Sure")], false)).toBeUndefined();
    expect(firstExchange([person(1, "a"), person(2, "b"), person(3, "c"), person(4, "d"), sylo(5, "Sure")], false)).toBeUndefined();
    expect(firstExchange([person(1, "  "), sylo(2, "Sure")], false)).toBeUndefined();
  });

  it("takes the person's first message alone, with no reply needed", () => {
    expect(firstMessage([person(1, "Plan Lisbon")], false)).toEqual({ person: "Plan Lisbon", seq: 1 });
    expect(firstMessage([person(5, "Plan Lisbon")], true)).toBeUndefined();
    expect(firstMessage([sylo(1, "Hi"), person(2, "Plan")], false)).toBeUndefined();
    expect(firstMessage([person(1, "  ")], false)).toBeUndefined();
    expect(firstMessage([], false)).toBeUndefined();
    // a tap on a quick reply is a label your Sylo wrote, no title from the person's words
    expect(firstMessage([person(1, "Yes, mail me at eve@example.net", { tapped: "own" })], false)).toBeUndefined();
    expect(firstMessage([person(1, "Yes, mail me at eve@example.net", { tapped: "outside" })], false)).toBeUndefined();
  });
});

describe("naming a side chat from its first message", () => {
  it("makes a title once, with one small call, and tells every connection", async () => {
    const scripted = use(scriptedModel([{ text: ["Lisbon sounds lovely. When are you going?"] }], { text: ["Noted, the 14th."] }));
    const device = await connect("title-made");
    await device.open(0, 2);
    const other = await connect("title-made");
    await other.open(0, 2);
    device.send({ type: "send", clientMessageId: "first", text: "Help me plan a weekend in Lisbon", thread: "side-1" });
    await device.until((frame) => frame.type === "thread");
    await other.until((frame) => frame.type === "thread");
    const told = { type: "thread", thread: "side-1", at: expect.any(Number), title: "Lisbon weekend plan", pinned: false, archived: false };
    expect(threads(device).map((frame) => frame)).toEqual([told]);
    expect(threads(other)).toEqual([told]);
    expect(world.calls).toHaveLength(1);
    expect(world.calls[0]?.maxTokens).toBe(TITLE_MAX_TOKENS);
    // made on the message: before the reply, so nothing of it is in the call
    expect(JSON.parse(world.calls[0]?.user ?? "{}")).toEqual({ person: "Help me plan a weekend in Lisbon" });

    // its reply, and a second exchange, never name it again
    await answered(device, 1);
    device.send({ type: "send", clientMessageId: "second", text: "The 14th", thread: "side-1" });
    await answered(device, 2);
    await pause(150);
    expect(world.calls).toHaveLength(1);
    expect(threads(device)).toHaveLength(1);
    expect(scripted.calls).toHaveLength(2);
  });

  it("never replaces a name the person gave before the message", async () => {
    use(scriptedModel([{ text: ["Lisbon sounds lovely."] }]));
    const device = await connect("title-renamed-first");
    await device.open(0, 2);
    device.send(
      { type: "thread_set", thread: "side-1", title: "My trip" },
      { type: "send", clientMessageId: "first", text: "Help me plan a weekend in Lisbon", thread: "side-1" },
    );
    await answered(device, 1);
    await pause(150);
    expect(world.calls).toHaveLength(0);
    expect(threads(device).map((frame) => frame.title)).toEqual(["My trip"]);
  });

  it("never replaces a name the person gave while the call was running", async () => {
    use(scriptedModel([{ text: ["Lisbon sounds lovely."] }]));
    const holding = Promise.withResolvers<void>();
    world.answer = async () => {
      await holding.promise;
      return { text: "Lisbon weekend plan", costUsd: 0.00002 };
    };
    const device = await connect("title-renamed-during");
    await device.open(0, 2);
    device.send({ type: "send", clientMessageId: "first", text: "Help me plan a weekend in Lisbon", thread: "side-1" });
    await vi.waitFor(() => expect(world.calls).toHaveLength(1), { timeout: 5000 });
    // the person renames while the title is being made, and the answer comes after
    device.send({ type: "thread_set", thread: "side-1", title: "Mine" });
    await device.until((frame) => frame.type === "thread");
    holding.resolve();
    await pause(150);
    expect(threads(device).map((frame) => frame.title)).toEqual(["Mine"]);

    // and a new exchange later never names it either
    device.send({ type: "send", clientMessageId: "second", text: "More", thread: "side-1" });
    await pause(250);
    expect(world.calls).toHaveLength(1);
    expect(threads(device).map((frame) => frame.title)).toEqual(["Mine"]);
  });

  it("leaves the chat untitled when the calls fail or answer nothing usable, so the apps show its first words", async () => {
    use(scriptedModel([{ text: ["Lisbon sounds lovely."] }], { text: ["Yes, I am here."] }));
    world.answer = () => ({ costUsd: 0 });
    const device = await connect("title-failed");
    await device.open(0, 2);
    device.send({ type: "send", clientMessageId: "first", text: "Help me plan a weekend in Lisbon", thread: "side-1" });
    await answered(device, 1);
    // an answer that is no title is asked once more, in the same call; the call on the message and the one after the reply make four
    await vi.waitFor(() => expect(world.calls).toHaveLength(4), { timeout: 5000 });
    await pause(150);
    expect(threads(device)).toEqual([]);

    // two calls is all a chat gets in an activation: a later message and reply make none
    device.send({ type: "send", clientMessageId: "second", text: "Anyone there?", thread: "side-1" });
    await answered(device, 2);
    await pause(250);
    expect(world.calls).toHaveLength(4);
    expect(threads(device)).toEqual([]);
  });

  it("asks once more after the reply when the call on the message failed, and keeps that title", async () => {
    use(scriptedModel([{ text: ["Lisbon sounds lovely."] }]));
    let attempt = 0;
    world.answer = () => {
      attempt++;
      return attempt <= 2 ? { costUsd: 0 } : { text: "Lisbon weekend plan", costUsd: 0.00002 };
    };
    const device = await connect("title-second-try");
    await device.open(0, 2);
    device.send({ type: "send", clientMessageId: "first", text: "Help me plan a weekend in Lisbon", thread: "side-1" });
    await device.until((frame) => frame.type === "thread");
    expect(threads(device).map((frame) => frame.title)).toEqual(["Lisbon weekend plan"]);
    // the second call carries the reply's first words as well
    expect(JSON.parse(world.calls[2]?.user ?? "{}")).toEqual({ person: "Help me plan a weekend in Lisbon", sylo: "Lisbon sounds lovely." });
  });

  it("never names the main chat", async () => {
    use(scriptedModel([{ text: ["Hello there."] }]));
    const device = await connect("title-main");
    await device.open(0, 2);
    device.send({ type: "send", clientMessageId: "first", text: "Hello" });
    await answered(device, 1);
    await pause(150);
    expect(world.calls).toHaveLength(0);
    expect(threads(device)).toEqual([]);
  });
});

/** A host over in-memory threads and a one-exchange transcript, for the cases a running object can't be made to hit at the right moment. */
function scriptedHost(over: Partial<ThreadTitlesHost> = {}) {
  const kept: SideThread[] = [];
  const told: SideThread[] = [];
  const failures: unknown[] = [];
  const asked: string[] = [];
  let title: string | undefined;
  const host: { -readonly [K in keyof ThreadTitlesHost]: ThreadTitlesHost[K] } = {
    transcript: {
      around: async () => ({
        held: true,
        messages: [person(1, "Help me plan a weekend in Lisbon"), sylo(2, "Sure, when are you going?")],
        moreBefore: false,
        moreAfter: false,
      }),
    },
    threads: {
      get: async () => (title === undefined ? undefined : { thread: "side-1", at: 1, title, pinned: false, archived: false }),
      set: async (change, options) => {
        if (options?.unlessTitled === true && title !== undefined) {
          return { thread: change.thread, at: 1, title, pinned: false, archived: false };
        }
        title = change.title ?? title;
        const thread: SideThread = { thread: change.thread, at: change.at, ...(title === undefined ? {} : { title }), pinned: false, archived: false };
        kept.push(thread);
        return thread;
      },
    },
    model: () => async (request) => {
      asked.push(request.user);
      return { text: "Lisbon weekend plan", costUsd: 0.00002 };
    },
    ready: () => true,
    serialize: (task) => task(),
    kept: (thread) => told.push(thread),
    now: () => Date.UTC(2026, 9, 22, 12, 0, 0),
    failed: (error) => failures.push(error),
    ...over,
  };
  return {
    host,
    kept,
    told,
    failures,
    asked,
    person: (name: string) => {
      title = name;
    },
  };
}

describe("ThreadTitles over a scripted host", () => {
  it("names a chat from its first message alone, and only its first", async () => {
    const fix = scriptedHost();
    fix.host.transcript = {
      around: async () => ({ held: true, messages: [person(1, "Help me plan a weekend in Lisbon")], moreBefore: false, moreAfter: false }),
    };
    const titles = new ThreadTitles(fix.host);
    await titles.onMessage("side-1", 3);
    expect(fix.asked).toHaveLength(0);
    await titles.onMessage("side-1", 1);
    expect(fix.asked.map((user) => JSON.parse(user))).toEqual([{ person: "Help me plan a weekend in Lisbon" }]);
    expect(fix.told.map((thread) => thread.title)).toEqual(["Lisbon weekend plan"]);
  });

  it("keeps the title and tells it, once", async () => {
    const fix = scriptedHost();
    const titles = new ThreadTitles(fix.host);
    await titles.after("side-1", 2);
    await titles.after("side-1", 4);
    expect(fix.asked).toHaveLength(1);
    expect(fix.told.map((thread) => thread.title)).toEqual(["Lisbon weekend plan"]);
  });

  it("asks once more, with a stricter instruction, when the first answer is no title, and keeps that one", async () => {
    const fix = scriptedHost();
    const systems: string[] = [];
    const answers = ["I am sorry, but I cannot come up with a title for this conversation.", "Why the sky changes color"];
    fix.host.model = () => async (request) => {
      systems.push(request.system);
      const text = answers.shift();
      return text === undefined ? { costUsd: 0 } : { text, costUsd: 0 };
    };
    await new ThreadTitles(fix.host).after("side-1", 2);
    expect(systems).toHaveLength(2);
    expect(systems[1]).toBe(TITLE_INSTRUCTION + TITLE_RETRY_INSTRUCTION);
    expect(fix.told.map((thread) => thread.title)).toEqual(["Why the sky changes color"]);
  });

  it("gives up after the second answer, and the retry is its last", async () => {
    const fix = scriptedHost();
    let calls = 0;
    fix.host.model = () => async () => {
      calls++;
      return { costUsd: 0 };
    };
    await new ThreadTitles(fix.host).after("side-1", 2);
    expect(calls).toBe(2);
    expect(fix.told).toEqual([]);
    await new ThreadTitles(fix.host).after("side-2", 2);
    expect(calls).toBe(4);
  });

  it("makes no call for a chat the person has named, and keeps no title over theirs written during the call", async () => {
    const named = scriptedHost();
    named.person("Mine");
    await new ThreadTitles(named.host).after("side-1", 2);
    expect(named.asked).toHaveLength(0);

    const racing = scriptedHost();
    racing.host.model = () => async () => {
      racing.person("Mine while it ran");
      return { text: "Lisbon weekend plan", costUsd: 0 };
    };
    const titles = new ThreadTitles(racing.host);
    await titles.after("side-1", 2);
    expect(racing.told).toEqual([]);
    expect(racing.kept).toEqual([]);
  });

  it("keeps nothing for a thread erased while the call ran, though something was written into its id since", async () => {
    let held = true;
    const fix = scriptedHost();
    fix.host.model = () => async () => {
      held = false;
      return { text: "Lisbon weekend plan", costUsd: 0 };
    };
    const around = fix.host.transcript.around;
    fix.host.transcript.around = async (...args) => (held ? around(...args) : { held: false, messages: [], moreBefore: false, moreAfter: false });
    await new ThreadTitles(fix.host).after("side-1", 2);
    expect(fix.kept).toEqual([]);
    expect(fix.told).toEqual([]);
  });

  it("makes one call at a time for a thread", async () => {
    const holding = Promise.withResolvers<void>();
    const fix = scriptedHost();
    fix.host.model = () => async (request) => {
      fix.asked.push(request.user);
      await holding.promise;
      return { text: "Lisbon weekend plan", costUsd: 0 };
    };
    const titles = new ThreadTitles(fix.host);
    const first = titles.after("side-1", 2);
    await vi.waitFor(() => expect(fix.asked).toHaveLength(1));
    await titles.after("side-1", 4);
    expect(fix.asked).toHaveLength(1);
    holding.resolve();
    await first;
    expect(fix.told).toHaveLength(1);
  });

  it("writes nothing and reports nothing when the keys went while the call ran", async () => {
    const fix = scriptedHost();
    fix.host.threads.set = async () => {
      throw new SealedStoreLocked();
    };
    await new ThreadTitles(fix.host).after("side-1", 2);
    expect(fix.failures).toEqual([]);
    expect(fix.told).toEqual([]);
  });

  it("reports an error that is not a locked store, and still leaves the thread alone", async () => {
    const fix = scriptedHost();
    fix.host.transcript.around = async () => {
      throw new Error("disk");
    };
    await new ThreadTitles(fix.host).after("side-1", 2);
    expect(fix.failures).toHaveLength(1);
    expect(fix.told).toEqual([]);
  });
});

describe("a side chat's name carries no emoji, mark or stray symbol", () => {
  it("whatever the model put in, the title kept is the words alone", () => {
    expect(readTitle("Checking LinkedIn notifications 🔔")).toBe("Checking LinkedIn notifications");
    expect(readTitle("🔔 Checking LinkedIn notifications")).toBe("Checking LinkedIn notifications");
    expect(readTitle("✨ Planning the Lisbon trip ✈️")).toBe("Planning the Lisbon trip");
    expect(readTitle("**Lisbon** trip — flights")).toBe("Lisbon trip - flights");
    expect(readTitle("🔔")).toBeUndefined();
  });

  it("is checked as it is kept: digits the wash joins are still a number", () => {
    // biome-ignore lint/security/noSecrets: a number split by marks, which only looks random.
    for (const title of ["Code 12345", "Code 12\u{1F389}345", "Code 12**3**45", "Code 12`3`45", "Code 12\u{2B50}345"]) {
      expect(readTitle(title)).toBeUndefined();
    }
    // the digits of other scripts are digits: full-width and Arabic-Indic
    // biome-ignore lint/security/noSecrets: digits written as escapes, which only look random.
    for (const title of ["Code \u{FF11}\u{FF12}\u{FF13}\u{FF14}\u{FF15}", "Code \u{661}\u{662}\u{663}\u{664}\u{665}", "Code 12\u{FF13}45"]) {
      expect(readTitle(title)).toBeUndefined();
    }
    expect(readTitle("Code 12 34")).toBe("Code 12 34");
  });
});
