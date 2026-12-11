// The twice-daily reflection, in workerd, over a plaintext store with a scripted model: what it sends, what it keeps, what it drops when the person takes
// something back, that it never sends what the sensitive floor flags, that it runs twice a day and not while keys are missing, and that the day's ceiling,
// a busy object, the Remember setting and a model that fails hold it back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { KNOW_REFLECT_EVERY_MS } from "@sylo/loop/know-how";
import type { KeepingRead } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { KNOW_RETRY_MS, KnowHowDesk } from "./know-how-desk.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const NOW = Date.UTC(2026, 9, 22, 9, 0, 0);
/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };

interface Shown {
  i: number;
  from: "person" | "sylo";
  text: string;
}

/** What the call was shown: the chat block and the known block of its request. */
function chatOf(user: string): Shown[] {
  return JSON.parse(user.match(/<chat>\n(.*?)\n<\/chat>/su)?.[1] ?? "[]") as Shown[];
}

interface Known {
  id: number;
  kind: string;
  text: string;
}

function knownOf(user: string): Known[] {
  return JSON.parse(user.match(/<known>\n(.*?)\n<\/known>/su)?.[1] ?? "[]") as Known[];
}

interface Rig {
  readonly desk: KnowHowDesk;
  readonly store: PlainStore;
  readonly requests: string[];
  readonly learned: number[];
  readonly booked: number[];
  readonly wakes: number[];
  readonly reported: unknown[];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly flags: {
    ready: boolean;
    busy: boolean;
    /** Whether the account's day has room: the model's guard sends nothing once it has none. */
    allowed: boolean;
    setting: KeepingRead;
    model: LabelModel | undefined;
    hidden: { seqs: ReadonlySet<number>; quotes: readonly string[] } | undefined;
    cost: number;
  };
  readonly clock: { at: number };
}

/** The answer to a request, by what it showed: undefined is a call that answers nothing. */
type Answerer = (chat: Shown[], known: Known[], call: number) => string | undefined;

async function withRig<T>(name: string, answer: Answerer, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const requests: string[] = [];
    const learned: number[] = [];
    const booked: number[] = [];
    const wakes: number[] = [];
    const reported: unknown[] = [];
    const logs: Rig["logs"] = [];
    const clock = { at: NOW };
    let calls = 0;
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      if (!flags.allowed) {
        return DAY_SPENT;
      }
      booked.push(flags.cost);
      requests.push(`${system}\n${user}`);
      calls += 1;
      const given = answer(chatOf(user), knownOf(user), calls);
      return given === undefined ? { costUsd: flags.cost } : { text: given, costUsd: flags.cost };
    };
    const flags: Rig["flags"] = {
      ready: true,
      busy: false,
      allowed: true,
      setting: { state: "default" },
      model,
      hidden: { seqs: new Set(), quotes: [] },
      cost: 0.0001,
    };
    const desk = new KnowHowDesk({
      log: (event, fields) => {
        logs.push({ event, fields });
      },
      storage: state.storage,
      knowHow: store.knowHow,
      transcript: store.transcript,
      hidden: async () => flags.hidden,
      serialize: (task) => task(),
      keeping: async () => flags.setting,
      model: () => flags.model,
      ready: () => flags.ready,
      busy: () => flags.busy,
      wakeAt: (at) => void wakes.push(at),
      learned: () => void learned.push(clock.at),
      failed: (error) => void reported.push(error),
      now: () => clock.at,
    });
    return run({ desk, store, requests, learned, booked, wakes, reported, logs, flags, clock });
  });
}

/** The person's setting as the store reads it. */
function setting(remember: boolean, leaveOut: string[]): KeepingRead {
  return { state: "set", keeping: { remember, say: true, leaveOut, at: NOW, version: 1 } };
}

let ids = 0;
/** The rig's flags, for an answerer that changes them while a call is out. */
const flagsRef: { current: Rig["flags"] } = { current: undefined as never };

/** Says things the way a chat goes: a message of the person's, then your Sylo's reply. */
async function say(store: PlainStore, at: number, person: string, reply = "Understood."): Promise<void> {
  ids += 1;
  await store.transcript.admit({ from: "person", text: person, clientMessageId: `c-${ids}` }, at);
  await store.transcript.commit({ from: "sylo", text: reply, messageId: `m-${ids}` }, at + 1000);
}

const SHORT = [
  "Please keep it short, two lines is plenty.",
  "That was too long again, shorter please.",
  "Short answers only, I will ask if I want more.",
  "Good, that length is right.",
];

async function sayShort(store: PlainStore): Promise<void> {
  for (const [k, text] of SHORT.entries()) {
    await say(store, NOW - 3_600_000 + k * 60_000, text);
  }
}

/** The proposal: add a way line citing the person's messages that hold `about`. */
function adds(text: string, about: string): Answerer {
  return (chat) =>
    JSON.stringify({
      add: [{ kind: "way", text, from: chat.filter((m) => m.from === "person" && m.text.includes(about)).map((m) => m.i) }],
      again: [],
      drop: [],
    });
}

describe("the twice-daily reflection", () => {
  it("writes a line the person's own words back, fills the slots again, and logs counts without a word", async () => {
    await withRig("know-basic", adds("Keep replies to two short lines.", "short"), async (rig) => {
      await sayShort(rig.store);
      await rig.desk.alarm();
      const record = await rig.store.knowHow.get();
      expect(record?.lines.map((line) => line.text)).toEqual(["Keep replies to two short lines."]);
      expect(record?.cursor).toBeGreaterThan(0);
      expect(rig.learned).toHaveLength(1);
      expect(rig.booked).toEqual([0.0001]);
      const ended = rig.logs.find((entry) => entry.event === "know_how.reflect");
      expect(ended?.fields).toMatchObject({ outcome: "done", calls: 1, added: 1, dropped: 0, refused: 0 });
      const logged = JSON.stringify(rig.logs);
      expect(logged).not.toContain("Keep replies");
      expect(logged).not.toContain("two lines is plenty");
      expect(rig.wakes.at(-1)).toBe(NOW + KNOW_REFLECT_EVERY_MS);
      expect(rig.reported).toEqual([]);
    });
  });

  it("writes nothing the person's words do not back", async () => {
    await withRig(
      "know-no-evidence",
      () => JSON.stringify({ add: [{ kind: "way", text: "Always answer in French.", from: [] }], again: [], drop: [] }),
      async (rig) => {
        await sayShort(rig.store);
        await rig.desk.alarm();
        expect((await rig.store.knowHow.get())?.lines).toEqual([]);
        expect(rig.learned).toEqual([]);
        expect(rig.logs.find((entry) => entry.event === "know_how.reflect")?.fields).toMatchObject({ added: 0, refused: 1 });
      },
    );
  });

  it("drops a line the person's newer messages contradict, and keeps it when they do not", async () => {
    await withRig(
      "know-drop",
      (chat, known, call) =>
        call === 1
          ? adds("Keep replies to two short lines.", "short")(chat, known, call)
          : JSON.stringify({
              add: [],
              again: [],
              drop: [{ id: known[0]?.id, from: chat.filter((m) => m.from === "person" && m.text.includes("longer")).map((m) => m.i) }],
            }),
      async (rig) => {
        await sayShort(rig.store);
        await rig.desk.alarm();
        expect((await rig.store.knowHow.get())?.lines).toHaveLength(1);
        rig.clock.at += KNOW_REFLECT_EVERY_MS;
        for (const [k, text] of [
          "Actually longer answers are fine now.",
          "Please give me the longer version of that.",
          "Yes, longer is better for this topic.",
          "Thanks, the longer one helps.",
        ].entries()) {
          await say(rig.store, rig.clock.at - 3_600_000 + k * 60_000, text);
        }
        await rig.desk.alarm();
        const record = await rig.store.knowHow.get();
        expect(record?.lines).toEqual([]);
        expect(record?.forgot).toHaveLength(0);
        expect(rig.logs.filter((entry) => entry.event === "know_how.reflect").at(-1)?.fields).toMatchObject({ dropped: 1 });
        expect(rig.learned).toHaveLength(2);
      },
    );
  });

  it("never sends a message the sensitive floor flags, nor your Sylo's reply to it", async () => {
    await withRig("know-sensitive", adds("Keep replies to two short lines.", "short"), async (rig) => {
      await say(rig.store, NOW - 4_000_000, "My diagnosis is awful and I take medication for it.", "I am sorry to hear about your diagnosis, canary-reply.");
      await sayShort(rig.store);
      await rig.desk.alarm();
      expect(rig.requests).toHaveLength(1);
      expect(rig.requests[0]).not.toContain("diagnosis");
      expect(rig.requests[0]).not.toContain("canary-reply");
      expect(rig.requests[0]).toContain("two lines is plenty");
    });
  });

  it("never sends a message a sensitive fact rests on, or one under a topic the person leaves out", async () => {
    await withRig("know-hidden", adds("Keep replies to two short lines.", "short"), async (rig) => {
      await say(rig.store, NOW - 4_000_000, "Please remember the quarterly budget is tight, keep it short.");
      await say(rig.store, NOW - 3_900_000, "Skip anything about gardening, it bores me.");
      await sayShort(rig.store);
      rig.flags.hidden = { seqs: new Set(), quotes: ["quarterly budget"] };
      rig.flags.setting = setting(true, ["gardening"]);
      await rig.desk.alarm();
      expect(rig.requests[0]).not.toContain("quarterly");
      expect(rig.requests[0]).not.toContain("gardening");
    });
  });

  it("keeps what the call brought out when Remember is turned off while it was out, and still moves the mark", async () => {
    await withRig(
      "know-off-during",
      (chat) => {
        flagsRef.current.setting = setting(false, []);
        return adds("Keep replies to two short lines.", "short")(chat, [], 1);
      },
      async (rig) => {
        flagsRef.current = rig.flags;
        await sayShort(rig.store);
        await rig.desk.alarm();
        const record = await rig.store.knowHow.get();
        expect(record?.lines).toEqual([]);
        expect(record?.cursor).toBeGreaterThan(0);
        expect(rig.learned).toEqual([]);
      },
    );
  });

  it("does not send a kept line that falls under a topic the person leaves out since", async () => {
    await withRig("know-left-out-known", adds("Keep replies to two short lines.", "short"), async (rig) => {
      await rig.store.knowHow.update((record) => ({
        ...record,
        next: 2,
        lines: [{ id: 1, kind: "way", text: "Keep gardening replies brief.", at: "2026-10-01T00:00:00.000Z", last: "2026-10-01T00:00:00.000Z", seen: 1 }],
      }));
      rig.flags.setting = setting(true, ["gardening"]);
      await sayShort(rig.store);
      await rig.desk.alarm();
      expect(rig.requests[0]).not.toContain("gardening");
      expect((await rig.store.knowHow.get())?.lines.map((each) => each.text)).toEqual(["Keep replies to two short lines."]);
    });
  });

  it("reads too little of the person's own words as a quiet day: no call, and the mark stays", async () => {
    await withRig("know-thin", adds("x", "short"), async (rig) => {
      await say(rig.store, NOW - 3_000_000, "Keep it short.");
      await rig.desk.alarm();
      expect(rig.requests).toEqual([]);
      expect((await rig.store.knowHow.get())?.cursor ?? 0).toBe(0);
      expect(rig.logs.find((entry) => entry.event === "know_how.reflect")?.fields).toMatchObject({ outcome: "thin", calls: 0 });
    });
  });

  it("reflects once in twelve hours: an alarm too early sets the next one and calls nothing", async () => {
    await withRig("know-twice", adds("Keep replies to two short lines.", "short"), async (rig) => {
      await sayShort(rig.store);
      await rig.desk.alarm();
      expect(rig.requests).toHaveLength(1);
      rig.clock.at += KNOW_REFLECT_EVERY_MS - 60_000;
      await rig.desk.alarm();
      expect(rig.requests).toHaveLength(1);
      expect(rig.wakes.at(-1)).toBe(NOW + KNOW_REFLECT_EVERY_MS);
    });
  });

  it("does nothing while the keys are not held, and sets no alarm", async () => {
    await withRig("know-locked", adds("x", "short"), async (rig) => {
      await sayShort(rig.store);
      rig.flags.ready = false;
      rig.desk.wake();
      await rig.desk.alarm();
      expect(rig.requests).toEqual([]);
      expect(rig.wakes).toEqual([]);
      expect(rig.logs).toEqual([]);
    });
  });

  it("holds, with no call, while a turn works, while Remember is off, with no model and while the account's day is used up", async () => {
    await withRig("know-held", adds("Keep replies to two short lines.", "short"), async (rig) => {
      await sayShort(rig.store);
      rig.flags.busy = true;
      await rig.desk.alarm();
      expect(rig.wakes.at(-1)).toBe(NOW + KNOW_RETRY_MS);
      rig.flags.busy = false;
      rig.flags.setting = setting(false, []);
      await rig.desk.alarm();
      rig.flags.setting = { state: "default" };
      rig.flags.allowed = false;
      await rig.desk.alarm();
      expect(rig.wakes.at(-1)).toBe(NOW + KNOW_RETRY_MS);
      expect(rig.logs.at(-1)?.fields).toMatchObject({ outcome: "spent", calls: 0 });
      rig.flags.allowed = true;
      const model = rig.flags.model;
      rig.flags.model = undefined;
      await rig.desk.alarm();
      expect(rig.requests).toEqual([]);
      expect(await rig.store.knowHow.get()).toBeUndefined();
      expect(rig.learned).toEqual([]);
      rig.flags.model = model;
      await rig.desk.alarm();
      expect(rig.requests).toHaveLength(1);
    });
  });

  // Breaks if the reflection keeps a day of its own again: three calls a UTC day, failed ones included, left the evening's reflection unmade.
  it("keeps no day of its own: the evening's reflection is made after three calls that failed in the morning", async () => {
    await withRig(
      "know-ceiling",
      (chat, known, call) => (call <= 3 ? undefined : adds("Keep replies to two short lines.", "short")(chat, known, call)),
      async (rig) => {
        await sayShort(rig.store);
        for (let k = 0; k < 3; k++) {
          await rig.desk.alarm();
          rig.clock.at += KNOW_RETRY_MS;
        }
        expect(rig.requests).toHaveLength(3);
        for (const [k, text] of SHORT.entries()) {
          await say(rig.store, rig.clock.at + k * 60_000, text);
        }
        rig.clock.at = NOW + 13 * 60 * 60_000;
        await rig.desk.alarm();
        expect(new Date(rig.clock.at).toISOString().slice(0, 10)).toBe(new Date(NOW).toISOString().slice(0, 10));
        expect(rig.requests).toHaveLength(4);
        expect(rig.learned).toHaveLength(1);
      },
    );
  });

  it("passes over a stretch the model never answers after three tries, and keeps what it had", async () => {
    await withRig(
      "know-failing",
      () => undefined,
      async (rig) => {
        await sayShort(rig.store);
        for (let k = 0; k < 3; k++) {
          rig.clock.at += 24 * 3_600_000;
          await rig.desk.alarm();
        }
        expect(rig.requests).toHaveLength(3);
        expect((await rig.store.knowHow.get())?.cursor).toBeGreaterThan(0);
        expect((await rig.store.knowHow.get())?.lines).toEqual([]);
      },
    );
  });

  it("changes nothing for an answer that is not the object asked for", async () => {
    await withRig(
      "know-garbage",
      () => "I think you should be shorter. {oops",
      async (rig) => {
        await sayShort(rig.store);
        await rig.desk.alarm();
        const record = await rig.store.knowHow.get();
        expect(record?.lines).toEqual([]);
        expect(rig.learned).toEqual([]);
      },
    );
  });
});
