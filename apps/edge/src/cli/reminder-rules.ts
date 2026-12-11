// What a reminder goes against of what the person has told their Sylo (the commands spec, rule 195), in lab. A reminder is written first, exactly as asked, and nothing here refuses, changes or
// undoes it: a line found is only added to the answer, for the reply to say. A check that fails or is slow adds none.
import type { ReminderBook, ReminderDraft } from "@sylo/cli/context";
import type { Note } from "@sylo/loop/store";
import { USER_TOKEN } from "@sylo/mepedia/names";
import type { Log } from "../log.ts";
import { lineAgainst, type ReminderRule, type ReminderRuleReader, type RuledHours } from "../model/reminder-rule-judge.ts";
import type { SpendGuard } from "../model/spend.ts";
import { firesText, fireTimes } from "../reminders.ts";

/** The lines that may bear on when a reminder fires, and the hours each was read to rule out. */
export interface ReadRules {
  readonly lines: readonly ReminderRule[];
  readonly hours: readonly RuledHours[];
}

export interface ReminderRuleParts {
  /** The lines as they were read, for this work; undefined when none are held or they can't be read. */
  readonly read: () => Promise<ReadRules | undefined>;
  /** Told of a line about to be said, before it is; a line that could not be told of is not said. */
  readonly told?: (rule: ReminderRule) => Promise<void>;
  /** How long the whole check may take. */
  readonly ms?: number;
}

/** What the person's notes are searched by for the lines that may bear on when a reminder fires: fixed words, never a word of theirs. */
export const REMINDER_RULES_LOOKED_FOR = "Not before, not after, not on: the hours and days I don't want things";

/**
 * The line a note is to its owner, in words that are theirs: what they wrote for one they wrote, else the words of theirs it was kept from (`SourceRef.quote`), else the line itself for one they
 * brought in, where it does not name them by the store's token. Undefined where it is private or no longer current, holds no such words, was joined from several, or has been reworded since (its quotes are of the value it had), and for one not
 * written by them that `outside` says may be in somebody else's words.
 */
export async function ruleOfNote(note: Note, outside: (note: Note) => Promise<boolean>): Promise<ReminderRule | undefined> {
  if (note.sensitive === true || note.faded === true) {
    return undefined;
  }
  if (note.by === "you") {
    return { text: note.text, note: note.id };
  }
  if (note.changed !== undefined || note.combined === true || (await outside(note))) {
    return undefined;
  }
  const text =
    note.sources?.find((ref) => (ref.quote ?? "") !== "")?.quote ?? (note.by === "import" && !note.text.includes(USER_TOKEN) ? note.text : undefined);
  return text === undefined ? undefined : { text, note: note.id };
}

/** `lines` read by `reader`; undefined with none to read and for no answer. */
export async function readRules(lines: readonly ReminderRule[], reader: ReminderRuleReader | undefined, signal: AbortSignal): Promise<ReadRules | undefined> {
  if (lines.length === 0 || reader === undefined) {
    return undefined;
  }
  // biome-ignore lint/nursery/useAwaitThenable: `ReminderRuleReader` answers a promise; the linter's types do not follow the alias.
  const hours = await reader(lines, signal);
  return hours === undefined ? undefined : { lines, hours };
}

/** What `ReminderRules` asks of its host. */
export interface ReminderRulesHost {
  /** The loop mode says these lines (lab). */
  readonly on: () => boolean;
  /** False for a person on their own model, whose words go to no provider of Sylo's: nothing of theirs is then looked for or read. */
  readonly allowed: () => boolean;
  readonly reader: () => ((guard: SpendGuard) => ReminderRuleReader) | undefined;
  /** The person's standing instructions; undefined when they can't be read. */
  readonly standing: () => Promise<readonly { readonly text: string }[] | undefined>;
  /** The notes nearest in meaning to `looked`, without the private ones, the topics left out and those that hold a value taken out of Personal Info. */
  readonly near: (looked: string) => Promise<readonly Note[]>;
  /** Whether a note's words may be somebody else's. */
  readonly outside: (note: Note) => Promise<boolean>;
  /** Those of `rules` whose words the person may be told: none about a topic they leave out, private by its words, or holding a value they took out of Personal Info. */
  readonly kept: (rules: ReminderRule[]) => Promise<ReminderRule[]>;
  /** Told of a note of theirs whose words `work` is about to say: outside words in it mark the work, as a recall of it does. */
  readonly shown: (work: string, note: number) => Promise<void>;
  readonly log: Log;
  readonly now: () => number;
}

/** How long one reading of the lines serves the work that asked for it. */
export const RULES_READ_MS = 60_000;

/** What the person has told their Sylo that may bear on when a reminder fires, read for the work that sets one. Held by the account's object. */
export class ReminderRules {
  readonly #host: ReminderRulesHost;
  #last: { readonly work: string; readonly at: number; readonly read: Promise<ReadRules | undefined> } | undefined;

  constructor(host: ReminderRulesHost) {
    this.#host = host;
  }

  /** What `withReminderRules` and `remindersAgainst` need for `work`; undefined where the mode says none. Each reading is booked to `guard`. */
  parts(work: string, guard: SpendGuard): ReminderRuleParts | undefined {
    const host = this.#host;
    if (!host.on()) {
      return undefined;
    }
    return {
      read: () => this.#read(work, guard),
      told: async (rule) => {
        if (rule.note !== undefined) {
          await host.shown(work, rule.note);
        }
        host.log("reminder.against", { note: rule.note !== undefined });
      },
    };
  }

  /** The lines read are dropped: with the keys, and when a note or an instruction changes. */
  forget(): void {
    this.#last = undefined;
  }

  /** Once a minute at most for one work, so a message that sets several reminders waits on one reading. */
  #read(work: string, guard: SpendGuard): Promise<ReadRules | undefined> {
    const now = this.#host.now();
    const last = this.#last;
    if (last?.work === work && now - last.at < RULES_READ_MS) {
      return last.read;
    }
    const read = this.#readNow(guard);
    this.#last = { work, at: now, read };
    return read;
  }

  async #readNow(guard: SpendGuard): Promise<ReadRules | undefined> {
    const host = this.#host;
    const reader = host.allowed() ? host.reader()?.(guard) : undefined;
    if (reader === undefined) {
      return undefined;
    }
    const [standing, notes] = await Promise.all([host.standing(), host.near(REMINDER_RULES_LOOKED_FOR)]);
    const found = (await Promise.all(notes.map((note) => ruleOfNote(note, host.outside)))).filter((rule) => rule !== undefined);
    const lines = [...(standing ?? []).map((row) => ({ text: row.text })), ...(await host.kept(found))];
    return await readRules(lines, reader, AbortSignal.timeout(REMINDER_CHECK_MS));
  }
}

/** The most code points of a line that are said back, with the mark of a line cut: a note's 2000 would push the reminder's id, said last, out of its answer's room. */
export const MAX_RULE_POINTS = 200;
/** How long a reply waits for the check, whatever it sets. */
export const REMINDER_CHECK_MS = 3_000;

function clipped(text: string): string {
  const points = Array.from(text.replaceAll(/\s+/gu, " ").trim());
  return points.length <= MAX_RULE_POINTS ? points.join("") : `${points.slice(0, MAX_RULE_POINTS - 1).join("")}…`;
}

/** The line each of `drafts` goes against, as it is said; undefined for none, and for them all where the check failed or took too long. Never throws. */
export async function remindersAgainst(drafts: readonly ReminderDraft[], parts: ReminderRuleParts): Promise<readonly (string | undefined)[]> {
  const none = drafts.map(() => undefined);
  const signal = AbortSignal.timeout(parts.ms ?? REMINDER_CHECK_MS);
  const late = new Promise<undefined>((done) => signal.addEventListener("abort", () => done(undefined), { once: true }));
  const found = async (): Promise<readonly (string | undefined)[]> => {
    const read = await parts.read();
    const said = drafts.map((draft) => {
      const at = read === undefined ? undefined : lineAgainst(read.hours, fireTimes(draft));
      return at === undefined ? undefined : read?.lines[at];
    });
    for (const rule of new Set(said)) {
      // Past the wait nothing is said, so nothing is marked or told as said.
      if (rule !== undefined && !signal.aborted) {
        await parts.told?.(rule);
      }
    }
    return said.map((rule) => (rule === undefined ? undefined : clipped(rule.text)));
  };
  return (await Promise.race([found().catch(() => undefined), late])) ?? none;
}

/** `book` whose answer to a reminder set, or moved, also holds the line of the person's it goes against (`against`). */
export function withReminderRules(book: ReminderBook, parts: ReminderRuleParts): ReminderBook {
  const changeOf = book.change?.bind(book);
  const withLine = async <T extends object>(answer: T, draft: ReminderDraft): Promise<T & { readonly against?: string }> => {
    const [against] = await remindersAgainst([draft], parts);
    return against === undefined ? answer : { ...answer, against };
  };
  return {
    ...book,
    ...(changeOf === undefined
      ? {}
      : {
          change: async (id, draft) => {
            const lines = await book.list();
            const was = lines === "unavailable" ? undefined : lines.find((line) => line.id === id);
            const changed = await changeOf(id, draft);
            // New words alone move nothing.
            const moved = was === undefined || firesText(was) !== firesText(draft);
            return changed.ok && changed.already !== true && moved ? await withLine(changed, draft) : changed;
          },
        }),
    add: async (draft) => {
      const added = await book.add(draft);
      return added.ok && added.already !== true ? await withLine(added, draft) : added;
    },
  };
}
