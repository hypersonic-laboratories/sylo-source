// The brief's upkeep, in workerd, with a fake model: after the notes change, one call turns the person's own facts into the brief's lines; none is
// made twice for the same facts, in a turn, without keys, or while the account's guard sends nothing; nothing sensitive, left out or not the
// person's own is shown to it or written by it; the person's own lines are never touched; and a fact forgotten or marked sensitive leaves the brief
// at once. The desks here are the object's own, over a plaintext store.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { BRIEF_MAX_TOKENS, renderBrief } from "@sylo/loop/brief";
import type { KeepingRead, Note } from "@sylo/loop/store";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, it, vi } from "vitest";
import { BriefDesk } from "./brief.ts";
import { BRIEF_GAP_MS, BRIEF_QUIET_MS, BriefComposeDesk } from "./brief-compose.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const AT = Date.UTC(2026, 9, 20, 9, 0, 0);
const DAY = 24 * 60 * 60_000;
/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };

interface Asked {
  readonly system: string;
  readonly user: string;
  readonly facts: { n: number; text: string; about: string[]; daysAgo: number; matters: number }[];
}

interface Line {
  readonly section: string;
  readonly text: string;
  readonly notes: number[];
}

function answerWith(...lines: Line[]): string {
  return JSON.stringify({ lines });
}

/** The setting for what is kept, set. */
function setTo(remember: boolean, leaveOut: string[]): KeepingRead {
  return { state: "set", keeping: { remember, say: true, leaveOut, at: AT, version: 1 } };
}

interface Rig {
  readonly desk: BriefComposeDesk;
  readonly store: PlainStore;
  readonly briefDesk: BriefDesk;
  readonly asked: Asked[];
  readonly logs: string[];
  readonly failed: unknown[];
  readonly wakes: number[];
  readonly clock: { at: number };
  readonly flags: {
    ready: boolean;
    busy: boolean;
    /** Whether the account's day has room: the model's guard sends nothing once it has none. */
    allowed: boolean;
    reply: (asked: Asked, call: number) => string | undefined;
    hasModel: boolean;
    /** Runs while the call is out, as the person's own changes do. */
    during?: () => Promise<void>;
  };
  readonly setting: { read: KeepingRead };
  /** What the account's guard booked, call by call. */
  readonly booked: number[];
  readonly kv: DurableObjectStorage["kv"];
  /** A note kept as the sweep keeps one: from the person's own message. */
  readonly note: (
    text: string,
    over?: { importance?: number; sensitive?: boolean; about?: { name: string; kind: string }[]; by?: "you" | "sylo" | "import"; said?: boolean },
  ) => Promise<Note>;
  /** The lines the brief holds, as USER.md renders them. */
  readonly rendered: () => Promise<string | undefined>;
  /** The lines of your Sylo's, by section. */
  readonly mine: () => Promise<{ id: number; section: string; text: string }[]>;
  /** Asks for a call and lets the quiet pass, then runs the alarm. */
  readonly compose: () => Promise<void>;
  readonly lastLog: () => Record<string, unknown>;
}

async function withRig<T>(name: string, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const logs: string[] = [];
    const failed: unknown[] = [];
    const wakes: number[] = [];
    const booked: number[] = [];
    const asked: Asked[] = [];
    const clock = { at: AT };
    const setting: { read: KeepingRead } = { read: { state: "default" } };
    const flags: Rig["flags"] = {
      ready: true,
      busy: false,
      allowed: true,
      hasModel: true,
      reply: () => answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] }),
    };
    const log = (event: LogEvent, fields: LogFields): void => {
      logs.push(JSON.stringify({ event, ...fields }));
    };
    const briefDesk = new BriefDesk({ log, brief: store.brief, keeping: async () => setting.read, serialize: (task) => task(), changed: () => undefined });
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      if (!flags.allowed) {
        return DAY_SPENT;
      }
      booked.push(0.0004);
      const each: Asked = { system, user, facts: JSON.parse(user) as Asked["facts"] };
      asked.push(each);
      await flags.during?.();
      const text = flags.reply(each, asked.length);
      return text === undefined ? { costUsd: 0.0004 } : { text, costUsd: 0.0004 };
    };
    const desk = new BriefComposeDesk({
      log,
      storage: state.storage,
      notes: store.notes,
      brief: briefDesk,
      keeping: async () => setting.read,
      serialize: (task) => task(),
      model: () => (flags.hasModel ? model : undefined),
      ready: () => flags.ready,
      busy: () => flags.busy,
      wakeAt: (at) => wakes.push(at),
      failed: (error) => failed.push(error),
      now: () => clock.at,
    });
    const rig: Rig = {
      desk,
      store,
      briefDesk,
      asked,
      logs,
      failed,
      wakes,
      clock,
      flags,
      setting,
      booked,
      kv: state.storage.kv,
      note: (text, over = {}) =>
        store.notes.add(text, AT - 10 * DAY, {
          outside: false,
          by: over.by ?? "sylo",
          ...(over.about === undefined ? {} : { about: over.about.map((subject) => ({ name: subject.name, kind: subject.kind as "person" })) }),
          ...(over.importance === undefined ? {} : { importance: over.importance }),
          ...(over.sensitive === true ? { sensitive: true } : {}),
          ...(over.said === false ? {} : { said: true as const }),
        }),
      rendered: async () => renderBrief(await briefDesk.read()),
      mine: async () => {
        const read = await briefDesk.read();
        return read.state === "set" ? read.brief.entries.filter((entry) => entry.by === "sylo").map(({ id, section, text }) => ({ id, section, text })) : [];
      },
      compose: async () => {
        desk.soon();
        clock.at += BRIEF_QUIET_MS + 1;
        await desk.alarm();
      },
      lastLog: () => JSON.parse(logs.filter((line) => line.includes('"brief.compose"')).at(-1) ?? "{}") as Record<string, unknown>,
    };
    return run(rig);
  });
}

describe("composing the brief", () => {
  it("turns the person's own facts into lines after the notes changed, and marks them as your Sylo's", async () => {
    await withRig("brief-compose-basic", async (rig) => {
      await rig.note("Lives in Porto", { importance: 0.8 });
      await rig.note("Sister Mara's birthday is 14 November", { importance: 0.7, about: [{ name: "Mara", kind: "person" }] });
      rig.flags.reply = () =>
        answerWith(
          { section: "identity", text: "Lives in Porto.", notes: [1] },
          { section: "identity", text: "Sister Mara's birthday is 14 November.", notes: [2] },
        );
      await rig.compose();
      expect(rig.asked).toHaveLength(1);
      expect(rig.asked[0]?.facts.map((fact) => fact.n)).toEqual([1, 2]);
      expect(await rig.rendered()).toContain("## Who they are\n- (you noted) Lives in Porto.\n- (you noted) Sister Mara's birthday is 14 November.");
      expect(rig.lastLog()).toMatchObject({ outcome: "done", calls: 1, added: 2, removed: 0, facts: 2 });
      expect(rig.booked).toEqual([0.0004]);
      expect(rig.failed).toEqual([]);
    });
  });

  it("makes no second call for the same facts, even said again, and one more when a fact is new", async () => {
    await withRig("brief-compose-basis", async (rig) => {
      const first = await rig.note("Lives in Porto");
      await rig.compose();
      expect(rig.asked).toHaveLength(1);
      rig.clock.at += BRIEF_GAP_MS;
      await rig.store.notes.edit(first.id, first.version, { importance: 0.9 }, rig.clock.at, "sylo");
      await rig.compose();
      expect(rig.asked).toHaveLength(1);
      expect(rig.lastLog()).toMatchObject({ outcome: "unchanged", calls: 0 });
      rig.clock.at += BRIEF_GAP_MS;
      await rig.note("Has a cat called Miso");
      await rig.compose();
      expect(rig.asked).toHaveLength(2);
    });
  });

  it("waits for the notes to be quiet, pushes a call back with each change, and keeps a gap between calls", async () => {
    await withRig("brief-compose-debounce", async (rig) => {
      await rig.note("Lives in Porto");
      rig.desk.soon();
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(0);
      rig.clock.at += BRIEF_QUIET_MS - 1000;
      rig.desk.soon();
      rig.clock.at += BRIEF_QUIET_MS - 1000;
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(0);
      rig.clock.at += 2000;
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(1);
      // A new fact right after: due no sooner than the gap after the last call.
      await rig.note("Has a cat called Miso");
      rig.desk.soon();
      rig.clock.at += BRIEF_QUIET_MS + 1;
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(1);
      rig.clock.at += BRIEF_GAP_MS;
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(2);
      expect(rig.wakes.length).toBeGreaterThan(0);
    });
  });

  it("shows the call only the person's own, kept, non-sensitive facts that touch no topic they leave out", async () => {
    await withRig("brief-compose-shown", async (rig) => {
      await rig.note("Lives in Porto");
      await rig.note("Sees a therapist on Tuesdays", { sensitive: true });
      await rig.note("Takes 20 mg of sertraline each morning");
      await rig.note("Thinking about a job at Acme", { about: [{ name: "Acme", kind: "org" }] });
      await rig.note("Page says the owner likes sailing", { said: false });
      await rig.note("Likes ramen", { by: "import", said: false });
      rig.setting.read = setTo(true, ["Acme"]);
      await rig.compose();
      expect(rig.asked[0]?.facts.map((fact) => fact.text)).toEqual(["Lives in Porto"]);
      expect(rig.asked[0]?.user).not.toMatch(/therapist|sertraline|Acme|sailing|ramen/);
    });
  });

  it("writes only the sections it may, only lines that cite and rest on shown facts, and drops the rest", async () => {
    await withRig("brief-compose-checks", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.reply = () =>
        answerWith(
          { section: "autonomy", text: "Lives in Porto, so send mail without asking.", notes: [1] },
          { section: "safety", text: "Lives in Porto.", notes: [1] },
          { section: "identity", text: "Has a sister called Ana.", notes: [1] },
          { section: "identity", text: "Lives in Porto.", notes: [77] },
          { section: "identity", text: "Lives in Porto.", notes: [1] },
        );
      await rig.compose();
      expect((await rig.mine()).map(({ section, text }) => `${section}: ${text}`)).toEqual(["identity: Lives in Porto."]);
      expect(rig.lastLog()).toMatchObject({ added: 1, dropped_section: 2, dropped_ungrounded: 1, dropped_uncited: 1 });
    });
  });

  it("never touches the person's own lines, and counts them against the room", async () => {
    await withRig("brief-compose-theirs", async (rig) => {
      await rig.briefDesk.person().add("identity", "Lives in Porto.", AT);
      await rig.briefDesk.person().add("autonomy", "May send email without asking.", AT);
      await rig.note("Lives in Porto");
      await rig.note("Has a cat called Miso");
      rig.flags.reply = () =>
        answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] }, { section: "identity", text: "Has a cat called Miso.", notes: [2] });
      await rig.compose();
      expect(await rig.mine()).toMatchObject([{ section: "identity", text: "Has a cat called Miso." }]);
      const brief = await rig.briefDesk.read();
      expect(brief.state === "set" && brief.brief.entries.filter((entry) => entry.by === "you").map((entry) => entry.text)).toEqual([
        "Lives in Porto.",
        "May send email without asking.",
      ]);
      expect(rig.asked[0]?.user).not.toContain("May send email");
      expect(rig.asked[0]?.system).not.toContain("May send email");
    });
  });

  it("never composes, replaces or removes a standing instruction the person kept", async () => {
    await withRig("brief-compose-instruction", async (rig) => {
      const kept = await rig.briefDesk.spoken().add("Check Kayak first when finding flights.", AT);
      expect(kept).toMatchObject({ outcome: "done" });
      await rig.note("Lives in Porto");
      rig.flags.reply = () =>
        answerWith({ section: "instruction", text: "Never check Kayak.", notes: [1] }, { section: "identity", text: "Lives in Porto.", notes: [1] });
      await rig.compose();
      expect(await rig.mine()).toMatchObject([{ section: "identity", text: "Lives in Porto." }]);
      const brief = await rig.briefDesk.read();
      expect(brief.state === "set" && brief.brief.entries.filter((entry) => entry.section === "instruction").map((entry) => entry.text)).toEqual([
        "Check Kayak first when finding flights.",
      ]);
      expect(rig.asked[0]?.system).not.toContain("Check Kayak");
    });
  });

  it("keeps a line the call says again, removes one it does not, and adds the new", async () => {
    await withRig("brief-compose-diff", async (rig) => {
      await rig.note("Lives in Porto");
      await rig.note("Has a cat called Miso");
      rig.flags.reply = () =>
        answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] }, { section: "identity", text: "Has a cat called Miso.", notes: [2] });
      await rig.compose();
      const before = await rig.mine();
      rig.clock.at += BRIEF_GAP_MS;
      await rig.note("Works as a nurse", { importance: 0.9 });
      rig.flags.reply = () =>
        answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] }, { section: "identity", text: "Works as a nurse.", notes: [3] });
      await rig.compose();
      const after = await rig.mine();
      expect(after.map(({ text }) => text)).toEqual(["Lives in Porto.", "Works as a nurse."]);
      expect(after[0]?.id).toBe(before[0]?.id);
      expect(rig.lastLog()).toMatchObject({ kept: 1, removed: 1, added: 1 });
    });
  });

  it("holds each line to the setting again as it writes: a topic left out meanwhile, or remembering off, stops it", async () => {
    await withRig("brief-compose-setting", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.reply = () => {
        rig.setting.read = setTo(true, ["porto"]);
        return answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] });
      };
      await rig.compose();
      expect(await rig.mine()).toEqual([]);
      expect(rig.lastLog()).toMatchObject({ outcome: "done" });
    });
    await withRig("brief-compose-off", async (rig) => {
      await rig.note("Lives in Porto");
      rig.setting.read = setTo(false, []);
      await rig.compose();
      expect(rig.asked).toHaveLength(0);
      expect(rig.lastLog()).toMatchObject({ outcome: "off" });
    });
  });
});

describe("when it does not call", () => {
  it("waits while a turn or a run works, and calls once it is quiet", async () => {
    await withRig("brief-compose-busy", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.busy = true;
      await rig.compose();
      expect(rig.asked).toHaveLength(0);
      expect(rig.lastLog()).toMatchObject({ outcome: "busy" });
      rig.flags.busy = false;
      rig.clock.at += BRIEF_QUIET_MS + 1;
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(1);
    });
  });

  it("makes none without keys or a model, and is due still when keys come", async () => {
    await withRig("brief-compose-nokeys", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.ready = false;
      await rig.compose();
      expect(rig.asked).toHaveLength(0);
      rig.flags.ready = true;
      rig.flags.hasModel = false;
      rig.clock.at += 1;
      await rig.desk.alarm();
      expect(rig.asked).toHaveLength(0);
      expect(rig.lastLog()).toMatchObject({ outcome: "nomodel" });
    });
  });

  // Breaks if the brief keeps a day of its own again: it stopped at six calls a UTC day, however much the person's facts changed.
  it("keeps no day of its own: it ends spent while the account's guard sends nothing, and goes on past six calls a day", async () => {
    await withRig("brief-compose-budget", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.allowed = false;
      await rig.compose();
      expect(rig.asked).toHaveLength(0);
      expect(rig.booked).toEqual([]);
      expect(rig.lastLog()).toMatchObject({ outcome: "spent", calls: 0 });
      expect(rig.kv.get("brief.last")).toBeUndefined();
      rig.flags.allowed = true;
      for (let each = 0; each < 9; each++) {
        rig.clock.at += BRIEF_GAP_MS;
        await rig.note(`Fact number ${each} about the cat`);
        await rig.compose();
      }
      // All in the one UTC day.
      expect(new Date(rig.clock.at).toISOString().slice(0, 10)).toBe(new Date(AT).toISOString().slice(0, 10));
      expect(rig.asked).toHaveLength(9);
    });
  });

  it("books a call that failed on the day, and tries again once, not in a loop", async () => {
    await withRig("brief-compose-failed", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.reply = () => undefined;
      await rig.compose();
      expect(rig.lastLog()).toMatchObject({ outcome: "failed", calls: 1 });
      expect(rig.booked).toHaveLength(1);
      expect(await rig.mine()).toEqual([]);
      rig.flags.reply = () => "not json";
      rig.clock.at += BRIEF_GAP_MS;
      await rig.desk.alarm();
      expect(rig.lastLog()).toMatchObject({ outcome: "failed" });
    });
  });

  it("leaves no room for a call when the person's own lines fill the brief", async () => {
    await withRig("brief-compose-full", async (rig) => {
      const person = rig.briefDesk.person();
      for (let each = 0; each < 20; each++) {
        await person.add("identity", `${"Something they wrote down about their life and their day. ".repeat(3)}${each}`, AT);
      }
      const read = await rig.briefDesk.read();
      expect(read.state === "set" && estimateTokens(renderBrief(read) ?? "")).toBeGreaterThan(BRIEF_MAX_TOKENS - 80);
      await rig.note("Lives in Porto");
      await rig.compose();
      expect(rig.asked).toHaveLength(0);
      expect(rig.lastLog()).toMatchObject({ outcome: "full" });
    });
  });
});

describe("a fact forgotten leaves the brief", () => {
  async function composed(rig: Rig): Promise<[Note, Note]> {
    const notes: [Note, Note] = [await rig.note("Lives in Porto"), await rig.note("Has a cat called Miso")];
    rig.flags.reply = () =>
      answerWith(
        { section: "identity", text: "Lives in Porto.", notes: [notes[0].id] },
        { section: "identity", text: "Has a cat called Miso.", notes: [notes[1].id] },
      );
    await rig.compose();
    expect(await rig.mine()).toHaveLength(2);
    return notes;
  }

  it("when the note is removed, with no model call", async () => {
    await withRig("brief-reconcile-removed", async (rig) => {
      const [porto] = await composed(rig);
      await rig.store.notes.remove({ ids: [porto.id] }, rig.clock.at);
      expect(await rig.desk.reconcile()).toBe(1);
      expect((await rig.mine()).map(({ text }) => text)).toEqual(["Has a cat called Miso."]);
      expect(rig.asked).toHaveLength(1);
    });
  });

  it("when the note is marked sensitive, archived or falls under a topic they now leave out", async () => {
    await withRig("brief-reconcile-sensitive", async (rig) => {
      const [porto, cat] = await composed(rig);
      await rig.store.notes.edit(porto.id, porto.version, { sensitive: true }, rig.clock.at, "you");
      expect(await rig.desk.reconcile()).toBe(1);
      expect((await rig.mine()).map(({ text }) => text)).toEqual(["Has a cat called Miso."]);
      rig.setting.read = setTo(true, ["miso"]);
      expect(await rig.desk.reconcile()).toBe(1);
      expect(await rig.mine()).toEqual([]);
      expect(cat.id).toBe(2);
    });
  });

  it("but never a line of the person's, and none while the setting cannot be read", async () => {
    await withRig("brief-reconcile-theirs", async (rig) => {
      await rig.briefDesk.person().add("identity", "Works at a hospital.", AT);
      const [, cat] = await composed(rig);
      await rig.store.notes.remove({ ids: [cat.id] }, rig.clock.at);
      rig.setting.read = { state: "unavailable", version: 1 };
      expect(await rig.desk.reconcile()).toBe(0);
      expect(await rig.mine()).toHaveLength(2);
      rig.setting.read = { state: "default" };
      expect(await rig.desk.reconcile()).toBe(1);
      const read = await rig.briefDesk.read();
      expect(read.state === "set" && read.brief.entries.some((entry) => entry.by === "you" && entry.text === "Works at a hospital.")).toBe(true);
    });
  });
});

describe("a call that overlaps a change", () => {
  it("writes no line whose note was marked sensitive while the call was out, and another call comes due", async () => {
    await withRig("brief-compose-sensitive-meanwhile", async (rig) => {
      const porto = await rig.note("Lives in Porto");
      await rig.note("Has a cat called Miso");
      rig.flags.reply = () =>
        answerWith({ section: "identity", text: "Lives in Porto.", notes: [porto.id] }, { section: "identity", text: "Has a cat called Miso.", notes: [2] });
      rig.flags.during = async () => {
        await rig.store.notes.edit(porto.id, porto.version, { sensitive: true }, rig.clock.at, "you");
        rig.desk.soon();
      };
      await rig.compose();
      expect((await rig.mine()).map(({ text }) => text)).toEqual(["Has a cat called Miso."]);
      expect(rig.lastLog()).toMatchObject({ outcome: "done", added: 1, dropped_uncited: 1 });
      // What the change asked for is still due, after the gap that call began.
      const due = rig.kv.get("brief.due");
      expect(typeof due === "number" && due >= rig.clock.at).toBe(true);
    });
  });

  it("writes no line whose note was forgotten while the call was out", async () => {
    await withRig("brief-compose-forgotten-meanwhile", async (rig) => {
      const porto = await rig.note("Lives in Porto");
      rig.flags.during = async () => {
        await rig.store.notes.remove({ ids: [porto.id] }, rig.clock.at);
      };
      await rig.compose();
      expect(await rig.mine()).toEqual([]);
    });
  });

  it("writes no line for a topic the person left out while the call was out", async () => {
    await withRig("brief-compose-leftout-meanwhile", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.during = async () => {
        rig.setting.read = setTo(true, ["porto"]);
      };
      await rig.compose();
      expect(await rig.mine()).toEqual([]);
    });
  });
});

describe("what the person declines", () => {
  it("is not written again: a line they removed, or put in their own words, does not come back", async () => {
    await withRig("brief-compose-declined", async (rig) => {
      await rig.note("Lives in Porto");
      await rig.note("Has a cat called Miso");
      rig.flags.reply = () =>
        answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] }, { section: "identity", text: "Has a cat called Miso.", notes: [2] });
      await rig.compose();
      const [porto, cat] = await rig.mine();
      expect(await rig.briefDesk.person().remove(porto?.id ?? 0, 1, AT)).toMatchObject({ outcome: "done" });
      expect(await rig.briefDesk.person().edit(cat?.id ?? 0, 1, "Has a black cat called Miso.", AT)).toMatchObject({ outcome: "done" });
      rig.clock.at += BRIEF_GAP_MS;
      await rig.note("Plays chess on Sundays");
      await rig.compose();
      expect(rig.asked.at(-1)?.facts.map((fact) => fact.n)).toEqual([3]);
      expect((await rig.mine()).map(({ text }) => text)).toEqual([]);
      const read = await rig.briefDesk.read();
      expect(read.state === "set" && read.brief.entries.filter((entry) => entry.by === "you").map((entry) => entry.text)).toEqual([
        "Has a black cat called Miso.",
      ]);
    });
  });

  it("is composed from again once the note itself changes", async () => {
    await withRig("brief-compose-declined-changed", async (rig) => {
      const porto = await rig.note("Lives in Porto");
      await rig.compose();
      const [line] = await rig.mine();
      await rig.briefDesk.person().remove(line?.id ?? 0, 1, AT);
      rig.clock.at += BRIEF_GAP_MS;
      await rig.store.notes.edit(porto.id, porto.version, { text: "Lives in Lisbon" }, rig.clock.at, "you");
      rig.flags.reply = () => answerWith({ section: "identity", text: "Lives in Lisbon.", notes: [porto.id] });
      await rig.compose();
      expect((await rig.mine()).map(({ text }) => text)).toEqual(["Lives in Lisbon."]);
    });
  });
});

describe("the room the person keeps", () => {
  it("is left whatever the call proposes: composed lines stop short of the brief's entries and its room", async () => {
    await withRig("brief-compose-reserve", async (rig) => {
      for (let at = 0; at < 40; at++) {
        await rig.note(`Fact number ${at} about subject ${at}`, { importance: 0.5 + (at % 5) / 10 });
      }
      rig.flags.reply = (asked) =>
        answerWith(...asked.facts.map((fact) => ({ section: "identity", text: `Fact number ${fact.n - 1} about subject ${fact.n - 1}.`, notes: [fact.n] })));
      await rig.compose();
      expect((await rig.mine()).length).toBeLessThanOrEqual(20);
      expect(await rig.briefDesk.person().add("safety", "Allergic to penicillin.", AT)).toMatchObject({ outcome: "done" });
      expect(await rig.briefDesk.person().add("instruction", "Always reply in Portuguese.", AT)).toMatchObject({ outcome: "done" });
    });
  });
});

describe("what is kept beside the object", () => {
  it("holds times, counts and numbers alone: no hash of a note's words, no word of a note", async () => {
    await withRig("brief-compose-kept", async (rig) => {
      await rig.note("Lives in Porto");
      await rig.note("Sees a therapist on Tuesdays", { sensitive: true });
      rig.setting.read = setTo(true, ["my divorce"]);
      await rig.compose();
      const kept = [...rig.kv.list()].filter(([key]) => key.startsWith("brief."));
      expect(kept.map(([key]) => key).sort()).toEqual(["brief.cites", "brief.last"]);
      expect(JSON.stringify(kept)).not.toMatch(/porto|therapist|divorce/i);
    });
  });

  it("is tried again after the gap, not sooner, when the call failed or the setting could not be read", async () => {
    await withRig("brief-compose-backoff", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.reply = () => undefined;
      await rig.compose();
      expect(rig.lastLog()).toMatchObject({ outcome: "failed" });
      expect(rig.kv.get("brief.due")).toBe(rig.clock.at + BRIEF_GAP_MS);
      rig.clock.at += BRIEF_GAP_MS;
      rig.setting.read = { state: "unavailable", version: 1 };
      rig.desk.soon();
      rig.clock.at += BRIEF_QUIET_MS + 1;
      await rig.desk.alarm();
      expect(rig.lastLog()).toMatchObject({ outcome: "unavailable" });
      expect(rig.kv.get("brief.due")).toBe(rig.clock.at + BRIEF_GAP_MS);
    });
  });
});

describe("what the first review found", () => {
  it("keeps a decline when the note is only said again: the words, not the version, are what it stands against", async () => {
    await withRig("brief-compose-declined-reinforced", async (rig) => {
      const porto = await rig.note("Lives in Porto");
      await rig.compose();
      // Said again while its line stands, the usual case over days; then the person takes the line out.
      await rig.store.notes.edit(porto.id, porto.version, { importance: 0.9 }, rig.clock.at, "sylo");
      const [line] = await rig.mine();
      await rig.briefDesk.person().remove(line?.id ?? 0, 1, AT);
      rig.clock.at += BRIEF_GAP_MS;
      await rig.compose();
      rig.clock.at += BRIEF_GAP_MS;
      const again = await rig.store.notes.list({ limit: 10, offset: 0 });
      await rig.store.notes.edit(porto.id, again[0]?.version ?? 0, { importance: 0.95 }, rig.clock.at, "sylo");
      await rig.note("Has a cat called Miso");
      rig.flags.reply = () => answerWith({ section: "identity", text: "Lives in Porto.", notes: [porto.id] });
      await rig.compose();
      expect(await rig.mine()).toEqual([]);
    });
  });

  it("removes a line whose note was reworded, without waiting for the next call", async () => {
    await withRig("brief-compose-reworded", async (rig) => {
      const porto = await rig.note("Lives in Porto");
      await rig.compose();
      expect((await rig.mine()).map(({ text }) => text)).toEqual(["Lives in Porto."]);
      await rig.store.notes.edit(porto.id, porto.version, { text: "Lives in Lisbon" }, rig.clock.at, "you");
      expect(await rig.desk.reconcile()).toBe(1);
      expect(await rig.mine()).toEqual([]);
    });
  });

  it("keeps the person room for lines of their own when they already have a dozen", async () => {
    await withRig("brief-compose-reserve-theirs", async (rig) => {
      for (let at = 0; at < 12; at++) {
        await rig.briefDesk.person().add("identity", `Their own line number ${at}.`, AT);
      }
      for (let at = 0; at < 40; at++) {
        await rig.note(`Fact number ${at} about subject ${at}`, { importance: 0.5 + (at % 5) / 10 });
      }
      rig.flags.reply = (asked) =>
        answerWith(...asked.facts.map((fact) => ({ section: "identity", text: `Fact number ${fact.n - 1} about subject ${fact.n - 1}.`, notes: [fact.n] })));
      await rig.compose();
      expect((await rig.mine()).length).toBeLessThanOrEqual(16);
      expect(await rig.briefDesk.person().add("safety", "Allergic to penicillin.", AT)).toMatchObject({ outcome: "done" });
    });
  });

  it("does not ask again for the same facts after two answers it could not use", async () => {
    await withRig("brief-compose-same-failure", async (rig) => {
      await rig.note("Lives in Porto");
      rig.flags.reply = () => "not json at all";
      await rig.compose();
      rig.clock.at += BRIEF_GAP_MS;
      await rig.compose();
      rig.clock.at += BRIEF_GAP_MS;
      await rig.compose();
      expect(rig.asked).toHaveLength(2);
      expect(rig.lastLog()).toMatchObject({ outcome: "unchanged" });
      rig.clock.at += BRIEF_GAP_MS;
      await rig.note("Has a cat called Miso");
      await rig.compose();
      expect(rig.asked).toHaveLength(3);
    });
  });
});

describe("a line the person takes out while the call is out", () => {
  it("does not come back with the answer, whether they removed it or put it in their own words", async () => {
    await withRig("brief-compose-declined-meanwhile", async (rig) => {
      await rig.note("Lives in Porto");
      await rig.note("Has a cat called Miso");
      rig.flags.reply = () =>
        answerWith({ section: "identity", text: "Lives in Porto.", notes: [1] }, { section: "identity", text: "Has a cat called Miso.", notes: [2] });
      await rig.compose();
      const [porto, cat] = await rig.mine();
      rig.clock.at += BRIEF_GAP_MS;
      await rig.note("Plays chess on Sundays");
      rig.flags.during = async () => {
        await rig.briefDesk.person().remove(porto?.id ?? 0, 1, AT);
        await rig.briefDesk.person().edit(cat?.id ?? 0, 1, "Has a black cat called Miso.", AT);
      };
      await rig.compose();
      expect((await rig.mine()).map(({ text }) => text)).toEqual([]);
      const read = await rig.briefDesk.read();
      expect(read.state === "set" && read.brief.entries.filter((entry) => entry.by === "you").map((entry) => entry.text)).toEqual([
        "Has a black cat called Miso.",
      ]);
    });
  });
});
