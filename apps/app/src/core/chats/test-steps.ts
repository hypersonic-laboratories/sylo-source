// For tests only: a vector case of what a device decides about a chat, and its run through the app's engine. The inputs are what the case's file holds, with
// bytes as bytes; what the engine is given stands in `steps`, in the order it came.
import type { ChatRunPlace, KnownLine, SyloCrypto } from "@sylo/crypto";
import type { TalkNumber } from "../people/talk-keys.ts";
import type { ChatLines, ChatPair } from "./chat-log.ts";
import { cutFor } from "./cut-for.ts";
import { HeldChat } from "./held-chat.ts";
import { maySeal } from "./may-seal.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { asRow, b64u, openerOf, type Row, type Secret } from "./test-world.ts";

/** A line as a case writes it: the parts of a `KnownLine` that are there, without its account. */
export interface LineSaid {
  readonly id: Uint8Array;
  readonly statement?: { readonly n: number; readonly id: Uint8Array };
  readonly line?: readonly Uint8Array[];
}

export interface LinesSaid {
  readonly own: readonly LineSaid[];
  readonly rotations: number;
  readonly pins: readonly LineSaid[];
}

/** One thing a device was given: entries of the log from number `n` on, newer messages, older ones, lines it knows now, or where the chat stands. */
export type Step =
  | { readonly log: { readonly n: number; readonly entries: readonly Uint8Array[] } }
  | { readonly newer: readonly Row[] }
  | { readonly older: readonly Row[] }
  | { readonly lines: LinesSaid }
  | { readonly now: { readonly newest: ChatRunPlace; readonly log: { readonly n: number; readonly id: Uint8Array }; readonly gone: boolean } };

export interface Device {
  readonly chat: string;
  readonly me: Uint8Array;
  readonly other: Uint8Array;
  readonly lines: LinesSaid;
  readonly secrets: readonly Secret[];
  readonly steps: readonly Step[];
}

export interface PageInputs extends Device {
  readonly spans?: readonly (readonly [number, number])[];
}

export interface CutInputs extends Device {
  readonly card: TalkNumber;
  readonly behind?: boolean;
}

export interface SealInputs extends Device {
  /** The newest set given, with its maker's card, and whether `open_key_set` opens it. */
  readonly set: Uint8Array;
  readonly by: Uint8Array;
  readonly opens: boolean;
  /** The newest epoch this device knew, and the newest card of each person's record, where it checked one. */
  readonly epoch: number;
  readonly records: { readonly mine?: TalkNumber; readonly other?: TalkNumber };
}

export const linesOf = (pair: ChatPair, { own, rotations, pins }: LinesSaid): ChatLines => {
  const known =
    (account: Uint8Array) =>
    ({ id, statement, line }: LineSaid): KnownLine => ({ account, id, statement: statement ?? null, ...(line === undefined ? {} : { line }) });
  return { own: own.map(known(pair.me)), rotations, pins: pins.map(known(pair.other)) };
};

/** Gives a device's chat one step. */
async function giveStep(core: SyloCrypto, device: Device, held: HeldChat, step: Step): Promise<void> {
  const opener = openerOf(core, device.chat, device.secrets);
  if ("log" in step) {
    await held.takeEntries(step.log.n, step.log.entries.map(b64u), opener);
  } else if ("newer" in step) {
    await held.takeNewer(step.newer.map(asRow), opener);
  } else if ("older" in step) {
    await held.takeOlder(step.older.map(asRow), opener);
  } else if ("lines" in step) {
    await held.takeLines(linesOf(held.pair, step.lines));
  } else {
    const { newest, log, gone } = step.now;
    await held.takeNow({ newest: { seq: newest.seq, run: b64u(newest.run) }, log: { n: log.n, id: b64u(log.id) }, gone, removals: { n: 0 } });
  }
}

/** What a device holds after a case's steps. With `restarts` it stops after each one and goes on from its store. */
export async function heldAfter(core: SyloCrypto, device: Device, restarts: boolean): Promise<HeldChat> {
  const pair = { chat: device.chat, me: device.me, other: device.other };
  const shelf = new MemoryShelf();
  const begin = (lines: ChatLines): Promise<HeldChat> => HeldChat.open(core, pair, storeOn(shelf).place(pair.chat), lines);
  let held = await begin(linesOf(pair, device.lines));
  for (const step of device.steps) {
    await giveStep(core, device, held, step);
    held = restarts ? await begin(held.lines) : held;
  }
  return held;
}

/** `check_page`: what stands for each message, and what the device holds. What is so of few messages is there only where it is. */
export async function runPage(core: SyloCrypto, inputs: PageInputs, restarts: boolean): Promise<unknown> {
  const held = await heldAfter(core, inputs, restarts);
  const seqs = Array.from({ length: held.newest.seq - held.low + 1 }, (_, at) => held.low + at);
  const messages = seqs.map((seq) => {
    const shown = held.shown(seq, inputs.spans);
    const marks = Object.entries(shown).filter(([name, value]) => name !== "words" && name !== "reply" && value !== false);
    return { seq, ...Object.fromEntries(marks) };
  });
  return { messages, newest: { seq: held.newest.seq, run: held.newest.run }, log: held.log?.n ?? 0, stand: held.stand };
}

/** `cut_for`. */
export async function runCut(core: SyloCrypto, inputs: CutInputs, restarts: boolean): Promise<unknown> {
  const cut = cutFor(core, await heldAfter(core, inputs, restarts), inputs.card, inputs.behind);
  return typeof cut === "string" ? { [cut]: true } : { cut };
}

/** `may_seal`. */
export async function runSeal(core: SyloCrypto, inputs: SealInputs, restarts: boolean): Promise<unknown> {
  const held = await heldAfter(core, inputs, restarts);
  const { chat, set, by, records, epoch, opens } = inputs;
  const read = core.decodeObject("chat-keys", set);
  const checked = core.checkChatKeySet({ chat, epoch: read.ok ? Number(read.object.epoch) : 0, set, card: by });
  if (!checked.ok) {
    throw new Error(`the case's set is refused: ${checked.code}`);
  }
  return { act: maySeal(held.pair, { cards: held.cards, records, epoch, set: checked.set, opens }) };
}
