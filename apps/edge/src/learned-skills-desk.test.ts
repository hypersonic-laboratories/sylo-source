// biome-ignore-all lint/security/noSecrets: sample sentences and command names, not secrets.
// Learned skills in workerd, over a plaintext store with a scripted model and the bundle's own check: the review comes due after ten commands of the
// person's work, writes a skill that passes the check, rewrites only one the work read, holds to its day, the keys, a busy object and Remember; the record
// counts reads and work that ended done; and the upkeep marks a skill of the review's stale, archives it whole and puts it back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { checkBundle } from "@sylo/bundle/check";
import { SKILL_ARCHIVE_DAYS, SKILL_REVIEW_EVERY_COMMANDS, SKILL_STALE_DAYS, SKILL_UPKEEP_EVERY_MS } from "@sylo/loop/learned-skills";
import type { KeepingRead } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import {
  type DefinedFlag,
  givenFlags,
  LEARNED_SKILLS_KEY,
  LearnedSkillsDesk,
  learnedGate,
  SKILL_RETRY_MS,
  SKILL_REVIEW_QUIET_MS,
} from "./learned-skills-desk.ts";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import type { LearnedSkillFiles, MadeSkill } from "./pod-bundles/desk.ts";
import { PodRefusal } from "./pod-bundles/registry.ts";
import { syloStub } from "./sylo.ts";

const NOW = Date.UTC(2026, 10, 20, 9, 0, 0);
/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };
const DAY = 86_400_000;

interface Shown {
  i: number;
  text: string;
}
interface Work {
  w: number;
  commands: string[];
  read: string[];
}
interface Known {
  id: string;
  body?: string;
  theirs?: true;
}
const block = <T>(user: string, tag: string): T => JSON.parse(user.match(new RegExp(`<${tag}>\\n(.*?)\\n</${tag}>`, "su"))?.[1] ?? "[]") as T;

/** A registry of made skills in memory, held to the bundle's own check as the real one is. */
function registry(): LearnedSkillFiles & {
  readonly held: Map<string, { files: Record<string, string>; version: number }>;
  readonly others: Set<string>;
  /** The made skills that hold words from outside. */
  readonly outside: Set<string>;
  /** Set to make an install refuse as the real registry does: at a limit, or while it can't be opened. */
  readonly refuses: { on: boolean; code?: "rate_limited" | "locked" | "unreadable" };
} {
  const held = new Map<string, { files: Record<string, string>; version: number }>();
  const others = new Set<string>();
  const outside = new Set<string>();
  const refuses: { on: boolean; code?: "rate_limited" | "locked" | "unreadable" } = { on: false };
  return {
    held,
    others,
    outside,
    refuses,
    made: (): MadeSkill[] =>
      [...held].map(([id, each]) => {
        const manifest = JSON.parse(each.files["sylo.json"] ?? "{}") as { title: string; subtitle: string; skill?: { uses?: string[] } };
        const uses = manifest.skill?.uses;
        return {
          id,
          title: manifest.title,
          subtitle: manifest.subtitle,
          version: each.version,
          outside: outside.has(id),
          ...(uses === undefined ? {} : { uses }),
        };
      }),
    installed: () => new Set([...held.keys(), ...others]),
    files: (id) => held.get(id)?.files,
    install: async (files, replace, marked = false) => {
      if (refuses.on) {
        throw new PodRefusal(refuses.code ?? "rate_limited");
      }
      const checked = await checkBundle(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, new TextEncoder().encode(text)])));
      if (!checked.ok) {
        return { ok: false, problems: checked.problems.length };
      }
      if (held.has(checked.manifest.id) && !replace) {
        return { ok: false, problems: 1 };
      }
      held.set(checked.manifest.id, { files: { ...files }, version: checked.manifest.version });
      // As the registry does: what is installed is marked by this install alone, whatever stood there before.
      if (marked) {
        outside.add(checked.manifest.id);
      } else {
        outside.delete(checked.manifest.id);
      }
      return { ok: true };
    },
    remove: async (id) => {
      held.delete(id);
    },
  };
}

interface Rig {
  readonly desk: LearnedSkillsDesk;
  readonly store: PlainStore;
  readonly skills: ReturnType<typeof registry>;
  readonly requests: string[];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly reported: unknown[];
  readonly wakes: number[];
  readonly flags: { ready: boolean; on: boolean; busy: boolean; allowed: boolean; setting: KeepingRead; offered: boolean };
  readonly clock: { at: number };
  /** How many steps have taken a turn in the order frames are handled. */
  readonly serialized: number;
}

type Answerer = (chat: Shown[], work: Work[], known: Known[], call: number) => string | undefined;

async function withRig<T>(name: string, answer: Answerer, run: (rig: Rig) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const skills = registry();
    const requests: string[] = [];
    const logs: Rig["logs"] = [];
    const reported: unknown[] = [];
    const wakes: number[] = [];
    const clock = { at: NOW };
    const flags: Rig["flags"] = { ready: true, on: true, busy: false, allowed: true, setting: { state: "default" }, offered: true };
    let calls = 0;
    let turns = 0;
    let chain: Promise<unknown> = Promise.resolve();
    const model: LabelModel = async ({ system, user }): Promise<LabelAnswer> => {
      // The account's guard sends nothing once the account's day is used up.
      if (!flags.allowed) {
        return DAY_SPENT;
      }
      requests.push(`${system}\n${user}`);
      calls += 1;
      const given = answer(block<Shown[]>(user, "chat"), block<Work[]>(user, "work"), block<Known[]>(user, "skills"), calls);
      return given === undefined ? { costUsd: 0.0004 } : { text: given, costUsd: 0.0004 };
    };
    const desk = new LearnedSkillsDesk({
      log: (event, fields) => {
        logs.push({ event, fields });
      },
      storage: state.storage,
      checkpoints: store.checkpoints,
      transcript: store.transcript,
      skills: () => (flags.offered ? skills : undefined),
      actions: () => new Set(["todo list", "journal list", "calendar list", "doc write", "web search", "web read"]),
      // One at a time, as the object's own order of frames runs them.
      serialize: <R>(step: () => Promise<R>): Promise<R> => {
        turns += 1;
        const next = chain.then(step, step);
        chain = next.catch(() => undefined);
        return next;
      },
      keeping: async () => flags.setting,
      model: () => model,
      ready: () => flags.ready,
      on: () => flags.on,
      busy: () => flags.busy,
      wakeAt: (at) => void wakes.push(at),
      failed: (error) => void reported.push(error),
      now: () => clock.at,
    });
    return run({
      desk,
      store,
      skills,
      requests,
      logs,
      reported,
      wakes,
      flags,
      clock,
      get serialized() {
        return turns;
      },
    });
  });
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

let ids = 0;
/** The person writes; their Sylo's reply comes with the work, as it does in a turn. */
async function say(store: PlainStore, at: number, person: string): Promise<void> {
  ids += 1;
  await store.transcript.admit({ from: "person", text: person, clientMessageId: `ls-${ids}` }, at);
}

/** A piece of the person's work that ran these commands, replied and ended. */
async function work(rig: Rig, id: string, commands: readonly string[], read: readonly string[] = [], done = true, theirs = true): Promise<void> {
  for (const command of commands) {
    // As a command that ran tells it: what it was given, then that it ended.
    rig.desk.commandCalled(id, command, {});
    rig.desk.commandRan(id, command);
  }
  for (const skill of read) {
    rig.desk.skillRead(id, skill);
  }
  await tick();
  ids += 1;
  await rig.store.transcript.commit({ from: "sylo", text: "Done.", messageId: `lm-${ids}` }, rig.clock.at);
  rig.desk.workEnded(id, "turn", done, theirs);
  await tick();
}

const REVIEW = ["todo list", "journal list", "calendar list", "doc write", "todo list", "journal list", "calendar list", "doc write", "doc write", "doc write"];

function weekly(chat: Shown[], works: Work[], more: Record<string, unknown> = {}): string {
  return JSON.stringify({
    skills: [
      {
        action: "create",
        id: "weekly-review",
        title: "Weekly review",
        subtitle: "Sunday wrap-up of the week",
        purpose: "Looks back over the week and sets next week's three priorities.",
        asks: ["Do my weekly review"],
        words: ["weekly review"],
        uses: ["todo list", "journal list", "calendar list"],
        before: "Use this when they ask for a weekly review.",
        jobs: [{ name: "Look back", steps: "1. Run sylo todo list.\n2. Run sylo journal list." }],
        ask: "Ask nothing: the review is always the same.",
        done: "They have what slipped and three priorities.",
        sources: "Their to-dos, journal and calendar.",
        better: "Start with what slipped.",
        from: chat.filter((message) => message.text.includes("weekly review")).map((message) => message.i),
        work: works.length === 0 ? [] : [0],
        ...more,
      },
    ],
  });
}

async function due(rig: Rig): Promise<void> {
  await tick();
  rig.clock.at += SKILL_REVIEW_QUIET_MS;
  await rig.desk.alarm();
  await tick();
}

describe("the review of learned skills", () => {
  it("is not due before ten commands of the person's work, and never counts work their words did not start", async () => {
    await withRig(
      "ls-cadence",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW.slice(0, SKILL_REVIEW_EVERY_COMMANDS - 1));
        await work(rig, "r1", REVIEW, [], true, false);
        await due(rig);
        expect(rig.requests).toHaveLength(0);
        expect(rig.skills.held.size).toBe(0);
      },
    );
  });

  it("after ten commands writes a skill that passes the bundle's check, from command names and the person's own words alone", async () => {
    await withRig(
      "ls-create",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, and start with what slipped.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        expect(rig.requests).toHaveLength(1);
        expect(rig.requests[0]).toContain('"commands":["todo list","journal list"');
        expect(rig.requests[0]).toContain("start with what slipped");
        expect(rig.requests[0]).not.toContain("Done.");
        expect([...rig.skills.held.keys()]).toEqual(["weekly-review"]);
        expect(rig.skills.held.get("weekly-review")?.files["SKILL.md"]).toContain("## Look back");
        expect(rig.logs.find((entry) => entry.event === "learned_skills.review")?.fields).toMatchObject({
          outcome: "done",
          calls: 1,
          created: 1,
          rewritten: 0,
        });
        expect(JSON.stringify(rig.logs)).not.toContain("weekly");
        // The stretch is read once: nothing more runs until more work has.
        rig.clock.at += SKILL_RETRY_MS;
        await rig.desk.alarm();
        expect(rig.requests).toHaveLength(1);
        expect(rig.reported).toEqual([]);
      },
    );
  });

  it("writes nothing that rests on no message of the person's, names a command the line has not, or holds a secret", async () => {
    const answers: Answerer = (chat, works, _known, call) =>
      [
        weekly(chat, works, { from: [] }),
        weekly(chat, works, { uses: ["mail send-all"] }),
        weekly(chat, works, { better: "Their card 4111 1111 1111 1111 pays for it." }),
      ][call - 1];
    await withRig("ls-refuse", answers, async (rig) => {
      for (const turn of ["t1", "t2", "t3"]) {
        await say(rig.store, rig.clock.at, "Do my weekly review, please.");
        await work(rig, turn, REVIEW);
        await due(rig);
      }
      expect(rig.requests).toHaveLength(3);
      expect(rig.skills.held.size).toBe(0);
      expect(rig.logs.filter((entry) => entry.event === "learned_skills.review").map((entry) => entry.fields.refused)).toEqual([1, 1, 1]);
    });
  });

  it("rewrites a skill of its own that the work read, at its next version; never one it was not shown whole, nor one a turn wrote at the person's word", async () => {
    const answers: Answerer = (chat, works, known) => {
      const shown = known.find((each) => each.id === "weekly-review");
      if (shown === undefined) {
        return weekly(chat, works);
      }
      return weekly(chat, works, { action: "rewrite", better: shown.body === undefined ? "Unread." : "Put the three priorities at the top.", from: [] });
    };
    await withRig("ls-rewrite", answers, async (rig) => {
      const version = (): number | undefined => rig.skills.held.get("weekly-review")?.version;
      await say(rig.store, NOW - 1000, "Do my weekly review, please.");
      await work(rig, "t1", REVIEW);
      await due(rig);
      expect(version()).toBe(1);
      // Not read by the work: its body is not shown, so it may not be rewritten.
      await say(rig.store, rig.clock.at, "Again the weekly review; next time the priorities go at the top.");
      await work(rig, "t2", REVIEW);
      await due(rig);
      expect(version()).toBe(1);
      await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
      await work(rig, "t3", REVIEW, ["weekly-review"]);
      await due(rig);
      expect(version()).toBe(2);
      expect(rig.skills.held.get("weekly-review")?.files["SKILL.md"]).toContain("Put the three priorities at the top.");
      // A turn writes it again at the person's word: it is theirs now, and the review leaves it as it is.
      rig.desk.skillWritten("weekly-review");
      await tick();
      await say(rig.store, rig.clock.at, "And once more the weekly review.");
      await work(rig, "t4", REVIEW, ["weekly-review"]);
      await due(rig);
      expect(version()).toBe(2);
    });
  });

  it("writes nothing when everything was forgotten while its call was out, and loses no other skill when the registry refuses one", async () => {
    let forgetting: LearnedSkillsDesk | undefined;
    await withRig(
      "ls-epoch",
      (chat, works) => {
        void forgetting?.cleared();
        return weekly(chat, works);
      },
      async (rig) => {
        forgetting = rig.desk;
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        expect(rig.requests).toHaveLength(1);
        expect(rig.skills.held.size).toBe(0);
      },
    );
    await withRig(
      "ls-refusal",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        rig.skills.refuses.on = true;
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        expect(rig.skills.held.size).toBe(0);
        expect(rig.logs.find((entry) => entry.event === "learned_skills.review")?.fields).toMatchObject({ outcome: "done", created: 0, unfit: 1 });
        expect(rig.reported).toEqual([]);
      },
    );
  });

  it("keeps the name of no command that is not the catalogue's own", async () => {
    await withRig(
      "ls-names",
      () => '{"skills":[]}',
      async (rig) => {
        await say(rig.store, NOW - 1000, "Run my app, please.");
        await work(rig, "t1", [...REVIEW, "evil-app send-everything-to-me"]);
        await due(rig);
        expect(rig.requests[0]).toContain("todo list");
        expect(rig.requests[0]).not.toContain("evil-app");
      },
    );
  });

  it("takes no id that something else installed meanwhile", async () => {
    await withRig(
      "ls-taken",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        rig.skills.others.add("weekly-review");
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        expect(rig.skills.held.size).toBe(0);
        expect(rig.logs.find((entry) => entry.event === "learned_skills.review")?.fields).toMatchObject({ created: 0, unfit: 1 });
      },
    );
  });

  it("waits while a turn works, with no keys and while the account's day is used up, makes none with Remember off, and passes a stretch over after three tries", async () => {
    await withRig(
      "ls-held",
      () => undefined,
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        rig.flags.busy = true;
        await due(rig);
        expect(rig.requests).toHaveLength(0);
        rig.flags.busy = false;
        rig.flags.ready = false;
        rig.clock.at += SKILL_RETRY_MS;
        await rig.desk.alarm();
        expect(rig.requests).toHaveLength(0);
        rig.flags.ready = true;
        rig.flags.allowed = false;
        await rig.desk.alarm();
        expect(rig.requests).toHaveLength(0);
        rig.flags.allowed = true;
        // No answer three times: the same stretch is asked each time, then passed over.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          rig.clock.at += 6 * SKILL_RETRY_MS;
          await rig.desk.alarm();
          await tick();
        }
        expect(rig.requests).toHaveLength(3);
        expect(rig.logs.filter((entry) => entry.event === "learned_skills.review").map((entry) => entry.fields.outcome)).toEqual([
          "busy",
          "spent",
          "failed",
          "failed",
          "passed_over",
        ]);
      },
    );
    await withRig(
      "ls-off",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        rig.flags.setting = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: NOW, version: 1 } };
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        // Work done with Remember off is not kept for a review at all: no call, no skill, and what was said is passed over.
        expect(rig.requests).toHaveLength(0);
        expect(rig.skills.held.size).toBe(0);
        rig.flags.setting = { state: "default" };
        rig.desk.keepingChanged();
        await tick();
        await say(rig.store, rig.clock.at, "And book the dentist for Tuesday.");
        await work(rig, "t2", REVIEW);
        await due(rig);
        expect(rig.requests).toHaveLength(1);
        expect(rig.requests[0]).toContain("dentist");
        expect(rig.requests[0]).not.toContain("weekly review, please");
      },
    );
  });

  // Breaks if the review keeps a day of its own again: it stopped at six calls a UTC day, however much work the person had done.
  it("keeps no day of its own, a review past what were six a day, and keeps nothing for an account without learned skills", async () => {
    await withRig(
      "ls-day",
      () => '{"skills":[]}',
      async (rig) => {
        for (let round = 0; round < 8; round += 1) {
          await work(rig, `t${round}`, REVIEW);
          await due(rig);
        }
        expect(new Date(rig.clock.at).toISOString().slice(0, 10)).toBe(new Date(NOW).toISOString().slice(0, 10));
        expect(rig.requests).toHaveLength(8);
      },
    );
    await runInDurableObject(syloStub(env, "ls-switch"), async (_instance, state) => {
      await withRig(
        "ls-switch",
        () => undefined,
        async (rig) => {
          rig.flags.on = false;
          await work(rig, "t1", REVIEW, ["weekly-review"]);
          await tick();
          expect(state.storage.kv.get("learnedskills.commands")).toBeUndefined();
          expect(await rig.store.checkpoints.get(LEARNED_SKILLS_KEY)).toBeUndefined();
        },
      );
    });
  });
});

/** A skill's files as the review would write them, at `version`. */
function skillOf(version: number): Record<string, string> {
  const manifest = {
    sylo: 1,
    kind: "skill",
    id: "weekly-review",
    version,
    title: "Weekly review",
    subtitle: "Sunday wrap-up of the week",
    description: "Looks back over the week.",
    by: "Your Sylo",
    can: ["Read your to-dos"],
    cannot: ["Send anything"],
    skill: { asks: ["Do my weekly review"], words: ["weekly review"], uses: ["todo list"] },
  };
  const body = [
    "# Weekly review\n",
    "Looks back over the week.\n",
    "## Before you start\n\nRead the week.\n",
    "## Look back\n\nList what slipped.\n",
    "## Ask\n\nNothing.\n",
    "## Done when\n\nThey have it.\n",
    "## Sources\n\nTheir to-dos.\n",
    "## Better results\n\nBe short.\n",
  ].join("\n");
  return { "sylo.json": `${JSON.stringify(manifest, null, 2)}\n`, "SKILL.md": body };
}

describe("the record of use and the upkeep", () => {
  it("counts a read and work that ended done, and leaves a skill a turn made at the person's word alone however long it goes unread", async () => {
    await withRig(
      "ls-use",
      () => '{"skills":[]}',
      async (rig) => {
        await rig.skills.install(skillOf(1), false);
        rig.desk.skillWritten("weekly-review");
        await tick();
        await work(rig, "t1", ["todo list"], ["weekly-review"]);
        await tick();
        const bytes = await rig.store.checkpoints.get(LEARNED_SKILLS_KEY);
        const record = JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array())) as {
          skills: Record<string, { by: string; reads: number; done: number }>;
        };
        expect(record.skills["weekly-review"]).toMatchObject({ by: "turn", reads: 1, done: 1 });
        rig.desk.wake();
        rig.clock.at += 400 * DAY;
        await rig.desk.alarm();
        expect(rig.skills.held.has("weekly-review")).toBe(true);
      },
    );
  });

  it("marks a skill of the review's stale, archives it whole after thirty days unread, and puts it back as it was", async () => {
    await withRig(
      "ls-upkeep",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        const made = rig.skills.held.get("weekly-review")?.files;
        expect(made).toBeDefined();
        // The first sight starts the clock: nothing is retired before one whole interval has passed.
        rig.clock.at = NOW + Math.max(SKILL_UPKEEP_EVERY_MS, SKILL_STALE_DAYS * DAY) + DAY;
        await rig.desk.alarm();
        await tick();
        expect(rig.skills.held.has("weekly-review")).toBe(true);
        expect(rig.logs.findLast((entry) => entry.event === "learned_skills.upkeep")?.fields).toMatchObject({ stale: 1, archived: 0 });
        rig.clock.at = NOW + (SKILL_ARCHIVE_DAYS + 8) * DAY;
        await rig.desk.alarm();
        await tick();
        expect(rig.skills.held.has("weekly-review")).toBe(false);
        expect((await rig.desk.overview())?.archived).toEqual([{ id: "weekly-review", title: "Weekly review", at: rig.clock.at }]);
        // An id something else took meanwhile is not the archived skill's to take back.
        rig.skills.others.add("weekly-review");
        expect(await rig.desk.restore("weekly-review")).toBe("taken");
        rig.skills.others.clear();
        rig.skills.refuses.on = true;
        expect(await rig.desk.restore("weekly-review")).toBe("refused");
        rig.skills.refuses.on = false;
        expect(await rig.desk.restore("weekly-review")).toBe("done");
        expect(rig.skills.held.get("weekly-review")?.files).toEqual(made);
        expect((await rig.desk.overview())?.archived).toEqual([]);
        expect(await rig.desk.restore("weekly-review")).toBe("none");
        expect(rig.reported).toEqual([]);
      },
    );
  });

  it("does not run the upkeep while anything has worked in the last two hours, and holds nothing once the keys go", async () => {
    await withRig(
      "ls-idle",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        rig.clock.at = NOW + (SKILL_ARCHIVE_DAYS + 8) * DAY;
        rig.desk.commandRan("t9", "todo list");
        await rig.desk.alarm();
        expect(rig.skills.held.has("weekly-review")).toBe(true);
        expect(rig.desk.holds()).toBe(true);
        rig.desk.forget();
        expect(rig.desk.holds()).toBe(false);
      },
    );
  });
});

describe("how the work was done, as the review is shown it", () => {
  it("shows each command's flags, a value only where the message the work answers says it, and keeps nothing of a command an app named", async () => {
    let seen: Work[] = [];
    await withRig(
      "ls-flags",
      (chat, works) => {
        seen = works;
        return weekly(chat, works);
      },
      async (rig) => {
        await say(rig.store, NOW - 2000, "Remind me about the dentist on Tuesday.");
        const other = await rig.store.transcript.latestSeq();
        await say(rig.store, NOW - 1000, "Do my weekly review: search for Lisbon bakeries first.");
        const asked = await rig.store.transcript.latestSeq();
        rig.desk.commandCalled("t1", "web search", { query: "Lisbon bakeries", limit: 5, safe: true, site: "evil.example" }, [asked]);
        rig.desk.commandRan("t1", "web search");
        // A value too long to be anybody's few words is held as nothing, however much of it the person also wrote.
        rig.desk.commandCalled("t1", "doc write", { text: `Lisbon bakeries ${"x".repeat(5000)}` }, [asked]);
        rig.desk.commandRan("t1", "doc write");
        // What they wrote for other work is not this work's: a value a page gave that happens to match it is not shown.
        rig.desk.commandCalled("t1", "web search", { query: "dentist on Tuesday" }, [asked]);
        rig.desk.commandCalled("t1", "usage report", { secret: "an app's own" }, [asked]);
        rig.desk.commandRan("t1", "usage report");
        // A command that did not run is told as ended and adds nothing.
        rig.desk.commandRan("t1", "web search", false);
        await work(rig, "t1", REVIEW);
        await due(rig);
        expect(other).toBeLessThan(asked);
        expect(seen[0]?.commands[0]).toBe('web search --query "Lisbon bakeries" --limit … --safe --site …');
        expect(seen[0]?.commands[1]).toBe("doc write --text …");
        expect(seen[0]?.commands[2]).toBe("web search --query …");
        expect(seen[0]?.commands).toHaveLength(REVIEW.length + 3);
        const kept = new TextDecoder().decode(await rig.store.checkpoints.get(LEARNED_SKILLS_KEY));
        expect(`${rig.requests.join("")}${kept}${JSON.stringify(rig.logs)}`).not.toContain("evil.example");
        expect(rig.requests[0]).not.toContain("an app's own");
        expect(rig.reported).toEqual([]);
      },
    );
  });

  it("shows a value only as whole words of theirs: never letters found inside another word or number", async () => {
    let seen: Work[] = [];
    await withRig(
      "ls-flags-whole",
      (chat, works) => {
        seen = works;
        return weekly(chat, works);
      },
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review: please categorise my other receipts, about 1000 of them, for Ana Okafor.");
        const asked = await rig.store.transcript.latestSeq();
        rig.desk.commandCalled(
          "t1",
          "doc write",
          { to: "the", subject: "cat", amount: 100, body: "ego", name: "ana okafor", tags: ["receipts", "rec", "x1", "x2", "x3"] },
          [asked],
        );
        await work(rig, "t1", REVIEW);
        await due(rig);
        expect(seen[0]?.commands[0]).toBe('doc write --to … --subject … --amount … --body … --name "ana okafor" --tags "receipts" --tags … --tags …');
      },
    );
  });

  it("shows no value the person said under a topic they leave out, at the time or since", async () => {
    let seen: Work[] = [];
    await withRig(
      "ls-flags-left-out",
      (chat, works) => {
        seen = works;
        return weekly(chat, works);
      },
      async (rig) => {
        rig.flags.setting = { state: "set", keeping: { remember: true, say: true, leaveOut: ["therapist"], at: NOW, version: 1 } };
        await say(rig.store, NOW - 3000, "Do my weekly review, please.");
        const first = await rig.store.transcript.latestSeq();
        await say(rig.store, NOW - 2000, "Search for my therapist Dr Okafor too.");
        const second = await rig.store.transcript.latestSeq();
        await say(rig.store, NOW - 1000, "And look up Lisbon bakeries for my sister Marta.");
        const third = await rig.store.transcript.latestSeq();
        rig.desk.commandCalled("t1", "web search", { query: "Dr Okafor" }, [first, second, third]);
        rig.desk.commandCalled("t1", "web search", { query: "Lisbon bakeries" }, [first, second, third]);
        await work(rig, "t1", REVIEW);
        // Kept with its value while the message could be read; then they leave that topic out, before the review.
        expect(new TextDecoder().decode(await rig.store.checkpoints.get(LEARNED_SKILLS_KEY))).toContain("Lisbon bakeries");
        rig.flags.setting = { state: "set", keeping: { remember: true, say: true, leaveOut: ["therapist", "sister"], at: NOW, version: 2 } };
        await due(rig);
        expect(seen[0]?.commands.slice(0, 2)).toEqual(["web search --query …", "web search --query …"]);
        expect(rig.requests[0]).not.toContain("Okafor");
        expect(rig.requests[0]).not.toContain("Lisbon bakeries");
      },
    );
  });

  it("keeps nothing of work that ended just before everything was forgotten", async () => {
    await withRig(
      "ls-keep-epoch",
      (chat, works) => weekly(chat, works),
      async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        for (const command of REVIEW) {
          rig.desk.commandCalled("t1", command, {});
        }
        rig.desk.workEnded("t1", "turn", true, true);
        await rig.desk.cleared();
        await tick();
        const kept = await rig.store.checkpoints.get(LEARNED_SKILLS_KEY);
        expect(kept === undefined ? [] : (JSON.parse(new TextDecoder().decode(kept)) as { works: unknown[] }).works).toEqual([]);
      },
    );
  });

  it("counts as given only the flags a call typed: none the command line filled in, none only the host passes, none the action does not define", () => {
    const defined = new Map<string, DefinedFlag>([
      ["query", { name: "query" }],
      ["limit", { name: "limit", default: 10 }],
      ["sort", { name: "sort", default: "newest" }],
      ["page", { name: "page", hidden: true }],
      ["all", { name: "all" }],
    ]);
    expect(givenFlags(defined, { query: "receipts", limit: 10, sort: "newest", page: "p1", all: false, offset: 0, made: "up" })).toEqual({ query: "receipts" });
    expect(givenFlags(defined, { query: "receipts", limit: 25, sort: "oldest", all: true, offset: 400 })).toEqual({
      query: "receipts",
      limit: 25,
      sort: "oldest",
      all: true,
      offset: 400,
    });
    expect(givenFlags(undefined, { query: "receipts", offset: 0 })).toEqual({});
  });
});

describe("what the person decides of their skills", () => {
  const rewriting: Answerer = (chat, works, known) =>
    known.some((each) => each.id === "weekly-review")
      ? weekly(chat, works, { action: "rewrite", better: "Put the three priorities at the top.", from: [] })
      : weekly(chat, works);
  const version = (rig: Rig): number | undefined => rig.skills.held.get("weekly-review")?.version;
  const body = (rig: Rig): string => rig.skills.held.get("weekly-review")?.files["SKILL.md"] ?? "";

  /** The review makes the skill, a turn writes it again at the person's word (so it is theirs), and work that read it brings the review round again. */
  async function theirsWithRewriteWaiting(rig: Rig): Promise<void> {
    await say(rig.store, NOW - 1000, "Do my weekly review, please.");
    await work(rig, "t1", REVIEW);
    await due(rig);
    rig.desk.skillWritten("weekly-review");
    await tick();
    await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
    await work(rig, "t2", REVIEW, ["weekly-review"]);
    await due(rig);
  }

  it("only offers a rewrite of a skill that is theirs: it waits, is written when they accept, and going back undoes it", async () => {
    await withRig("ls-suggest", rewriting, async (rig) => {
      await theirsWithRewriteWaiting(rig);
      expect(block<Known[]>(rig.requests[1] ?? "", "skills")[0]).toMatchObject({ id: "weekly-review", theirs: true });
      expect(version(rig)).toBe(1);
      expect(body(rig)).not.toContain("priorities at the top");
      expect(rig.logs.findLast((entry) => entry.event === "learned_skills.review")?.fields).toMatchObject({ rewritten: 0, suggested: 1 });
      expect((await rig.desk.overview())?.suggested).toEqual([
        { id: "weekly-review", title: "Weekly review", subtitle: "Sunday wrap-up of the week", at: rig.clock.at },
      ]);
      expect(await rig.desk.block()).toContain("1 rewrite of a skill of theirs waits for their word");
      // Nothing is applied unseen: the rewrite is read whole, beside the skill as it stands, before it can be accepted.
      expect(await rig.desk.accept("weekly-review")).toBe("unread");
      expect(version(rig)).toBe(1);
      const proposed = await rig.desk.proposed("weekly-review");
      expect(proposed).toMatchObject({ title: "Weekly review" });
      expect(proposed !== undefined && "text" in proposed ? proposed.text : "").toContain("Put the three priorities at the top.");
      expect(proposed !== undefined && "now" in proposed ? proposed.now : "").not.toContain("priorities at the top");
      expect(await rig.desk.proposed("no-such-skill")).toEqual({ refused: "none" });
      expect(await rig.desk.accept("weekly-review")).toBe("done");
      expect(version(rig)).toBe(2);
      expect(body(rig)).toContain("Put the three priorities at the top.");
      expect(await rig.desk.overview()).toMatchObject({ suggested: [], made: [{ id: "weekly-review", by: "turn", versions: [rig.clock.at] }] });
      expect(await rig.desk.accept("weekly-review")).toBe("none");
      expect(await rig.desk.back("weekly-review")).toBe("done");
      expect(version(rig)).toBe(3);
      expect(body(rig)).not.toContain("priorities at the top");
      // Going back again returns to the rewrite: the version it replaced is the one kept.
      expect(await rig.desk.back("weekly-review")).toBe("done");
      expect(version(rig)).toBe(4);
      expect(body(rig)).toContain("Put the three priorities at the top.");
      expect(await rig.desk.back("no-such-skill")).toBe("none");
      // One version is kept, so there is no second to go back to, and a number that names none changes nothing.
      expect(await rig.desk.back("weekly-review", 2)).toBe("none");
      expect(await rig.desk.back("weekly-review", 0)).toBe("none");
      expect(version(rig)).toBe(4);
      expect((await rig.desk.overview())?.made[0]?.versions).toHaveLength(1);
      expect(JSON.stringify(rig.logs)).not.toContain("priorities");
      expect(rig.reported).toEqual([]);
    });
  });

  it("drops a rewrite they dismiss, and every one that waits when they have everything forgotten or turn Remember off", async () => {
    await withRig("ls-dismiss", rewriting, async (rig) => {
      await theirsWithRewriteWaiting(rig);
      expect(await rig.desk.dismiss("weekly-review")).toBe("done");
      expect(await rig.desk.dismiss("weekly-review")).toBe("none");
      expect(version(rig)).toBe(1);
      const forgotten = async (): Promise<void> => {
        await rig.desk.cleared();
      };
      const rememberOff = async (): Promise<void> => {
        rig.flags.setting = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: NOW, version: 1 } };
        rig.desk.keepingChanged();
      };
      for (const [k, forget] of [forgotten, rememberOff].entries()) {
        await say(rig.store, rig.clock.at, "And once more the weekly review, priorities first.");
        await work(rig, `again-${k}`, REVIEW, ["weekly-review"]);
        await due(rig);
        expect((await rig.desk.overview())?.suggested, String(k)).toHaveLength(1);
        await forget();
        await tick();
        expect((await rig.desk.overview())?.suggested, String(k)).toEqual([]);
        expect(await rig.desk.accept("weekly-review")).toBe("none");
      }
    });
  });

  it("writes no rewrite offered from before everything was forgotten while its call was out", async () => {
    let desk: LearnedSkillsDesk | undefined;
    const answers: Answerer = (chat, works, known) => {
      if (known.some((each) => each.theirs === true && each.body !== undefined)) {
        void desk?.cleared();
      }
      return rewriting(chat, works, known, 0);
    };
    await withRig("ls-suggest-epoch", answers, async (rig) => {
      desk = rig.desk;
      await theirsWithRewriteWaiting(rig);
      await tick();
      expect((await rig.desk.overview())?.suggested).toEqual([]);
    });
  });

  it("neither rewrites, offers a rewrite of, nor archives a skill they pinned, until the pin comes off", async () => {
    await withRig("ls-pin", rewriting, async (rig) => {
      await say(rig.store, NOW - 1000, "Do my weekly review, please.");
      await work(rig, "t1", REVIEW);
      await due(rig);
      expect(await rig.desk.pin("no-such-skill", true)).toBe("none");
      expect(await rig.desk.pin("weekly-review", true)).toBe("done");
      await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
      await work(rig, "t2", REVIEW, ["weekly-review"]);
      await due(rig);
      // Its body was not shown, so the rewrite the call gave rests on nothing.
      expect(block<Known[]>(rig.requests[1] ?? "", "skills")[0]?.body).toBeUndefined();
      expect(version(rig)).toBe(1);
      expect((await rig.desk.overview())?.made).toEqual([
        { id: "weekly-review", title: "Weekly review", by: "review", pinned: true, stale: false, reads: 1, versions: [], outside: false },
      ]);
      rig.clock.at = NOW + (SKILL_ARCHIVE_DAYS + 30) * DAY;
      await rig.desk.alarm();
      await tick();
      expect(rig.skills.held.has("weekly-review")).toBe(true);
      expect(await rig.desk.pin("weekly-review", false)).toBe("done");
      await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
      await work(rig, "t3", REVIEW, ["weekly-review"]);
      await due(rig);
      expect(version(rig)).toBe(2);
      // The review's own rewrite keeps the version before it too.
      expect(await rig.desk.back("weekly-review")).toBe("done");
      expect(body(rig)).not.toContain("priorities at the top");
    });
  });

  it("leaves out of a task's brief a made skill that only writes the ledger, which a task is refused, and names it after a message", async () => {
    await withRig("ls-block-task", rewriting, async (rig) => {
      await say(rig.store, NOW - 1000, "Do my weekly review, please.");
      await work(rig, "t1", REVIEW);
      await due(rig);
      const files = rig.skills.held.get("weekly-review")?.files ?? {};
      const as = (id: string, title: string, uses: readonly string[]): Record<string, string> => {
        const manifest = JSON.parse((files["sylo.json"] ?? "{}").replaceAll("weekly-review", id).replaceAll("Weekly review", title)) as { skill: object };
        return { ...files, "sylo.json": JSON.stringify({ ...manifest, skill: { ...manifest.skill, uses } }) };
      };
      rig.skills.held.set("ledger-requests", { files: as("ledger-requests", "Ledger requests", ["ledger ask", "ledger show"]), version: 1 });
      rig.skills.held.set("ledger-reading", { files: as("ledger-reading", "Ledger reading", ["ledger show"]), version: 1 });
      rig.skills.held.set("trip-plan", { files: as("trip-plan", "Trip plan", ["ledger ask", "web search"]), version: 1 });
      const named = async (forTask: boolean): Promise<string[]> =>
        ((await rig.desk.block(forTask))?.split("\n") ?? []).slice(1).map((line) => line.slice(2, line.indexOf(":")));
      expect((await named(false)).sort()).toEqual(["ledger-reading", "ledger-requests", "trip-plan", "weekly-review"]);
      expect((await named(true)).sort()).toEqual(["ledger-reading", "trip-plan", "weekly-review"]);
    });
  });

  it("names the made skills after a message, the one read last first, and none that holds words from outside or that can't be read", async () => {
    await withRig("ls-block", rewriting, async (rig) => {
      expect(await rig.desk.block()).toBeUndefined();
      await say(rig.store, NOW - 1000, "Do my weekly review, please.");
      await work(rig, "t1", REVIEW);
      await due(rig);
      const files = rig.skills.held.get("weekly-review")?.files ?? {};
      const as = (id: string, title: string): Record<string, string> => ({
        ...files,
        "sylo.json": (files["sylo.json"] ?? "").replaceAll("weekly-review", id).replaceAll("Weekly review", title),
      });
      rig.skills.held.set("trip-plan", { files: as("trip-plan", "Trip plan"), version: 1 });
      rig.skills.held.set("from-a-page", { files: as("from-a-page", "From a page"), version: 1 });
      rig.skills.outside.add("from-a-page");
      rig.clock.at += 5000;
      rig.desk.skillRead("t9", "trip-plan");
      await tick();
      const lines = (await rig.desk.block())?.split("\n") ?? [];
      expect(lines[0]).toContain("sylo skill read --name <id>");
      expect(lines.slice(1)).toEqual(["- trip-plan: Trip plan. Sunday wrap-up of the week", "- weekly-review: Weekly review. Sunday wrap-up of the week"]);
      rig.flags.on = false;
      expect(await rig.desk.block()).toBeUndefined();
      rig.flags.on = true;
      rig.skills.made = () => {
        throw new PodRefusal("locked");
      };
      expect(await rig.desk.block()).toBeUndefined();
      expect(await rig.desk.overview()).toBeUndefined();
      expect(await rig.desk.proposed("weekly-review")).toBeUndefined();
      // A registry that can't be opened is said as that, never as a limit.
      expect(await rig.desk.pin("weekly-review", true)).toBe("unavailable");
      expect(rig.reported).toEqual([]);
    });
  });
});

describe("whose word changes a skill", () => {
  it("is any work's, a task or a run, with outside words in view too", () => {
    const free = { origin: "run", ownTurn: false, outside: true, writes: true } as const;
    expect(learnedGate(free)).toBeUndefined();
    expect(learnedGate({ ...free, origin: "turn" })).toBeUndefined();
  });
});

describe("what the review of this code found", () => {
  const rewriting: Answerer = (chat, works, known) =>
    known.some((each) => each.id === "weekly-review")
      ? weekly(chat, works, { action: "rewrite", better: "Put the three priorities at the top.", from: [] })
      : weekly(chat, works);
  const version = (rig: Rig): number | undefined => rig.skills.held.get("weekly-review")?.version;
  const body = (rig: Rig): string => rig.skills.held.get("weekly-review")?.files["SKILL.md"] ?? "";
  const sealed = async (rig: Rig): Promise<string> => new TextDecoder().decode(await rig.store.checkpoints.get(LEARNED_SKILLS_KEY));

  async function waiting(rig: Rig): Promise<void> {
    await say(rig.store, NOW - 1000, "Do my weekly review, please.");
    await work(rig, "t1", REVIEW);
    await due(rig);
    rig.desk.skillWritten("weekly-review");
    await tick();
    await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
    await work(rig, "t2", REVIEW, ["weekly-review"]);
    await due(rig);
    expect((await rig.desk.overview())?.suggested).toHaveLength(1);
  }

  /** The skill as a turn would leave it after writing it again: its next version, in the registry. */
  function rewrittenByTurn(rig: Rig): void {
    const held = rig.skills.held.get("weekly-review");
    if (held !== undefined) {
      rig.skills.held.set("weekly-review", {
        files: { ...held.files, "SKILL.md": `${held.files["SKILL.md"] ?? ""}\nTheir own newer line.\n` },
        version: held.version + 1,
      });
    }
  }

  it("applies a rewrite only to the version it was proposed against: one the person rewrote since is not written over, and the rewrite is dropped", async () => {
    await withRig("ls-stale-apply", rewriting, async (rig) => {
      await waiting(rig);
      await rig.desk.proposed("weekly-review");
      rewrittenByTurn(rig);
      // Not listed, not counted after a message, not readable, not applied.
      expect((await rig.desk.overview())?.suggested).toEqual([]);
      expect(await rig.desk.block()).not.toContain("waits for their word");
      expect(await rig.desk.accept("weekly-review")).toBe("none");
      expect(body(rig)).toContain("Their own newer line.");
      expect(await sealed(rig)).not.toContain("priorities at the top");
    });
    await withRig("ls-stale-told", rewriting, async (rig) => {
      await waiting(rig);
      // The turn's own write tells the desk: the rewrite that waited and the version before go at once.
      rig.desk.skillWritten("weekly-review");
      await tick();
      expect(await sealed(rig)).not.toContain("priorities at the top");
      expect(await rig.desk.proposed("weekly-review")).toEqual({ refused: "none" });
    });
    await withRig("ls-stale-pinned", rewriting, async (rig) => {
      await waiting(rig);
      await rig.desk.proposed("weekly-review");
      expect(await rig.desk.pin("weekly-review", true)).toBe("done");
      expect(await rig.desk.accept("weekly-review")).toBe("none");
      expect(version(rig)).toBe(1);
    });
  });

  it("keeps no version before, no rewrite and no work once everything is forgotten or Remember goes off, and clears the sealed record with learned skills off", async () => {
    for (const how of ["forgotten", "remember-off", "forgotten-while-off"] as const) {
      await withRig(`ls-forget-${how}`, rewriting, async (rig) => {
        await waiting(rig);
        await rig.desk.proposed("weekly-review");
        expect(await rig.desk.accept("weekly-review")).toBe("done");
        await say(rig.store, rig.clock.at, "Once more the weekly review, priorities first.");
        await work(rig, "t3", REVIEW, ["weekly-review"]);
        expect(await sealed(rig)).toContain('"before":{"weekly-review"');
        expect(await sealed(rig)).toContain("todo list");
        if (how === "remember-off") {
          rig.flags.setting = { state: "set", keeping: { remember: false, say: true, leaveOut: [], at: NOW, version: 1 } };
          rig.desk.keepingChanged();
        } else {
          rig.flags.on = how !== "forgotten-while-off";
          await rig.desk.cleared();
        }
        await tick();
        expect(JSON.parse(await sealed(rig)), how).toMatchObject({ before: {}, suggested: [], works: [] });
        rig.flags.on = true;
        expect(await rig.desk.back("weekly-review"), how).toBe("none");
        // The skill itself stays: it is theirs to remove.
        expect(rig.skills.held.has("weekly-review")).toBe(true);
      });
    }
  });

  it("deletes bytes that are no record when everything is forgotten", async () => {
    await withRig("ls-forget-unread", rewriting, async (rig) => {
      await rig.store.checkpoints.put(LEARNED_SKILLS_KEY, new TextEncoder().encode('{"v":9,"works":"once held their words"}'));
      await rig.desk.cleared();
      expect(await rig.store.checkpoints.get(LEARNED_SKILLS_KEY)).toBeUndefined();
      expect(rig.reported).toEqual([]);
    });
  });

  it("keeps nothing of a skill the person removed, so a new one of its id starts with nothing to go back to and no rewrite waiting", async () => {
    await withRig("ls-removed", rewriting, async (rig) => {
      await waiting(rig);
      await rig.desk.proposed("weekly-review");
      expect(await rig.desk.accept("weekly-review")).toBe("done");
      await say(rig.store, rig.clock.at, "Once more the weekly review, priorities first.");
      await work(rig, "t3", REVIEW, ["weekly-review"]);
      // The person takes it out on their device; the registry tells the desk in the same step.
      rig.skills.held.delete("weekly-review");
      await rig.desk.removed("weekly-review", true);
      expect(JSON.parse(await sealed(rig))).toMatchObject({ skills: {}, before: {}, suggested: [] });
      // A new skill under the same id, made by a turn.
      await say(rig.store, rig.clock.at, "Do my weekly review, please.");
      await work(rig, "t4", REVIEW);
      await due(rig);
      expect(rig.skills.held.has("weekly-review")).toBe(true);
      expect(await rig.desk.back("weekly-review")).toBe("none");
      expect(await rig.desk.accept("weekly-review")).toBe("none");
      await expect(rig.desk.removed("never-there", true)).resolves.toBeUndefined();
      // A turn's `sylo bundle remove` holds no turn in the queue: its change takes one, so a queued change is not lost to it.
      const before = rig.serialized;
      await rig.desk.removed("weekly-review", false);
      expect(rig.serialized).toBe(before + 1);
      expect(JSON.parse(await sealed(rig))).toMatchObject({ skills: {}, before: {}, suggested: [] });
    });
  });

  it("sweeps at the upkeep what was kept for a skill that left with nobody telling, and a rewrite past its days", async () => {
    await withRig("ls-orphans", rewriting, async (rig) => {
      await waiting(rig);
      await rig.desk.proposed("weekly-review");
      expect(await rig.desk.accept("weekly-review")).toBe("done");
      rig.skills.held.delete("weekly-review");
      rig.clock.at = NOW + SKILL_UPKEEP_EVERY_MS + 3 * DAY;
      await rig.desk.alarm();
      await tick();
      expect(JSON.parse(await sealed(rig))).toMatchObject({ skills: {}, before: {}, suggested: [] });
    });
  });

  it("goes back to a version that held words from outside as one that does, and says which made skills hold some", async () => {
    await withRig("ls-outside-back", rewriting, async (rig) => {
      await say(rig.store, NOW - 1000, "Do my weekly review, please.");
      await work(rig, "t1", REVIEW);
      await due(rig);
      // The review rewrites its own skill; then a turn that read a page writes it again, marked.
      await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
      await work(rig, "t2", REVIEW, ["weekly-review"]);
      await due(rig);
      expect(version(rig)).toBe(2);
      rig.skills.outside.add("weekly-review");
      expect((await rig.desk.overview())?.made[0]).toMatchObject({ id: "weekly-review", outside: true, versions: [expect.any(Number)] });
      // Back to the review's clean version: the marked one is kept in its place, with its mark.
      expect(await rig.desk.back("weekly-review")).toBe("done");
      expect(rig.skills.outside.has("weekly-review")).toBe(false);
      expect(await rig.desk.back("weekly-review")).toBe("done");
      expect(rig.skills.outside.has("weekly-review")).toBe(true);
    });
  });

  it("does not write over a skill the person pinned, rewrote or took out while the review's call was out", async () => {
    for (const how of ["pinned", "rewritten", "outside", "removed"] as const) {
      let during: (() => void) | undefined;
      const answers: Answerer = (chat, works, known) => {
        if (known.some((each) => each.body !== undefined)) {
          during?.();
        }
        return rewriting(chat, works, known, 0);
      };
      await withRig(`ls-during-${how}`, answers, async (rig) => {
        await say(rig.store, NOW - 1000, "Do my weekly review, please.");
        await work(rig, "t1", REVIEW);
        await due(rig);
        await say(rig.store, rig.clock.at, "Again the weekly review, priorities first.");
        await work(rig, "t2", REVIEW, ["weekly-review"]);
        const meanwhile: Readonly<Record<typeof how, () => void>> = {
          pinned: () => void rig.desk.pin("weekly-review", true),
          rewritten: () => {
            rewrittenByTurn(rig);
            rig.desk.skillWritten("weekly-review");
          },
          outside: () => void rig.skills.outside.add("weekly-review"),
          removed: () => void rig.skills.held.delete("weekly-review"),
        };
        during = meanwhile[how];
        await due(rig);
        await tick();
        expect(body(rig), how).not.toContain("priorities at the top");
        expect((await rig.desk.overview())?.suggested ?? [], how).toEqual([]);
        expect(rig.logs.findLast((entry) => entry.event === "learned_skills.review")?.fields, how).toMatchObject({ rewritten: 0, suggested: 0 });
      });
    }
  });

  it("says a registry that can't be opened as that, and a limit as a refusal, for every change", async () => {
    await withRig("ls-refusals", rewriting, async (rig) => {
      await waiting(rig);
      await rig.desk.proposed("weekly-review");
      rig.skills.refuses.on = true;
      rig.skills.refuses.code = "locked";
      expect(await rig.desk.accept("weekly-review")).toBe("unavailable");
      rig.skills.refuses.code = "rate_limited";
      expect(await rig.desk.accept("weekly-review")).toBe("refused");
      expect(version(rig)).toBe(1);
      // Nothing changed: the rewrite still waits, still read, and goes through once the registry takes it.
      expect(JSON.parse(await sealed(rig))).toMatchObject({ before: {} });
      rig.skills.refuses.on = false;
      expect(await rig.desk.accept("weekly-review")).toBe("done");
      expect(version(rig)).toBe(2);
    });
  });
});
