/**
 * The person's messages in the live chat that wait for their own pictures and files, and the messages written after them in the same chat, in the order they
 * were written. A message takes its chips off the composer at the tap (./attachments/staging.ts `detach`), so the field and the "+" are free at once and any
 * number of messages can follow; it is drawn at once as a message on its way, its pictures from the bytes the person chose, and goes when its own chips are up.
 *
 * What keeps the order: your Sylo commits the person's messages in the order they arrive (client protocol, rule 20), so a message handed to the connection
 * before an earlier one whose pictures are still going up would stand before it in the thread and in what the turn reads. A message waits here only while
 * an earlier one of its chat is still uploading; with nothing ahead of it, it goes at once, as it always did. A message whose upload failed holds nothing:
 * it says "Not sent", keeps its words and pictures, and Try again puts the failed ones up again and sends it whole.
 *
 *   const line = new SendLine(ports);
 *   line.add(message, uploading);   // drawn at once (`inChat`), and sent as soon as nothing ahead of it waits and its chips are up
 *   line.retry(rowId);              // a failed one: its failed chips go up again
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";

import type { Chip, Uploading } from "./attachments/staging";

/** A message as the line holds it: what the chat needs to send it, and where it stands. */
export type LineMessage = {
  /** The id it goes under (client protocol, rule 18): its row is `p:` and this, the row the chat draws for it once it has it. */
  readonly clientMessageId: string;
  /** The chat it was written in: null for the main chat. */
  readonly thread: string | null;
  readonly text: string;
  readonly at: number;
};

/** A message on the line, as the transcript draws it. */
export type LineRow = {
  readonly id: string;
  readonly thread: string | null;
  readonly text: string;
  readonly at: number;
  readonly attachments: readonly AttachmentRef[];
  readonly delivery: "sending" | "not_sent";
};

export type SendLinePorts<M extends LineMessage> = {
  /** Hands a message to the chat with the ids of its attachments that are up, in chip order; false when no chat can take it now (it stays first in its chat's line). */
  send(message: M, ids: readonly string[]): boolean;
  /** The chips of a message, each with the reference it is drawn under until it is up: where the row's pictures are drawn from. */
  draw(chips: readonly (Chip & { readonly ref: AttachmentRef })[]): void;
};

type Entry<M extends LineMessage> = {
  readonly message: M;
  /** Its place in the order the person sent, counted at the tap: two messages sent in the same millisecond still have one order. */
  readonly place: number;
  /** Its chips, by their own key, in chip order: what the row draws, and the order the ids go in. */
  readonly order: readonly string[];
  chips: ReadonlyMap<string, Chip>;
  /** The attachments of its chips that are up, by id. */
  up: ReadonlyMap<string, AttachmentRef>;
  /** The chips' uploads of its latest try; undefined for words alone. */
  uploading: Uploading | undefined;
  state: "uploading" | "ready" | "failed";
};

export const lineRowId = (clientMessageId: string): string => `p:${clientMessageId}`;

/** What a chip is drawn under until your Sylo has kept it: the id it goes up as (the reference it gets has the same), and what the picker said of it. */
export function drawnRef(chip: Chip): AttachmentRef {
  if (chip.ref !== undefined) return chip.ref;
  const sized = chip.kind === "image" && chip.w !== undefined && chip.h !== undefined ? { w: chip.w, h: chip.h } : {};
  return { id: chip.attach, kind: chip.kind, name: chip.name, mime: chip.mime, size: chip.size, ...sized };
}

export class SendLine<M extends LineMessage> {
  readonly #ports: SendLinePorts<M>;
  #entries: readonly Entry<M>[] = [];
  #rows: readonly LineRow[] = [];
  readonly #listeners = new Set<() => void>();
  #pumping = false;
  #again = false;
  /** The place the next message sent takes (`Entry.place`). */
  #placed = 0;

  constructor(ports: SendLinePorts<M>) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** What stands in the chat `thread`, oldest first. */
  inChat(thread: string | null): readonly LineRow[] {
    return this.#rows.filter((row) => row.thread === thread);
  }

  /** Whether any message is still going up or waiting behind one. */
  get busy(): boolean {
    return this.#entries.some((entry) => entry.state !== "failed");
  }

  /** The person sent `message`, with the chips it took off the composer still going up (`uploading`) or none: it goes now if nothing waits ahead of it in its chat. */
  add(message: M, uploading?: Uploading): void {
    const chips = uploading?.chips ?? [];
    this.#placed += 1;
    const entry: Entry<M> = {
      message,
      place: this.#placed,
      order: chips.map((chip) => chip.id),
      chips: new Map(chips.map((chip) => [chip.id, chip])),
      up: new Map(),
      uploading: undefined,
      state: "ready",
    };
    this.#entries = [...this.#entries, entry];
    if (uploading !== undefined) this.#watch(entry, uploading);
    this.#pump();
    this.#changed();
  }

  /** Try again on a message whose upload failed: its failed chips go up again from their first part, and it goes once they are up. False when the row is none of the line's. */
  retry(rowId: string): boolean {
    const entry = this.#entries.find((each) => lineRowId(each.message.clientMessageId) === rowId);
    if (entry === undefined || entry.state !== "failed") return false;
    const again = entry.uploading?.retryFailed();
    if (again === undefined) return false;
    entry.chips = new Map([...entry.chips, ...again.chips.map((chip): [string, Chip] => [chip.id, chip])]);
    this.#watch(entry, again);
    this.#changed();
    return true;
  }

  /** Delete on a message whose upload failed: it leaves the chat, and its chips held for Try again are let go. False when the row is none of the line's. */
  dismiss(rowId: string): boolean {
    const entry = this.#entries.find((each) => lineRowId(each.message.clientMessageId) === rowId);
    if (entry === undefined || entry.state !== "failed") return false;
    this.#entries = this.#entries.filter((each) => each !== entry);
    entry.uploading?.release();
    this.#changed();
    return true;
  }

  /** The chat may take what it could not before (it linked, or its connection opened): the first ready message of each chat goes, and those behind it. */
  poke(): void {
    const before = this.#entries;
    this.#pump();
    if (this.#entries !== before) this.#changed();
  }

  /** Lets go of everything: the chat is another person's, or gone. */
  reset(): void {
    if (this.#entries.length === 0) return;
    this.#entries = [];
    this.#changed();
  }

  #watch(entry: Entry<M>, uploading: Uploading): void {
    entry.uploading = uploading;
    this.#ports.draw(uploading.chips.map((chip) => ({ ...chip, ref: drawnRef(chip) })));
    const take = (refs: readonly AttachmentRef[]) => {
      entry.up = new Map([...entry.up, ...refs.map((ref): [string, AttachmentRef] => [ref.id, ref])]);
    };
    // chips that were up at the tap need no wait: a message whose chips are all up goes in the same call as the tap
    if (uploading.refs().length === uploading.chips.length) {
      take(uploading.refs());
      entry.state = "ready";
      return;
    }
    entry.state = "uploading";
    void uploading.settled.then(({ refs, failed }) => {
      // a later try, or a message let go, is no longer this bundle's to settle
      if (entry.uploading !== uploading || !this.#entries.includes(entry)) return;
      take(refs);
      entry.state = failed > 0 ? "failed" : "ready";
      this.#pump();
      this.#changed();
    });
  }

  /** In each chat, from its oldest: a message still uploading holds the ones after it; a failed one holds nothing; a ready one goes. */
  #pump(): void {
    // a send changes the chat, which may poke the line again from inside it: that pass runs once this one is over, so nothing goes twice
    if (this.#pumping) {
      this.#again = true;
      return;
    }
    this.#pumping = true;
    try {
      do {
        this.#again = false;
        const held = new Set<string | null>();
        for (const entry of [...this.#entries]) {
          const thread = entry.message.thread;
          if (held.has(thread) || entry.state === "failed") continue;
          if (entry.state === "uploading") {
            held.add(thread);
            continue;
          }
          this.#entries = this.#entries.filter((each) => each !== entry);
          if (!this.#ports.send(entry.message, this.#ids(entry))) {
            this.#entries = this.#putBack(entry);
            held.add(thread);
          }
        }
      } while (this.#again);
    } finally {
      this.#pumping = false;
    }
  }

  /** The ids of a message's attachments that are up, in the order of its chips (never the order they landed in). */
  #ids(entry: Entry<M>): string[] {
    return entry.order.flatMap((chipId) => {
      const chip = entry.chips.get(chipId);
      return chip !== undefined && entry.up.has(chip.attach) ? [chip.attach] : [];
    });
  }

  /** The entries with `entry` back where it stood among them, by its place in the order sent. */
  #putBack(entry: Entry<M>): readonly Entry<M>[] {
    const after = this.#entries.findIndex((each) => each.place > entry.place);
    return after < 0 ? [...this.#entries, entry] : [...this.#entries.slice(0, after), entry, ...this.#entries.slice(after)];
  }

  #changed(): void {
    this.#rows = this.#entries.map((entry): LineRow => {
      const attachments = entry.order.flatMap((chipId) => {
        const chip = entry.chips.get(chipId);
        return chip === undefined ? [] : [entry.up.get(chip.attach) ?? drawnRef(chip)];
      });
      return {
        id: lineRowId(entry.message.clientMessageId),
        thread: entry.message.thread,
        text: entry.message.text,
        at: entry.message.at,
        attachments,
        delivery: entry.state === "failed" ? "not_sent" : "sending",
      };
    });
    for (const listener of [...this.#listeners]) listener();
  }
}
