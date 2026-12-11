// What a look routine's run read, as code recorded it from the run's own tool steps: for each mail, note, to-do, reminder and event a read returned, its id,
// its sender and conversation when it is a mail, and its words. A routine's entries cite these ids (`Entry.src`) and code decides what is news from the
// sources, so nothing here is ever read from what the model wrote or from the text a command printed: a read hands over what it returned, typed.
//
// Two seams carry it, the narrowest each read has. A mail or calendar read tells the context's `seen` (the handler, after the provider's answer was read and
// before any word of it is written for the model). A note, to-do or reminder read goes through the stores the context holds, which `wrap` puts a recorder
// round, so what each returned is what is recorded. The same recorder serves the edge's run and the live eval.

import { CommandError } from "@sylo/cli/command";
import type { Note, ReadSeen, SyloContext, TodoBook } from "@sylo/cli/context";
import { addressOf, idOf } from "./day-plan.ts";

export type SourceKind = ReadSeen["kind"] | "note" | "todo" | "reminder";

/** One thing a run read. */
export interface Source {
  readonly id: string;
  readonly kind: SourceKind;
  /** A mail's sender as the provider names it (`Name <a@b.c>`), and its conversation. */
  readonly from?: string;
  /** A mail's conversation; an event's title, which ties the same event on another day. */
  readonly thread?: string;
  /** When a mail came in (the provider's date), when it says; a note's, when its words last changed (or it was kept). */
  readonly at?: number;
  /** The subject or title and the words under it, as far as the reads had them. */
  readonly text: string;
  /** A note's own text, without the topic `text` leads with: what the lab mode's content print is made of (`printOf`), so a topic filed again is no change. */
  readonly body?: string;
  /** True for a sensitive note the store let this run read (`readsSensitive`): code never adds it to a message on its own (`mustInclude`). */
  readonly sensitive?: true;
  /** True for a to-do or reminder the person's own turn saved whose card ("Added to Tasks", "Reminder set") they have already seen in the thread: code never tells it again (`mustInclude`). */
  readonly carded?: true;
  /** True for a note kept as history, behind the one that replaced it (the note's `faded` or `replacedBy`): a routine never tells it (the gate's `own` hold). */
  readonly faded?: true;
}

/** What `composeLook` asks of the recorder: the source with this id, if the run read one. */
export interface Reads {
  /** The source with this id; for a mail conversation's id, the newest mail of it the run read. */
  get(id: string): Source | undefined;
  /** Every source the run read, for the words a field with no source of its own may name. */
  all(): readonly Source[];
}

/** The most sources one run keeps, and the longest text of one: past them a read is not recorded, so what cites it is dropped. */
export const READS_MOST = 300;
export const SOURCE_CHARS = 6000;
/** How much of a read's text is cleaned at all: a mail body of megabytes is cut here first, so the work is bounded by this and not by the mail. */
const RAW_CHARS = SOURCE_CHARS * 4;

const clip = (text: string, max: number): string => Array.from(text).slice(0, max).join("");

/**
 * What a look run is told when mail or a calendar is not connected: the person's setup is onboarding's business (the Connect card in the chat), never a line of a
 * routine, so the read says there is nothing to read and to leave it out. The command's own hint, which tells a chat to say so and offer the card, is not given.
 */
export const LOOK_NOT_CONNECTED = "Nothing to read there; leave it out of the message.";

/** The refusal of a read with no account connected, with a look run's words in place of the chat's; any other error as it was. */
function leftOut(error: unknown): unknown {
  if (!(error instanceof CommandError) || error.error.code !== "not_connected" || error.error.hint !== undefined) {
    return error;
  }
  // the command's own words ("Their calendar isn't connected...") are echoed into the message by a model that reads them, so they go with the hint
  return new CommandError({ ...error.error, message: "There is nothing to read there.", hint: LOOK_NOT_CONNECTED });
}

/** A hook table for a store: the members of `hooks` stand in for the target's, everything else is the target's own, called on it. */
function watching<T extends object>(target: T, hooks: Partial<Record<keyof T, unknown>>): T {
  return new Proxy(target, {
    get(on, prop) {
      if (Object.hasOwn(hooks, prop)) {
        return (hooks as Record<PropertyKey, unknown>)[prop];
      }
      const member: unknown = Reflect.get(on, prop, on);
      return typeof member === "function" ? member.bind(on) : member;
    },
  });
}

/** `2026-11-12 15:00` on the clock of `zone` (an unknown zone reads as UTC): a reminder's time as a source's words, so a date and a time in it are read as one. */
function whenOf(at: number, zone: string): string {
  const read = (timeZone: string): string => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
    const value = (type: string): string => parts.find((part) => part.type === type)?.value ?? "";
    return `${value("year")}-${value("month")}-${value("day")} ${value("hour")}:${value("minute")}`;
  };
  try {
    return read(zone);
  } catch {
    return read("UTC");
  }
}

/** A reminder as a source's words: its title and the time it fires, so a date and a time in them are read as one. The host loads the person's own changes with the same words a read gives. */
export function reminderWords(title: string, at: number | undefined, zone: string): string {
  return `${title}. ${at === undefined ? "" : whenOf(at, zone)}`;
}

/** A note as a source's words: its topic and its text, and its text alone as the body (what the content print is made of). */
export function noteWords(note: Pick<Note, "topic" | "text">): { readonly text: string; readonly body: string } {
  return { text: note.topic === undefined ? note.text : `${note.topic}: ${note.text}`, body: note.text };
}

/** The rows of the to-do list a run read: an item is a to-do, a reminder row a reminder with its time, and a first step the app suggested (no id printed) nothing. */
function seeRows(rows: Exclude<Awaited<ReturnType<TodoBook["toDo"]>>, "unavailable">["rows"], see: LookReads["see"]): void {
  for (const row of rows) {
    if (row.kind === "item") {
      see({ kind: "todo", id: row.id, text: row.title });
    } else if (row.kind === "reminder") {
      see({ kind: "reminder", id: row.id, text: reminderWords(row.title, row.reminder?.at, row.reminder?.zone ?? "UTC") });
    }
  }
}

/** The optional fields a read carries that the source `was` does not already hold. */
function optional(
  read: {
    readonly from?: string;
    readonly thread?: string;
    readonly at?: number;
    readonly sensitive?: boolean;
    readonly carded?: boolean;
    readonly faded?: boolean;
  },
  was?: Source,
): Partial<Source> {
  return {
    ...(read.carded === true && was?.carded === undefined ? { carded: true as const } : {}),
    ...(read.faded === true && was?.faded === undefined ? { faded: true as const } : {}),
    ...(read.sensitive === true && was?.sensitive === undefined ? { sensitive: true as const } : {}),
    ...(read.from !== undefined && was?.from === undefined ? { from: read.from } : {}),
    ...(read.thread !== undefined && was?.thread === undefined ? { thread: read.thread } : {}),
    ...(read.at !== undefined && was?.at === undefined ? { at: read.at } : {}),
  };
}

/**
 * What the look run being served read, held in memory for one occurrence alone (it is the person's mail and notes in the clear): the same record for an occurrence
 * a slice or a restart carries on, a new one for another, and none once the occurrence has ended.
 */
export class OccurrenceReads {
  #held: { readonly key: string; readonly reads: LookReads } | undefined;

  /** The reads of the occurrence `key`: the held ones when they are its own, else a new record that replaces them. */
  of(key: string): LookReads {
    if (this.#held?.key !== key) {
      this.#held = { key, reads: new LookReads() };
    }
    return this.#held.reads;
  }

  /** The occurrence that read `reads` ended: nothing of what it read stays. Another occurrence's reads, and a run that read none (not a look), leave what is held alone. */
  end(reads: LookReads | undefined): void {
    if (reads !== undefined && this.#held?.reads === reads) {
      this.#held = undefined;
    }
  }

  /** Whether any reads are held. */
  get held(): boolean {
    return this.#held !== undefined;
  }
}

/** The recorder of one run. */
export class LookReads implements Reads {
  readonly #by = new Map<string, Source>();
  /** The newest mail read of each conversation, by the conversation's id, and whether every mail read in it came from one sender address (`undefined` for a mixed one). */
  readonly #newest = new Map<string, { readonly id: string; readonly address: string | undefined; readonly one: boolean }>();

  /**
   * The source with `id` (a note's number with or without its `#`), or else the newest mail the run read of the conversation `id` names, if it read one and every
   * mail it read in that conversation came from one sender address: a conversation id is a provider's guess from a subject or a Message-ID that anyone can send, so
   * a mail from a stranger in the same conversation must never stand for the sender's own.
   */
  get(id: string): Source | undefined {
    const wanted = idOf(id) ?? "";
    const found = this.#by.get(wanted);
    if (found !== undefined) {
      return found;
    }
    const newest = this.#newest.get(wanted);
    return newest === undefined || !newest.one ? undefined : this.#by.get(newest.id);
  }

  /** Every source read, in the order read. */
  all(): readonly Source[] {
    return [...this.#by.values()];
  }

  /** How many sources the run read. */
  get size(): number {
    return this.#by.size;
  }

  /** How many sources of each kind the run read, counts alone (a reminder counts with the to-dos): what a run that said little or nothing shows of whether it looked. */
  counts(): { readonly mail: number; readonly note: number; readonly todo: number; readonly event: number } {
    const count = { mail: 0, note: 0, todo: 0, event: 0 };
    for (const source of this.#by.values()) {
      count[source.kind === "reminder" ? "todo" : source.kind] += 1;
    }
    return count;
  }

  /** Makes mail `id` the conversation's newest when it came in at or after the one held (a mail with no date counts as the oldest, and the later read wins a tie). */
  #thread(id: string, read: { readonly kind: SourceKind; readonly from?: string; readonly thread?: string; readonly at?: number }): void {
    const thread = idOf(read.thread ?? "");
    if (read.kind !== "mail" || thread === undefined) {
      return;
    }
    const address = addressOf(read.from);
    const held = this.#newest.get(thread);
    if (held === undefined) {
      this.#newest.set(thread, { id, address, one: address !== undefined });
      return;
    }
    const one = held.one && address === held.address;
    const newer = (read.at ?? 0) >= (this.#by.get(held.id)?.at ?? 0);
    this.#newest.set(thread, { id: newer ? id : held.id, address: newer ? address : held.address, one });
  }

  /**
   * Notes a read. The same id read again keeps what it had and takes the longer words (a mail searched, then read whole); a read past `READS_MOST` is not kept.
   * An id of another kind keeps the first, so a to-do and a note never swap places.
   */
  see = (read: {
    readonly kind: SourceKind;
    readonly id: string | number;
    readonly from?: string;
    readonly thread?: string;
    readonly at?: number;
    readonly sensitive?: boolean;
    readonly carded?: boolean;
    readonly faded?: boolean;
    readonly text: string;
    readonly body?: string;
  }): void => {
    const id = idOf(read.id);
    if (id === undefined) {
      return;
    }
    const clean = (raw: string): string => clip(raw.slice(0, RAW_CHARS).replaceAll(/\s+/gu, " ").trim(), SOURCE_CHARS);
    const text = clean(read.text);
    const body = read.body === undefined ? {} : { body: clean(read.body) };
    const was = this.#by.get(id);
    if (was === undefined) {
      if (this.#by.size < READS_MOST) {
        this.#by.set(id, { id, kind: read.kind, ...optional(read), text, ...body });
        this.#thread(id, read);
      }
      return;
    }
    if (was.kind === read.kind) {
      const longer = text.length > was.text.length;
      this.#by.set(id, { ...was, ...optional(read, was), text: longer ? text : was.text, ...(longer ? body : {}) });
    }
  };

  /**
   * The context with this recorder round what a look reads: `seen` for mail and events, and the notes, the search by meaning, the to-do list and the reminders,
   * each of which records what it returned and answers it unchanged. A sensitive note is recorded only where the store says this work may read it.
   */
  wrap(ctx: SyloContext): SyloContext {
    const see = this.see;
    const { notes } = ctx.store;
    const seeNotes = (found: readonly Note[]): readonly Note[] => {
      for (const note of found) {
        if (note.sensitive !== true || notes.readsSensitive === true) {
          see({
            kind: "note",
            id: note.id,
            at: note.changed ?? note.at,
            ...noteWords(note),
            sensitive: note.sensitive === true,
            faded: note.faded === true || note.replacedBy !== undefined,
          });
        }
      }
      return found;
    };
    const { memory, todos, reminders, connectors } = ctx;
    return {
      ...ctx,
      seen: see,
      // the host's connectors are a frozen object of closures, which a Proxy may not answer with other functions: a copy with its one read replaced
      connectors: {
        ...connectors,
        connection: async (wanted: Parameters<typeof connectors.connection>[0], signal: AbortSignal) => {
          try {
            return await connectors.connection(wanted, signal);
          } catch (error) {
            throw leftOut(error);
          }
        },
      },
      store: {
        ...ctx.store,
        notes: watching(notes, {
          list: async (page: Parameters<typeof notes.list>[0]) => seeNotes(await notes.list(page)),
          search: async (query: string, limit: number) => seeNotes(await notes.search(query, limit)),
        }),
      },
      ...(memory === undefined
        ? {}
        : {
            memory: watching(memory, {
              search: async (input: Parameters<typeof memory.search>[0], signal: AbortSignal) => {
                const found = await memory.search(input, signal);
                seeNotes(found.notes);
                return found;
              },
            }),
          }),
      ...(todos === undefined
        ? {}
        : {
            todos: watching(todos, {
              toDo: async (lines: Parameters<typeof todos.toDo>[0]) => {
                const read = await todos.toDo(lines);
                if (read !== "unavailable") {
                  seeRows(read.rows, see);
                }
                return read;
              },
            }),
          }),
      ...(reminders === undefined
        ? {}
        : {
            reminders: watching(reminders, {
              list: async () => {
                const read = await reminders.list();
                if (read !== "unavailable") {
                  for (const line of read) {
                    see({ kind: "reminder", id: line.id, text: reminderWords(line.text, line.at, line.zone) });
                  }
                }
                return read;
              },
              fired: async () => {
                const read = (await reminders.fired?.()) ?? [];
                if (read !== "unavailable") {
                  for (const line of read) {
                    see({ kind: "reminder", id: line.id, text: reminderWords(line.text, line.at, line.zone) });
                  }
                }
                return read;
              },
            }),
          }),
    };
  }
}
