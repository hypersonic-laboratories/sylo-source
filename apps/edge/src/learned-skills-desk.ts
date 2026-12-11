// Learned skills in this object (`@sylo/loop/learned-skills` holds the rules): the record of how each skill your Sylo made is used, the review that proposes a
// new skill or a rewrite of one after enough real work, and the upkeep that retires a skill of the review's that nobody reads.
//
// - A skill is a made bundle in the registry (`pod-bundles/`): this desk writes one through it, with no turn behind it, and keeps beside it one sealed
//   record under a checkpoint key: who made each skill, its reads, and the whole of each skill the upkeep took out, to be put back.
// - What a review is shown of the work is the commands it ran, in order, and how it ended: each command's name and the names of its flags, and a flag's
//   value only where the person wrote that very value in a message the review reads anyway (`shownCommand`). Never a result, and never any other value: a
//   page or a mail the work read reaches a skill through nothing here, so a skill the review writes holds no words from outside.
// - A skill the person asked for is theirs: the review may propose a rewrite of one, which is kept as a suggestion and written only when they accept it. A
//   skill they pinned is neither rewritten, suggested for, nor archived. The versions before its rewrites are kept, five for a skill, to go back to.
// - The review is paced: one call each `SKILL_REVIEW_EVERY_COMMANDS` commands of work. It keeps no day of its own: its model is on the account's guard, which
//   alone bounds it. Held while a turn or a run works, with no keys or no model, while Remember is off, or while the account's day is used up; a stretch that
//   fails three times is passed over. The upkeep makes no call at all.
// - Nothing of a skill is logged: the log holds counts, outcomes, durations and spend.

import { shownToReview } from "@sylo/loop/core-memory-review";
import { withoutJoiners } from "@sylo/loop/core-memory-scan";
import { estimatedInputUsd } from "@sylo/loop/extract";
import { KNOW_READ_MESSAGES, reflectWindow } from "@sylo/loop/know-how";
import {
  byLastUseful,
  filesAsVersion,
  type KnownSkill,
  type LearnedSkillsRecord,
  madeSkillsBlock,
  newLearnedSkills,
  own,
  type ProposedSkill,
  planSkillReview,
  type RanCommand,
  type ReviewedWork,
  readLearnedSkills,
  readSkillReviewAnswer,
  recheckedCommand,
  reviewedWorks,
  SHOWN_COMMAND,
  SKILL_REVIEW_EVERY_COMMANDS,
  SKILL_REVIEW_WORKS,
  SKILL_UPKEEP_EVERY_MS,
  SKILL_UPKEEP_IDLE_MS,
  type SkillSuggestion,
  shownCommand,
  skillFiles,
  skillReviewRequest,
  skillReviewTokens,
  skillUpkeep,
  versionsOf,
  waitingSuggestions,
  withBefore,
  withoutKept,
  withoutOrphans,
  withoutSkill,
  withoutSuggestion,
  withoutWords,
  withPin,
  withSkillRead,
  withSkillsDone,
  withSkillWritten,
  withSuggestion,
  withUpkeep,
} from "@sylo/loop/learned-skills";
import type { CheckpointStore, KeepingRead, TranscriptStore } from "@sylo/loop/store";
import { ledgerSkillOnly } from "@sylo/loop/work-ledger-desk";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import type { LearnedSkillFiles, MadeSkill } from "./pod-bundles/desk.ts";
import { PodRefusal } from "./pod-bundles/registry.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** Where the sealed record sits among the store's checkpoints. */
export const LEARNED_SKILLS_KEY = "learned-skills";
/** The longest a call is waited for. */
const CALL_MS = 90_000;
/** How long a review that was held waits for its next try, and how long after the work that made it due it starts. */
export const SKILL_RETRY_MS = 10 * 60_000;
export const SKILL_REVIEW_QUIET_MS = 2 * 60_000;
/** How many tries in a row may fail on the same stretch of work before it is passed over. */
const MAX_FAILED_TRIES = 3;
/** The most command names kept of one piece of work. */
const WORK_COMMANDS_MOST = 60;
/** How long the upkeep waits to look again when it was due and something was working, and when it could not read what it needed. */
const UPKEEP_LATER_MS = 30 * 60_000;
/** The most messages of the person's one piece of work is kept as answering. */
const SAID_MOST = 12;
/** The most pieces of work kept for the next review. */
const WORKS_KEPT = SKILL_REVIEW_WORKS * 2;

/** Commands of work since the last review. */
const COUNT_KEY = "learnedskills.commands";
/** When a review is due. */
const DUE_KEY = "learnedskills.due";
/** The seq the last review read the person's messages to. */
const MARK_KEY = "learnedskills.mark";
/** How many tries in a row failed. */
const FAILS_KEY = "learnedskills.fails";
/** When the upkeep last ran, and when anything last worked. */
const UPKEEP_KEY = "learnedskills.upkeep";
const WORKED_KEY = "learnedskills.worked";
/** Set while Remember was seen off. */
const OFF_KEY = "learnedskills.off";

/** Why a review ended, for the log. */
export type SkillReviewEnded = "done" | "thin" | "nomodel" | "locked" | "busy" | "off" | "spent" | "failed" | "unavailable" | "passed_over";

/** The record with the work kept for the next review beside it: both sealed together. */
interface Kept {
  readonly record: LearnedSkillsRecord;
  readonly works: readonly ReviewedWork[];
}

export interface LearnedSkillsHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly checkpoints: CheckpointStore;
  readonly transcript: Pick<TranscriptStore, "latest" | "latestSeq">;
  /** The made skills in the registry; undefined where bundles are not offered. */
  readonly skills: () => LearnedSkillFiles | undefined;
  /** Every `namespace action` the command line offers now: a skill may name no other as a command it uses. */
  readonly actions: () => ReadonlySet<string>;
  /**
   * Runs `task` in the order frames are handled: a change to the record goes through it, and no model call does. What is called from inside a frame's
   * step, or as a turn begins, reads and writes without it (`cleared`, `removed`, `block`): that step already has its turn in the order.
   */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly keeping: () => Promise<KeepingRead>;
  readonly model: () => LabelModel | undefined;
  readonly ready: () => boolean;
  /** Whether this account has learned skills now. Off, the desk keeps and reads nothing. */
  readonly on: () => boolean;
  readonly busy: () => boolean;
  readonly wakeAt: (at: number) => void;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

interface Counts {
  calls: number;
  costUsd: number;
  works: number;
  shown: number;
  created: number;
  rewritten: number;
  suggested: number;
  refused: number;
  unfit: number;
}

/** How a change the person asked for in their own turn ended: fixed words for the command to answer by, never anything of a skill. */
export type LearnedDone = "done" | "none" | "taken" | "refused" | "unavailable" | "unread";

/** A rewrite that waits for the person's word, as it would be written: what `sylo skill made --name` shows before anyone accepts it. */
export interface LearnedProposed {
  readonly title: string;
  /** The proposed SKILL.md, whole. Content: the skill's words. */
  readonly text: string;
  /** The skill as it stands now, so what changes can be told. */
  readonly now: string;
}

/**
 * Whether work may change a skill: any work may, with outside words in view too.
 */
export function learnedGate(_work: {
  readonly origin: "turn" | "run";
  readonly ownTurn: boolean;
  readonly outside: boolean;
  readonly writes: boolean;
}): "not_here" | "outside" | undefined {
  return undefined;
}

/** The made skills, the archive and the rewrites waiting, as `sylo skill made` lists them. */
export interface LearnedOverview {
  readonly made: readonly {
    readonly id: string;
    readonly title: string;
    readonly by: "review" | "turn";
    readonly pinned: boolean;
    readonly stale: boolean;
    readonly reads: number;
    readonly versions: readonly number[];
    /** It holds words from outside: whoever is shown its title has read some. */
    readonly outside: boolean;
  }[];
  readonly archived: readonly { readonly id: string; readonly title: string; readonly at: number }[];
  readonly suggested: readonly { readonly id: string; readonly title: string; readonly subtitle: string; readonly at: number }[];
}

/** What one piece of work going now has run and read: held in memory only, and the flags never kept as they are (`shownCommand`). */
interface Going {
  readonly commands: RanCommand[];
  readonly read: string[];
  /** The seqs of the person's messages this work answers: a flag's value is shown to the review only where one of them says it. */
  readonly said: Set<number>;
}

/** The most characters of a flag's value held while its work runs: a longer one (a page's text, a file) is never the person's few words, and is held as nothing. */
const HELD_VALUE_CHARS = 400;

/** A command's flags as they are held in memory until its work ends: every name, and no value too long to ever be shown. */
function slim(flags: RanCommand["flags"]): RanCommand["flags"] {
  const short = <T>(value: T): T | "" => (typeof value === "string" && value.length > HELD_VALUE_CHARS ? "" : value);
  return Object.fromEntries(
    Object.entries(flags)
      .slice(0, 16)
      .map(([name, value]) => [name, Array.isArray(value) ? value.slice(0, 4).map(short) : short(value)]),
  ) as RanCommand["flags"];
}

/** A flag of a catalogue action as it is defined, as far as telling a flag that was given from one that was filled in needs. */
export interface DefinedFlag {
  readonly name: string;
  readonly hidden?: true;
  readonly default?: string | number;
}

/**
 * The flags a command was given, of those it read: a flag the command line filled in with its default was not given, and one only the host's own
 * commands pass (`hidden`) is no part of how the model ran it. `offset` is every paged action's own, defined by the command line: given only when it is
 * not where reading starts. A flag the action does not define is not one it was given. What the review is shown of a command rests on this.
 */
export function givenFlags(defined: ReadonlyMap<string, DefinedFlag> | undefined, flags: RanCommand["flags"]): RanCommand["flags"] {
  const given = Object.entries(flags).filter(([flag, value]) => {
    const definition = defined?.get(flag);
    if (definition === undefined) {
      return flag === "offset" && value !== 0 && value !== undefined;
    }
    return definition.hidden !== true && value !== undefined && value !== false && definition.default !== value;
  });
  return Object.fromEntries(given);
}

const titleOf = (files: Readonly<Record<string, string>>): string => {
  try {
    const manifest: unknown = JSON.parse(new Map(Object.entries(files)).get("sylo.json") ?? "");
    const title: unknown = typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "title") : undefined;
    return typeof title === "string" ? title : "";
  } catch {
    return "";
  }
};

export class LearnedSkillsDesk {
  readonly #host: LearnedSkillsHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;
  /** The record once read, in memory only, while keys are held (`forget`). */
  #held: Kept | undefined;
  /** Counts each time what was said and done was passed over: a review whose call was out across one writes nothing. */
  #epoch = 0;
  /** Set once the first mark is being read, so it is asked for once. */
  #marking = false;
  /** What each piece of work going now has run and read, by its id. */
  readonly #going = new Map<string, Going>();
  /** The waiting rewrites that were read whole (`proposed`), by skill, each with when it was proposed: one that nobody read is not applied. Memory only. */
  readonly #shown = new Map<string, number>();

  constructor(host: LearnedSkillsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  get running(): boolean {
    return this.#running !== undefined;
  }

  /** Whether anything made from the person's data is held now: content-free, for checks that it goes with the keys. */
  holds(): boolean {
    return this.#held !== undefined;
  }

  /** The keys went: everything read is dropped, and with it what the work going was given as flags, which may be the person's words. */
  forget(): void {
    this.#held = undefined;
    this.#going.clear();
  }

  #goingOf(work: string): Going {
    const going = this.#going.get(work) ?? { commands: [], read: [], said: new Set<number>() };
    this.#going.set(work, going);
    return going;
  }

  /**
   * A command of the work `work` ran and answered, with the flags it was given (not the ones it was left to default): held, in memory, for the review,
   * in the order it ran. `said` is the seqs of the person's messages the work answers. Only a command of the catalogue's own: an app the person installed
   * names its own commands and flags, and those are words from outside. Told from inside the command's own path, so it never throws.
   */
  commandCalled(work: string, name: string, flags: RanCommand["flags"], said: readonly number[] = []): void {
    try {
      if (!this.#host.on() || !this.#host.actions().has(name)) {
        return;
      }
      const going = this.#goingOf(work);
      for (const seq of said) {
        going.said.add(seq);
      }
      if (going.commands.length < WORK_COMMANDS_MOST) {
        going.commands.push({ name, flags: slim(flags) });
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }

  async #read(): Promise<Kept | undefined> {
    if (this.#held !== undefined) {
      return this.#held;
    }
    const bytes = await this.#host.checkpoints.get(LEARNED_SKILLS_KEY);
    // A change may have landed while the bytes were read (a read outside the order frames are handled in): what it wrote is newer than these.
    if (this.#held !== undefined) {
      return this.#held;
    }
    if (bytes === undefined) {
      this.#held = { record: newLearnedSkills(), works: [] };
      return this.#held;
    }
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      const record = readLearnedSkills(parsed);
      const works = typeof parsed === "object" && parsed !== null ? readWorks(Reflect.get(parsed, "works")) : undefined;
      if (record !== undefined && works !== undefined) {
        this.#held = { record, works };
        return this.#held;
      }
    } catch {
      // Bytes that are no record: said below, never read as an empty one.
    }
    this.#log("learned_skills.unread", {});
    return undefined;
  }

  async #write(kept: Kept): Promise<void> {
    await this.#host.checkpoints.put(LEARNED_SKILLS_KEY, new TextEncoder().encode(JSON.stringify({ ...kept.record, works: kept.works })));
    this.#held = kept;
  }

  /** Changes the record in one step with its read. Nothing happens for a record that will not read, and a missing key is told to nobody: the next keys bring it. */
  async #change(apply: (kept: Kept) => Kept | undefined): Promise<void> {
    try {
      await this.#host.serialize(async () => {
        const kept = await this.#read();
        const next = kept === undefined ? undefined : apply(kept);
        if (next !== undefined) {
          await this.#write(next);
        }
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /**
   * A command of the work `work` ended: one that ran (`ran`) counts as work going on, which the upkeep waits out, and the first one ever sets where a
   * review starts reading. What it ran with is told apart (`commandCalled`), by the command itself, so no flags are paired with a name here.
   */
  commandRan(_work: string, name: string | undefined, ran = true): void {
    if (name === undefined || !this.#host.on() || !ran) {
      return;
    }
    this.#host.storage.kv.put(WORKED_KEY, this.#host.now());
    if (this.#number(MARK_KEY) === undefined && !this.#marking) {
      // The first work ever: a review reads the person's words from the message that started it, never their history from before learned skills.
      this.#marking = true;
      this.#settled(
        this.#host.transcript
          .latestSeq()
          .then((latest) => {
            if (this.#number(MARK_KEY) === undefined) {
              this.#host.storage.kv.put(MARK_KEY, Math.max(0, latest - 1));
            }
          })
          .finally(() => {
            this.#marking = false;
          }),
      );
    }
  }

  /** The work `work` read the installed skill `id`. */
  skillRead(work: string, id: string): void {
    if (!this.#host.on()) {
      return;
    }
    this.#goingOf(work).read.push(id);
    const now = this.#host.now();
    this.#settled(this.#change((kept) => ({ ...kept, record: withSkillRead(kept.record, id, now) })));
  }

  /** A turn wrote a skill itself (`sylo bundle install`): the record has its line, and the review that was coming has nothing left to say of that work. */
  skillWritten(id: string): void {
    if (!this.#host.on()) {
      return;
    }
    const now = this.#host.now();
    this.#host.storage.kv.put(COUNT_KEY, 0);
    this.#host.storage.kv.delete(DUE_KEY);
    // Written anew at the person's word: a rewrite that waited for the skill as it was, and the version before its last rewrite, describe nothing that is there.
    this.#shown.delete(id);
    this.#settled(this.#change((kept) => ({ ...kept, record: withSkillWritten(withoutKept(kept.record, id), id, "turn", now) })));
  }

  /**
   * A piece of the person's own work ended: what it ran is kept for the next review, the skills it read are credited when it ended done, and the review
   * comes due once `SKILL_REVIEW_EVERY_COMMANDS` commands have run since the last. `theirs` is false for work the person's words did not start (a
   * routine's run, a reaction's turn): it is dropped unread.
   */
  workEnded(work: string, kind: "turn" | "task", done: boolean, theirs: boolean): void {
    const going = this.#going.get(work);
    this.#going.delete(work);
    if (!this.#host.on()) {
      return;
    }
    if (going === undefined || !theirs) {
      // Nothing of this work is kept, but the setting is still read: what is said while Remember is off is passed over whatever work goes on.
      this.#settled(this.#keepWork(undefined, false));
      return;
    }
    const said = [...going.said].sort((a, b) => a - b).slice(-SAID_MOST);
    this.#settled(this.#keepWork({ kind, ended: done ? "done" : "other", commands: going.commands, read: [...new Set(going.read)], said }, done));
    const count = (this.#number(COUNT_KEY) ?? 0) + going.commands.length;
    this.#host.storage.kv.put(COUNT_KEY, count);
    if (count >= SKILL_REVIEW_EVERY_COMMANDS) {
      if (this.#number(DUE_KEY) === undefined) {
        this.#host.storage.kv.put(DUE_KEY, this.#host.now() + SKILL_REVIEW_QUIET_MS);
      }
      this.wake();
    }
  }

  /**
   * Keeps a piece of ended work for the next review, and credits the skills it read. With Remember off nothing of it is kept and what was said is passed
   * over, now and once more when it comes back on; while the setting can't be read nothing is kept either.
   */
  async #keepWork(work: (Omit<ReviewedWork, "commands"> & { readonly commands: readonly RanCommand[] }) | undefined, done: boolean): Promise<void> {
    // Everything forgotten, or Remember going off, while this reads the setting and the chat: the work ended before it, and nothing of it is kept.
    const epoch = this.#epoch;
    const keeping = await this.#host.keeping();
    if (keeping.state === "set" && !keeping.keeping.remember) {
      this.#host.storage.kv.put(OFF_KEY, 1);
      await this.#passOver();
      return;
    }
    if (work === undefined || keeping.state === "unavailable") {
      return;
    }
    // The flags are kept only as the review may be shown them: a value stays where the person wrote it in a message this very work answered.
    const said = new Set(work.said ?? []);
    const theirs = (await this.#theirWords(keeping.state === "set" ? keeping.keeping.leaveOut : [])).filter((message) => said.has(message.seq));
    const texts = theirs.map((message) => message.text);
    const ended: ReviewedWork = { ...work, commands: work.commands.map((ran) => shownCommand(ran, texts)) };
    await this.#change((kept) =>
      epoch === this.#epoch
        ? { record: done ? withSkillsDone(kept.record, ended.read) : kept.record, works: [...kept.works, ended].slice(-WORKS_KEPT) }
        : undefined,
    );
  }

  /** The person's messages since the mark, as a review is shown them (none under a topic they leave out, none that carries a secret): none where they can't be read. */
  async #theirWords(leaveOut: readonly string[]): Promise<readonly { readonly seq: number; readonly text: string }[]> {
    const mark = this.#number(MARK_KEY);
    if (mark === undefined) {
      return [];
    }
    try {
      const messages = await this.#host.transcript.latest(mark, KNOW_READ_MESSAGES);
      return shownToReview(reflectWindow(messages, leaveOut, new Set(), true));
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return [];
    }
  }

  /** Nothing said or done up to now is read by a review: the mark moves to the newest message, the work kept goes, and the count starts again. */
  async #passOver(): Promise<void> {
    // A review whose call is out when this happens writes nothing when it comes back.
    this.#epoch += 1;
    this.#host.storage.kv.put(MARK_KEY, Math.max(this.#number(MARK_KEY) ?? 0, await this.#host.transcript.latestSeq()));
    this.#host.storage.kv.put(COUNT_KEY, 0);
    this.#host.storage.kv.delete(DUE_KEY);
    this.#host.storage.kv.delete(FAILS_KEY);
    // A rewrite that waits for the person's word rests on what was said, and a version before holds a skill's words beside the skill: both go with it.
    this.#shown.clear();
    await this.#change((kept) => {
      const record = withoutWords(kept.record);
      return kept.works.length === 0 && record === kept.record ? undefined : { record, works: [] };
    });
  }

  /** The person's setting changed: with Remember off, and once more when it comes back on, what was said and done is passed over, so a review never reads it. */
  keepingChanged(): void {
    if (!this.#host.on()) {
      return;
    }
    this.#settled(
      (async (): Promise<void> => {
        const keeping = await this.#host.keeping();
        const off = keeping.state === "set" && !keeping.keeping.remember;
        const wasOff = this.#host.storage.kv.get(OFF_KEY) === 1;
        if (off) {
          this.#host.storage.kv.put(OFF_KEY, 1);
        }
        if (off || wasOff) {
          await this.#passOver();
        }
        if (!off && wasOff && keeping.state !== "unavailable") {
          this.#host.storage.kv.delete(OFF_KEY);
        }
      })(),
    );
  }

  /**
   * The person had everything forgotten: the work kept for a review goes, and so does every rewrite that waited for their word and every version kept to
   * go back to; a review whose call is out writes nothing, and the next one reads only what is said and done from here on. The skills and the archive
   * stay: they are theirs to remove. The sealed record is cleared whether or not the account has learned skills now, so nothing waits in it for the day
   * it does; bytes that are no record are deleted. Called inside the step of the frame that forgets, so it takes no turn in the order frames are handled;
   * it never throws.
   */
  async cleared(): Promise<void> {
    try {
      this.#going.clear();
      this.#shown.clear();
      this.#epoch += 1;
      const { kv } = this.#host.storage;
      for (const key of [COUNT_KEY, DUE_KEY, FAILS_KEY]) {
        kv.delete(key);
      }
      if (this.#host.on()) {
        kv.put(MARK_KEY, await this.#host.transcript.latestSeq());
      } else {
        kv.delete(MARK_KEY);
        kv.delete(OFF_KEY);
      }
      const kept = await this.#read();
      if (kept === undefined) {
        await this.#host.checkpoints.delete(LEARNED_SKILLS_KEY);
        this.#held = undefined;
        return;
      }
      const record = withoutWords(kept.record);
      if (kept.works.length > 0 || record !== kept.record) {
        await this.#write({ record, works: [] });
      }
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  /**
   * The person took a made skill out (their device, or `sylo bundle remove`): its line goes with the rewrite that waited for it, the version kept to go
   * back to and any archived copy, so nothing of it comes back under a new skill of the same id. Whether or not the account has learned skills now.
   * `inStep` says the caller already holds the order frames are handled (a device's frame): the change is made in place, taking no turn. A command's
   * removal holds no such turn, so its change takes one, as every other change does, and no queued change is lost to it. It never throws.
   */
  async removed(id: string, inStep: boolean): Promise<void> {
    this.#shown.delete(id);
    if (!inStep) {
      await this.#change((kept) => {
        const record = withoutSkill(kept.record, id, true);
        return JSON.stringify(record) === JSON.stringify(kept.record) ? undefined : { ...kept, record };
      });
      return;
    }
    try {
      const kept = await this.#read();
      const record = kept === undefined ? undefined : withoutSkill(kept.record, id, true);
      if (kept !== undefined && record !== undefined && JSON.stringify(record) !== JSON.stringify(kept.record)) {
        await this.#write({ ...kept, record });
      }
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    }
  }

  #settled(change: Promise<void>): void {
    change.catch((error: unknown) => this.#host.failed(error));
  }

  /** Sets the alarm for a review or an upkeep that is due, once keys are held. */
  wake(): void {
    if (!this.#host.on() || !this.#host.ready()) {
      return;
    }
    const now = this.#host.now();
    const due = this.#number(DUE_KEY);
    if (this.#number(UPKEEP_KEY) === undefined) {
      // The first sight of this account: the upkeep waits one whole interval, so nothing is retired before the person has seen it.
      this.#host.storage.kv.put(UPKEEP_KEY, now);
    }
    // Due and not yet run (something was working, or nothing had been idle long enough): looked at again in a while, never at once.
    const at = Math.max((this.#number(UPKEEP_KEY) ?? now) + SKILL_UPKEEP_EVERY_MS, (this.#number(WORKED_KEY) ?? 0) + SKILL_UPKEEP_IDLE_MS);
    const upkeep = at <= now ? now + UPKEEP_LATER_MS : at;
    const next = due === undefined || this.#host.model() === undefined ? upkeep : Math.min(due, upkeep);
    this.#host.wakeAt(Math.max(now, next));
  }

  /** The alarm fired: the upkeep runs if it is due and nothing has worked for a while, then the review if one is due. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (!this.#host.on() || !this.#host.ready()) {
      return;
    }
    const running = this.#pass().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #pass(): Promise<void> {
    const now = this.#host.now();
    const last = this.#number(UPKEEP_KEY);
    const idle = now - (this.#number(WORKED_KEY) ?? 0);
    if (last !== undefined && now - last >= SKILL_UPKEEP_EVERY_MS && idle >= SKILL_UPKEEP_IDLE_MS && !this.#host.busy()) {
      await this.#upkeep(now);
    }
    const due = this.#number(DUE_KEY);
    if (due !== undefined && due <= now) {
      await this.#review();
    }
    this.wake();
  }

  /** The upkeep, with no model: a skill of the review's gone long unread is marked stale, then taken out of the registry and kept whole in the archive. */
  async #upkeep(now: number): Promise<void> {
    let archived = 0;
    let stale = 0;
    let gone = 0;
    try {
      const skills = this.#host.skills();
      if (skills === undefined) {
        return;
      }
      await this.#host.serialize(async () => {
        const kept = await this.#read();
        if (kept === undefined) {
          return;
        }
        // Only a skill your Sylo made is counted as here: an id that now belongs to something from the Hub or a link is no skill of the record's.
        const installed = new Set(skills.made().map((each) => each.id));
        // A skill the person removed themselves has no line to keep.
        let record = kept.record;
        for (const id of Object.keys(record.skills)) {
          if (!installed.has(id)) {
            record = withoutSkill(record, id);
            gone += 1;
          }
        }
        // What is kept for a skill that is not here, and a rewrite past its days, goes: neither outlives what it describes.
        record = withoutOrphans(record, installed, now);
        const made = withUpkeep(record, skillUpkeep(record, installed, now), (id) => skills.files(id), now);
        // The archive is written before a skill leaves the registry: one that is taken out is always kept whole first.
        await this.#write({ ...kept, record: made.record });
        for (const id of made.archived) {
          await skills.remove(id);
        }
        archived = made.archived.length;
        stale = made.stale.length;
      });
      this.#host.storage.kv.put(UPKEEP_KEY, now);
    } catch (error) {
      // What it needed could not be read (no keys, a registry that is locked): tried again tomorrow, not at every alarm.
      this.#host.storage.kv.put(UPKEEP_KEY, now - SKILL_UPKEEP_EVERY_MS + 86_400_000);
      if (!(error instanceof SealedStoreLocked) && !(error instanceof PodRefusal)) {
        this.#host.failed(error);
      }
    }
    this.#log("learned_skills.upkeep", { archived, stale, gone });
  }

  /**
   * A change the person asked for in their own turn, in one step with the read it rests on: the registry's refusal (locked, a limit, the day's installs) and
   * a missing key are answered as words, never thrown.
   */
  async #asked(change: (kept: Kept, skills: LearnedSkillFiles) => Promise<LearnedDone>): Promise<LearnedDone> {
    const skills = this.#host.skills();
    if (skills === undefined || !this.#host.on()) {
      return "unavailable";
    }
    try {
      return await this.#host.serialize(async () => {
        const kept = await this.#read();
        return kept === undefined ? "unavailable" : await change(kept, skills);
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked || (error instanceof PodRefusal && (error.code === "locked" || error.code === "unreadable"))) {
        return "unavailable";
      }
      if (error instanceof PodRefusal) {
        return "refused";
      }
      throw error;
    }
  }

  /** Puts an archived skill back as it was: `none` when there is none of that id, `taken` when the id is in use now, `refused` when it can't be installed. */
  async restore(id: string): Promise<LearnedDone> {
    return this.#asked(async (kept, skills) => {
      const archived = kept.record.archive.find((each) => each.id === id);
      if (archived === undefined) {
        return "none";
      }
      if (skills.installed().has(id)) {
        return "taken";
      }
      if (!(await skills.install(archived.files, false)).ok) {
        return "refused";
      }
      const now = this.#host.now();
      const { stale: _stale, ...use } = archived.use;
      const record: LearnedSkillsRecord = {
        ...kept.record,
        skills: { ...kept.record.skills, [id]: { ...use, lastRead: now } },
        archive: kept.record.archive.filter((each) => each.id !== id),
      };
      await this.#write({ ...kept, record });
      return "done";
    });
  }

  /** Pins a made skill, or takes the pin off: `none` when no skill your Sylo made has that id. */
  async pin(id: string, on: boolean): Promise<LearnedDone> {
    return this.#asked(async (kept, skills) => {
      if (!skills.made().some((each) => each.id === id)) {
        return "none";
      }
      await this.#write({ ...kept, record: withPin(kept.record, id, on, this.#host.now()) });
      return "done";
    });
  }

  /** The rewrite that waits for `id` and can still be applied: the skill is here, unpinned, and at the version the rewrite was proposed against. */
  #waitingFor(kept: Kept, skills: LearnedSkillFiles, id: string): { readonly waiting: SkillSuggestion; readonly made: MadeSkill } | undefined {
    const waiting = waitingSuggestions(kept.record, this.#host.now()).find((each) => each.id === id);
    const made = skills.made().find((each) => each.id === id);
    const stands = waiting !== undefined && made !== undefined && made.version === waiting.base && own(kept.record.skills, id)?.pinned !== true;
    return stands ? { waiting, made } : undefined;
  }

  /**
   * The rewrite that waits for the skill `id`, as it would be written, beside the skill as it stands: read before anyone accepts it (`accept` applies
   * only one that was read). `none` when nothing waits for it, or what waited no longer fits the skill (rewritten, pinned, archived or removed since):
   * that one is dropped. Undefined where it can't be read now.
   */
  async proposed(id: string): Promise<LearnedProposed | { readonly refused: "none" } | undefined> {
    const skills = this.#host.skills();
    if (skills === undefined || !this.#host.on()) {
      return undefined;
    }
    try {
      return await this.#host.serialize(async () => {
        const kept = await this.#read();
        if (kept === undefined) {
          return undefined;
        }
        const held = this.#waitingFor(kept, skills, id);
        if (held === undefined) {
          await this.#dropStale(kept, id);
          return { refused: "none" as const };
        }
        this.#shown.set(id, held.waiting.at);
        const text = new Map(Object.entries(skillFiles(held.waiting.skill, held.made.version + 1))).get("SKILL.md") ?? "";
        return { title: held.waiting.skill.title, text, now: new Map(Object.entries(skills.files(id) ?? {})).get("SKILL.md") ?? "" };
      });
    } catch (error) {
      if (error instanceof PodRefusal || error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /** Drops a rewrite that can no longer be applied to the skill it was proposed for. */
  async #dropStale(kept: Kept, id: string): Promise<void> {
    this.#shown.delete(id);
    if (kept.record.suggested.some((each) => each.id === id)) {
      await this.#write({ ...kept, record: withoutSuggestion(kept.record, id) });
    }
  }

  /**
   * Writes the rewrite that waits for the skill `id`, at the person's word: through the registry's own check, as every skill is written, with the version
   * before it kept to go back to. The skill is theirs from then on. `none` when nothing waits for it, or what waited no longer fits the skill; `unread`
   * when the rewrite was not read whole since it was proposed (`proposed`): nothing is applied unseen.
   */
  async accept(id: string): Promise<LearnedDone> {
    return this.#asked(async (kept, skills) => {
      const held = this.#waitingFor(kept, skills, id);
      if (held === undefined) {
        await this.#dropStale(kept, id);
        return "none";
      }
      if (this.#shown.get(id) !== held.waiting.at) {
        return "unread";
      }
      const now = this.#host.now();
      // The version before is kept, and the rewrite taken off the list, before the skill is replaced: a write that fails after the install leaves neither
      // a rewrite that would be applied twice nor a skill with nothing to go back to.
      const staged = withBefore(withoutSuggestion(kept.record, id), id, skills.files(id), now, held.made.outside);
      await this.#write({ ...kept, record: staged });
      let installed: Awaited<ReturnType<LearnedSkillFiles["install"]>>;
      try {
        installed = await skills.install(skillFiles(held.waiting.skill, held.made.version + 1), true);
      } catch (error) {
        // The registry could not take it now (locked, the day's installs): everything is as it was, the rewrite still waiting and still read.
        await this.#write(kept);
        throw error;
      }
      this.#shown.delete(id);
      if (!installed.ok) {
        // It no longer passes the check: the rewrite is gone, and the version before is the one still installed.
        await this.#write({ ...kept, record: withoutSuggestion(kept.record, id) });
        return "refused";
      }
      await this.#write({ ...kept, record: withSkillWritten(staged, id, "turn", now) });
      return "done";
    });
  }

  /** Drops the rewrite that waits for the skill `id`, past its days or not: `none` when none is kept for it. */
  async dismiss(id: string): Promise<LearnedDone> {
    return this.#asked(async (kept) => {
      this.#shown.delete(id);
      if (!kept.record.suggested.some((each) => each.id === id)) {
        return "none";
      }
      await this.#write({ ...kept, record: withoutSuggestion(kept.record, id) });
      return "done";
    });
  }

  /**
   * Puts a made skill back to a version kept from before one of its rewrites (the review's, a suggestion they accepted, or a going back): `version` 1 is
   * the newest kept, the one its last rewrite replaced. The version it replaces is kept as the newest, so going back to 1 again returns to where they were.
   * A version that held words from outside comes back marked so. `none` when no such version is kept for it.
   */
  async back(id: string, version = 1): Promise<LearnedDone> {
    return this.#asked(async (kept, skills) => {
      const before = Number.isSafeInteger(version) && version >= 1 ? versionsOf(kept.record, id)[version - 1] : undefined;
      const made = skills.made().find((each) => each.id === id);
      const files = before === undefined || made === undefined ? undefined : filesAsVersion(before.files, made.version + 1);
      if (before === undefined || made === undefined || files === undefined) {
        return "none";
      }
      const was = skills.files(id);
      if (!(await skills.install(files, true, before.outside === true)).ok) {
        return "refused";
      }
      const now = this.#host.now();
      // Going back is the person's word on how the skill reads: it is theirs from then on, and a rewrite that waited for the other version goes.
      this.#shown.delete(id);
      const record = withBefore(withoutSuggestion(kept.record, id), id, was, now, made.outside, version - 1);
      await this.#write({ ...kept, record: withSkillWritten(record, id, "turn", now) });
      return "done";
    });
  }

  /** The made skills, the archive (newest first) and the rewrites waiting, for the command that lists them. Undefined where they can't be read now. */
  async overview(): Promise<LearnedOverview | undefined> {
    const skills = this.#host.skills();
    if (skills === undefined || !this.#host.on()) {
      return undefined;
    }
    try {
      return await this.#host.serialize(async () => {
        const kept = await this.#read();
        if (kept === undefined) {
          return undefined;
        }
        const { record } = kept;
        const made = byLastUseful(skills.made(), record).map((each) => {
          const use = own(record.skills, each.id);
          return {
            id: each.id,
            title: each.title,
            by: use?.by ?? ("turn" as const),
            pinned: use?.pinned === true,
            stale: use?.stale === true,
            reads: use?.reads ?? 0,
            versions: versionsOf(record, each.id).map((version) => version.at),
            outside: each.outside,
          };
        });
        const archived = [...record.archive].reverse().map((each) => ({ id: each.id, title: titleOf(each.files), at: each.at }));
        // Only a rewrite that can still be applied is listed: one whose skill changed, or went, since it was proposed is not offered.
        const versions = new Map(skills.made().map((each) => [each.id, each.version]));
        const waiting = waitingSuggestions(record, this.#host.now()).filter((each) => versions.get(each.id) === each.base);
        const suggested = waiting.map((each) => ({
          id: each.id,
          title: each.skill.title,
          subtitle: each.skill.subtitle,
          at: each.at,
        }));
        return { made, archived, suggested };
      });
    } catch (error) {
      if (error instanceof PodRefusal || error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * What a message or a brief is followed by (`madeSkillsBlock`): the skills your Sylo made that hold no words from outside, the one work read last first,
   * and how many rewrites wait. Read as a turn begins, so it takes no turn in the order frames are handled, and it never throws: none where it can't be read.
   * A task's brief (`forTask`) leaves out a skill only the conversation can follow (`ledgerSkillOnly`), which a task would read and then be refused.
   */
  async block(forTask = false): Promise<string | undefined> {
    const skills = this.#host.skills();
    if (skills === undefined || !this.#host.on() || !this.#host.ready()) {
      return undefined;
    }
    try {
      const kept = await this.#read();
      if (kept === undefined) {
        return undefined;
      }
      const all = skills.made();
      const versions = new Map(all.map((each) => [each.id, each.version]));
      const waiting = waitingSuggestions(kept.record, this.#host.now()).filter((each) => versions.get(each.id) === each.base);
      return madeSkillsBlock(
        byLastUseful(
          all.filter((each) => !each.outside && !(forTask && ledgerSkillOnly(each.uses))),
          kept.record,
        ),
        waiting.length,
      );
    } catch (error) {
      if (!(error instanceof PodRefusal) && !(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  async #review(): Promise<void> {
    const started = this.#host.now();
    const counts: Counts = { calls: 0, costUsd: 0, works: 0, shown: 0, created: 0, rewritten: 0, suggested: 0, refused: 0, unfit: 0 };
    let ended: SkillReviewEnded;
    try {
      ended = await this.#reviewPass(counts);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        ended = "locked";
      } else {
        this.#host.failed(error);
        ended = "failed";
      }
    }
    if (ended === "failed") {
      const tries = (this.#number(FAILS_KEY) ?? 0) + 1;
      if (tries >= MAX_FAILED_TRIES) {
        ended = "passed_over";
      } else {
        this.#host.storage.kv.put(FAILS_KEY, tries);
      }
    }
    this.#settle(ended);
    this.#log("learned_skills.review", {
      outcome: ended,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      works: counts.works,
      shown: counts.shown,
      created: counts.created,
      rewritten: counts.rewritten,
      suggested: counts.suggested,
      refused: counts.refused,
      unfit: counts.unfit,
      duration_ms: this.#host.now() - started,
    });
  }

  #settle(ended: SkillReviewEnded): void {
    const { kv } = this.#host.storage;
    switch (ended) {
      case "done":
      case "thin":
      case "off":
      case "unavailable":
      case "passed_over":
        // The stretch was read, or is not to be: the count starts again and the work kept for it goes.
        kv.put(COUNT_KEY, 0);
        kv.delete(DUE_KEY);
        kv.delete(FAILS_KEY);
        this.#settled(this.#change((kept) => (kept.works.length === 0 ? undefined : { ...kept, works: [] })));
        return;
      case "nomodel":
      case "locked":
        return;
      case "busy":
      case "spent":
      case "failed":
        // The account's day comes back with the day: a review its guard sent nothing for tries again an hour later, pacing the tries.
        kv.put(DUE_KEY, this.#host.now() + (ended === "spent" ? 6 * SKILL_RETRY_MS : SKILL_RETRY_MS));
        return;
    }
  }

  /** Why no review is made now, if there is a reason. */
  #heldNow(): SkillReviewEnded | undefined {
    if (this.#host.model() === undefined || this.#host.skills() === undefined) {
      return "nomodel";
    }
    return this.#host.busy() ? "busy" : undefined;
  }

  /** The setting, the record, the work kept and the person's messages after the mark, read together: what a review is shown, and what its writes are held to. */
  async #readForReview(skills: LearnedSkillFiles): Promise<"off" | "unavailable" | ReviewRead> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      this.#host.storage.kv.put(OFF_KEY, 1);
      this.#host.storage.kv.put(MARK_KEY, Math.max(this.#number(MARK_KEY) ?? 0, await this.#host.transcript.latestSeq()));
      return "off";
    }
    const kept = await this.#read();
    if (kept === undefined) {
      return "unavailable";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    // With no mark (the first one could not be read) nothing the person said is read: never their history from the start.
    const mark = this.#number(MARK_KEY);
    const messages = mark === undefined ? [] : await this.#host.transcript.latest(mark, KNOW_READ_MESSAGES);
    const window = shownToReview(reflectWindow(messages, leaveOut, new Set(), true));
    // A value kept when its message could be read is shown only while that message still is: one they have since put under a topic they leave out, or
    // deleted, takes the value with it.
    const works = reviewedWorks(kept.works).map((each) => {
      const said = new Set(each.said ?? []);
      const texts = window.filter((message) => said.has(message.seq)).map((message) => message.text);
      return { ...each, commands: each.commands.map((line) => recheckedCommand(line, texts)) };
    });
    const readNow = new Set(works.flatMap((each) => each.read));
    // A skill that holds words from outside is not shown at all, its heading included.
    const made = skills.made().filter((each) => !each.outside);
    const known: KnownSkill[] = made.map((each) => {
      // Shown whole, and so open to a rewrite, only when the work read it and the person did not pin it. One the review made it rewrites; one a turn made at
      // the person's word is theirs, and a rewrite of it is only kept for them to accept.
      const use = own(kept.record.skills, each.id);
      const body = readNow.has(each.id) && use?.pinned !== true ? skills.files(each.id)?.["SKILL.md"] : undefined;
      return {
        id: each.id,
        title: each.title,
        subtitle: each.subtitle,
        ...(body === undefined ? {} : { body }),
        ...(use?.by === "review" ? {} : { theirs: true as const }),
      };
    });
    return {
      kept: kept.works.length,
      window,
      works,
      known,
      newest: messages.length === 0 ? undefined : Math.max(...messages.map((message) => message.seq)),
      alive: made.filter((each) => own(kept.record.skills, each.id)?.by === "review").length,
      versions: new Map(made.map((each) => [each.id, each.version])),
      installed: skills.installed(),
      epoch: this.#epoch,
    };
  }

  /**
   * Whether the review may still write `skill`, read in the step of the write: nothing was forgotten and Remember did not go off while the call was out,
   * and for a rewrite the skill is still the review's own, unpinned, holding no words from outside, and at the version the call was shown.
   */
  async #mayWrite(skills: LearnedSkillFiles, skill: ProposedSkill, read: ReviewRead): Promise<boolean> {
    if (read.epoch !== this.#epoch) {
      return false;
    }
    if (skill.action === "create") {
      return !skills.installed().has(skill.id);
    }
    const kept = await this.#read();
    const use = kept === undefined ? undefined : own(kept.record.skills, skill.id);
    const made = skills.made().find((each) => each.id === skill.id);
    return use?.by === "review" && use.pinned !== true && made?.outside === false && made.version === read.versions.get(skill.id);
  }

  /** Writes one skill the plan let through: its files in the fixed layout, through the registry's own check. False when it did not land. */
  async #writeSkill(skills: LearnedSkillFiles, skill: ProposedSkill, read: ReviewRead): Promise<boolean> {
    const files = skillFiles(skill, skill.action === "create" ? 1 : (read.versions.get(skill.id) ?? 1) + 1);
    let was: Record<string, string> | undefined;
    try {
      const done = await this.#host.serialize(async () => {
        if (!(await this.#mayWrite(skills, skill, read))) {
          return { ok: false as const, problems: 0 };
        }
        // The skill as it stands is kept before a rewrite replaces it, so the person can go back.
        was = skill.action === "rewrite" ? skills.files(skill.id) : undefined;
        return skills.install(files, skill.action === "rewrite");
      });
      if (!done.ok) {
        return false;
      }
    } catch (error) {
      // The registry refused (a limit, the day's installs, locked): this skill is not written, and the others still are.
      if (error instanceof PodRefusal) {
        return false;
      }
      throw error;
    }
    const now = this.#host.now();
    // A new skill starts with nothing kept beside it, whatever an older one of its id left.
    await this.#change((kept) => {
      const record = skill.action === "create" ? withoutKept(kept.record, skill.id) : withBefore(kept.record, skill.id, was, now);
      return { ...kept, record: withSkillWritten(record, skill.id, "review", now) };
    });
    return true;
  }

  /**
   * Keeps a rewrite of the person's own skill for their word, with the version it was proposed against. False when everything was forgotten or Remember
   * went off while the call was out, or the skill was pinned, rewritten, marked as holding outside words, or taken out meanwhile.
   */
  async #suggest(skills: LearnedSkillFiles, skill: ProposedSkill, read: ReviewRead): Promise<boolean> {
    let kept = false;
    await this.#change((held) => {
      // Read in the step of the write: the skill may have changed while the call was out.
      const made = skills.made().find((each) => each.id === skill.id);
      const base = read.versions.get(skill.id);
      const stands = made !== undefined && !made.outside && made.version === base && own(held.record.skills, skill.id)?.pinned !== true;
      if (read.epoch !== this.#epoch || !stands || base === undefined) {
        return undefined;
      }
      kept = true;
      this.#shown.delete(skill.id);
      return { ...held, record: withSuggestion(held.record, skill, this.#host.now(), base) };
    });
    return kept;
  }

  async #reviewPass(counts: Counts): Promise<SkillReviewEnded> {
    const held = this.#heldNow();
    const model = this.#host.model();
    const skills = this.#host.skills();
    if (held !== undefined || model === undefined || skills === undefined) {
      return held ?? "nomodel";
    }
    let read: "off" | "unavailable" | ReviewRead;
    try {
      read = await this.#host.serialize(() => this.#readForReview(skills));
    } catch (error) {
      // A registry that can't be read now is a hold, not a failure of the stretch.
      if (error instanceof PodRefusal) {
        return "unavailable";
      }
      throw error;
    }
    if (typeof read === "string") {
      return read;
    }
    counts.works = read.kept;
    counts.shown = read.works.length;
    const request = skillReviewRequest(read.known, read.works, read.window, new Date(this.#host.now()).toISOString().slice(0, 10));
    if (request === undefined) {
      return "thin";
    }
    const answered = await this.#call(model, request, counts);
    if (answered === "spent") {
      return "spent";
    }
    if (answered === undefined) {
      return "failed";
    }
    if (read.newest !== undefined) {
      this.#host.storage.kv.put(MARK_KEY, Math.max(this.#number(MARK_KEY) ?? 0, read.newest));
    }
    await this.#writeAnswer(skills, answered, read, counts);
    return "done";
  }

  /** What of an answer stands is written, each skill on its own: one that does not land costs the others nothing. */
  async #writeAnswer(skills: LearnedSkillFiles, answered: string, read: ReviewRead, counts: Counts): Promise<void> {
    // The joiners that draw nothing are taken out before anything is read: one inside a word hides the word from no check and no reader.
    const proposed = readSkillReviewAnswer(withoutJoiners(answered)) ?? [];
    const plan = planSkillReview({
      proposed,
      known: read.known,
      works: read.works,
      theirs: read.window,
      actions: this.#host.actions(),
    });
    counts.refused = Object.values(plan.refused).reduce((sum, each) => sum + (each ?? 0), 0);
    for (const skill of plan.write) {
      if (await this.#writeSkill(skills, skill, read)) {
        counts[skill.action === "create" ? "created" : "rewritten"] += 1;
      } else {
        counts.unfit += 1;
      }
    }
    for (const skill of plan.suggest) {
      if (await this.#suggest(skills, skill, read)) {
        counts.suggested += 1;
      } else {
        counts.unfit += 1;
      }
    }
  }

  /** The call, outside any step, cut off after `CALL_MS`; the account's guard books what it cost. "spent" where the guard sent nothing, as its day is used up. */
  async #call(model: LabelModel, request: NonNullable<ReturnType<typeof skillReviewRequest>>, counts: Counts): Promise<string | undefined | "spent"> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_MS);
    let text: string | undefined;
    let cost = 0;
    try {
      const answer = await untilAborted(model({ ...request, signal: controller.signal }), controller.signal);
      if (daySpent(answer)) {
        return "spent";
      }
      cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      text = answer.text;
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#host.failed(error);
      }
      cost = estimatedInputUsd(skillReviewTokens(request));
    } finally {
      clearTimeout(timer);
    }
    counts.calls += 1;
    counts.costUsd += cost;
    return text;
  }

  #number(key: string): number | undefined {
    const held: unknown = this.#host.storage.kv.get(key);
    return typeof held === "number" && Number.isFinite(held) && held >= 0 ? held : undefined;
  }
}

/** What a review reads before it asks. */
interface ReviewRead {
  /** How many pieces of work were kept, and the ones shown. */
  readonly kept: number;
  readonly works: readonly ReviewedWork[];
  readonly window: ReturnType<typeof shownToReview>;
  readonly known: readonly KnownSkill[];
  readonly newest: number | undefined;
  readonly alive: number;
  readonly versions: ReadonlyMap<string, number>;
  readonly installed: ReadonlySet<string>;
  /** `#epoch` as the read found it. */
  readonly epoch: number;
}

const NAME = /^[a-z0-9][a-z0-9 :_-]{0,63}$/u;

/** The work kept for a review, read back: commands as `shownCommand` writes them and skill ids, or undefined for anything else. */
function readWorks(value: unknown): ReviewedWork[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const names = (list: unknown): list is string[] => Array.isArray(list) && list.every((each) => typeof each === "string" && NAME.test(each));
  const seqs = (list: unknown): list is number[] | undefined =>
    list === undefined || (Array.isArray(list) && list.length <= SAID_MOST && list.every((each) => typeof each === "number" && Number.isSafeInteger(each)));
  const lines = (list: unknown): list is string[] => Array.isArray(list) && list.every((each) => typeof each === "string" && SHOWN_COMMAND.test(each));
  const works = value.map((each: unknown): ReviewedWork | undefined => {
    const { kind, ended, commands, read, said } = (typeof each === "object" && each !== null ? each : {}) as Record<string, unknown>;
    return (kind === "turn" || kind === "task") && (ended === "done" || ended === "other") && lines(commands) && names(read) && seqs(said)
      ? { kind, ended, commands, read, ...(said === undefined ? {} : { said }) }
      : undefined;
  });
  return works.includes(undefined) ? undefined : (works as ReviewedWork[]);
}
