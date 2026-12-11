// The person's brief as the object changes it: one way in for the screen's frames, which write as the person, and one for your Sylo's
// commands, which write as your Sylo and nothing else. Each change of your Sylo's waits its
// turn among everything else that changes the person's notes or their setting for what is kept, and its own lines are held to that
// setting as its notes are, read in the step that writes: no new line while "Remember new things" is off, no line or change whose words
// hold a left-out topic, and nothing at all while the setting can't be read. The person's own lines are theirs to write whatever it says.
// Lines already kept stay, and are still read. Nothing here keeps a word of a line: the store does, sealed.
import type { BriefAuthor, BriefChange, BriefRead, BriefSection, BriefStore } from "@sylo/loop/brief";
import type { KeepingRead } from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { type Log, logEvent } from "./log.ts";

/** Why the setting keeps your Sylo from writing a line: a fixed word, nothing of the line or of a topic. */
export const briefKeptOut = ["remember_off", "left_out", "keeping_unreadable"] as const;
export type BriefKeptOut = (typeof briefKeptOut)[number];

/** What became of a change: the store's answer, or that the setting kept your Sylo's line out and nothing was written. */
export type BriefWrite = BriefChange | { readonly outcome: "kept_out"; readonly code: BriefKeptOut };

export interface BriefHost {
  readonly brief: BriefStore;
  /** The setting for what is kept, as it is when asked: read in the step that writes. */
  readonly keeping: () => Promise<KeepingRead>;
  /**
   * Runs `task` as one step among everything else that changes the notes or the setting, so what it checks still holds as it writes: for
   * your Sylo's way in, whose callers run beside the frames.
   */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The brief changed: USER.md is made again, and the outbox goes. */
  readonly changed: () => void;
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
}

/**
 * Why the setting keeps your Sylo from writing `text`, if it does: it can't be read; a new line while remembering is off; or words that
 * match a left-out topic. A change of a line already kept is no new line, so remembering off doesn't stop one.
 */
function keptOut(read: KeepingRead, text: string, isNew: boolean): BriefKeptOut | undefined {
  if (read.state === "unavailable") {
    return "keeping_unreadable";
  }
  if (read.state === "default") {
    return undefined;
  }
  if (isNew && !read.keeping.remember) {
    return "remember_off";
  }
  return leftOutBy(read.keeping.leaveOut, [text]) ? "left_out" : undefined;
}

/**
 * The person's changes, from a device's frame: their own words, which are pinned (your Sylo can't change or remove them) and never held to
 * the setting. Each is one step in the order frames are handled in, which a frame handler already runs in: so this writer is for frames
 * alone, never for anything your Sylo runs.
 */
export interface PersonBriefWriter {
  /** Adds the person's line at the end of `section`. */
  add(section: BriefSection, text: string, at: number): Promise<BriefWrite>;
  /** Changes a line's words at the version the person saw: the line is theirs from then on. */
  edit(id: number, expectedVersion: number, text: string, at: number): Promise<BriefWrite>;
  /** Removes a line at the version the person saw, leaving its tombstone. */
  remove(id: number, expectedVersion: number, at: number): Promise<BriefWrite>;
  /** Starts an unreadable brief over at the version the person was told: theirs alone to do. */
  mend(expectedVersion: number, at: number): Promise<BriefWrite>;
}

/**
 * Your Sylo's changes, from its commands, which run beside the frames: each waits its turn as one step among everything that changes the
 * notes or the setting, and its words are held to the setting read in that step. It writes as your Sylo and nothing else: it has no way to
 * write as the person, so no command can pin its own words or have them read as the person's, and it can't start the brief over.
 */
export interface SyloBriefWriter {
  /** Adds your Sylo's line at the end of `section`, held to the setting. */
  add(section: BriefSection, text: string, at: number): Promise<BriefWrite>;
  /** Changes one of your Sylo's lines at the version it saw, its new words held to the setting; a line of the person's answers `pinned`. */
  edit(id: number, expectedVersion: number, text: string, at: number): Promise<BriefWrite>;
  /** Removes one of your Sylo's lines at the version it saw; a line of the person's answers `pinned`. Never stopped by the setting. */
  remove(id: number, expectedVersion: number, at: number): Promise<BriefWrite>;
}

/**
 * The person's standing instructions, written from their own typed or dictated words by code in the settle step and in own-acts, never by a model's command: the line is the
 * person's (`you`), so your Sylo's way in can neither change nor remove it. Serialized as your Sylo's way is, and never held to "Remember new things" or a left-out topic:
 * it is an instruction they just gave, not something noticed. The `instruction` section alone.
 */
export interface SpokenBriefWriter {
  add(text: string, at: number): Promise<BriefWrite>;
  edit(id: number, expectedVersion: number, text: string, at: number): Promise<BriefWrite>;
  remove(id: number, expectedVersion: number, at: number): Promise<BriefWrite>;
}

/**
 * The desk: one way in for each writer, so who wrote a line is set by the way in and never taken from a caller. `person()` is for a device's
 * frames, in their order; `sylo()` is for your Sylo's commands, beside them.
 */
export class BriefDesk {
  readonly #host: BriefHost;
  readonly #log: Log;
  readonly #person: PersonBriefWriter;
  readonly #sylo: SyloBriefWriter;
  readonly #spoken: SpokenBriefWriter;

  constructor(host: BriefHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    const { brief, serialize } = host;
    this.#person = Object.freeze<PersonBriefWriter>({
      add: (section, text, at) => this.#write("add", "you", { text, isNew: true }, () => brief.add(section, text, "you", at)),
      edit: (id, expectedVersion, text, at) => this.#write("edit", "you", { text, isNew: false }, () => brief.edit(id, expectedVersion, text, "you", at)),
      remove: (id, expectedVersion, at) => this.#write("remove", "you", undefined, () => brief.remove(id, expectedVersion, "you", at)),
      mend: (expectedVersion, at) => this.#write("mend", "you", undefined, () => brief.mend(expectedVersion, at)),
    });
    this.#spoken = Object.freeze<SpokenBriefWriter>({
      add: (text, at) => serialize(() => this.#write("add", "you", { text, isNew: true }, () => brief.add("instruction", text, "you", at))),
      edit: (id, expectedVersion, text, at) =>
        serialize(() =>
          this.#write("edit", "you", { text, isNew: false }, async () =>
            (await this.#isInstruction(id)) ? await brief.edit(id, expectedVersion, text, "you", at) : { outcome: "gone" },
          ),
        ),
      remove: (id, expectedVersion, at) =>
        serialize(() =>
          this.#write("remove", "you", undefined, async () =>
            (await this.#isInstruction(id)) ? await brief.remove(id, expectedVersion, "you", at) : { outcome: "gone" },
          ),
        ),
    });
    this.#sylo = Object.freeze<SyloBriefWriter>({
      add: (section, text, at) => serialize(() => this.#write("add", "sylo", { text, isNew: true }, () => brief.add(section, text, "sylo", at))),
      edit: (id, expectedVersion, text, at) =>
        serialize(() => this.#write("edit", "sylo", { text, isNew: false }, () => brief.edit(id, expectedVersion, text, "sylo", at))),
      remove: (id, expectedVersion, at) => serialize(() => this.#write("remove", "sylo", undefined, () => brief.remove(id, expectedVersion, "sylo", at))),
    });
  }

  /** The way in for a standing instruction the person gave in their own words (`SpokenBriefWriter`): code's alone, in the settle step and own-acts. */
  spoken(): SpokenBriefWriter {
    return this.#spoken;
  }

  /** The brief as it is kept now. */
  read(): Promise<BriefRead> {
    return this.#host.brief.get();
  }

  /** The person's way in, for a device's frames. */
  person(): PersonBriefWriter {
    return this.#person;
  }

  /** Your Sylo's way in, for its commands. */
  sylo(): SyloBriefWriter {
    return this.#sylo;
  }

  /** Whether line `id` is one of the `instruction` section: the person's other lines are not this way's to change. */
  async #isInstruction(id: number): Promise<boolean> {
    const read = await this.#host.brief.get();
    return read.state === "set" && read.brief.entries.some((entry) => entry.id === id && entry.section === "instruction");
  }

  /** The setting is read here, in the step that writes, for your Sylo's words; the person's are never held to it. */
  async #write(
    op: "add" | "edit" | "remove" | "mend",
    by: BriefAuthor,
    words: { readonly text: string; readonly isNew: boolean } | undefined,
    change: () => Promise<BriefChange>,
  ): Promise<BriefWrite> {
    const code = by === "sylo" && words !== undefined ? keptOut(await this.#host.keeping(), words.text, words.isNew) : undefined;
    const written: BriefWrite = code === undefined ? await change() : { outcome: "kept_out", code };
    this.#log("brief.change", { op, by, outcome: written.outcome, ...(written.outcome === "kept_out" ? { code: written.code } : {}) });
    if (written.outcome === "done") {
      this.#host.changed();
    }
    return written;
  }
}
