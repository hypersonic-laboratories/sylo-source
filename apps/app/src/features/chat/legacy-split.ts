// Replies stored before one reply became one message. Until the one-message loop reached staging (the deploy of #1957, finished 2026-11-05T09:42:06Z), the
// loop committed every paragraph of a reply as a message of its own. Those messages are stored sealed, one per paragraph, and no server can rewrite them,
// so the thread draws each as its own bubble for good. This puts such a reply back together where stored items become rows (./thread-map `threadItems`),
// and nowhere else: the protocol, the server and what is stored stay as they are.
import type { ThreadItem } from "@/core/chat/thread";
import { hasUiBlock } from "./ui/blocks";

/**
 * Messages of your Sylo's written before this moment may be the paragraphs of one reply. The loop cut a reply into a message per paragraph until the
 * one-message loop reached staging (2026-11-05T09:42:06Z); from then on a reply is one stored message, so nothing written after it is ever joined.
 */
export const LEGACY_SPLIT_UNTIL = Date.parse("2026-11-05T09:42:06Z");

type Sylo = Extract<ThreadItem, { kind: "sylo" }>;
type Joined = Sylo & { readonly seqs: readonly number[]; readonly keys: readonly string[]; readonly reactedSeqs: readonly number[] };

/** Exactly the blank line the old cut removed between two paragraphs. */
const PARAGRAPH_BREAK = "\n\n";

/**
 * Whether an old message holds no block, by the item: the thread is drawn again on every streamed word, and the core keeps an item the same object until it
 * changes, so each old message's words are looked at once.
 */
const blockless = new WeakMap<ThreadItem, boolean>();

function holdsNoBlock(it: Sylo): boolean {
  let none = blockless.get(it);
  if (none === undefined) {
    none = !hasUiBlock(it.text);
    blockless.set(it, none);
  }
  return none;
}

/** A message that may be one paragraph of an old split reply: settled, in the record, from a turn, written before the cutover, with no block in it. */
function legacyPart(it: ThreadItem): it is Sylo & { readonly turn: string; readonly at: number; readonly seq: number } {
  return (
    it.kind === "sylo" &&
    !it.isStreaming &&
    it.turn !== undefined &&
    it.turn !== "" &&
    it.runId === undefined &&
    it.seq !== undefined &&
    it.at !== undefined &&
    it.at < LEGACY_SPLIT_UNTIL &&
    holdsNoBlock(it)
  );
}

/** Whether `next` is the paragraph that follows `prev` in one old reply: the same turn, in the same thread, with nothing between them. */
function continues(prev: Sylo, next: ThreadItem): next is Sylo {
  return legacyPart(prev) && legacyPart(next) && next.turn === prev.turn && next.thread === prev.thread;
}

/**
 * A joined reply is the same object for as long as its parts are the same objects (the core keeps an item the same object until it changes), so the
 * row built from it is kept too and a settled bubble is not drawn again.
 */
const kept = new WeakMap<ThreadItem, { readonly parts: readonly Sylo[]; readonly joined: Joined }>();

function join(parts: readonly Sylo[]): Joined {
  const first = parts[0] as Sylo;
  const known = kept.get(first);
  if (known !== undefined && known.parts.length === parts.length && known.parts.every((part, i) => part === parts[i])) return known.joined;
  const last = parts[parts.length - 1] as Sylo;
  const reaction = parts.find((part) => part.reaction !== undefined)?.reaction;
  const artifacts = parts.flatMap((part) => part.artifacts ?? []);
  const gone = parts.flatMap((part) => part.goneArtifacts ?? []);
  const joined: Joined = {
    ...first,
    text: parts.map((part) => part.text).join(PARAGRAPH_BREAK),
    ...(last.at === undefined ? null : { at: last.at }),
    ...(reaction === undefined ? null : { reaction }),
    ...(artifacts.length === 0 ? null : { artifacts }),
    ...(gone.length === 0 ? null : { goneArtifacts: gone }),
    // every part's place in the record: what Delete names (./delete-message)
    seqs: parts.map((part) => part.seq as number),
    // every part's message key: a turn's receipts stand under its last message, and a joined row answers to all of them
    keys: parts.map((part) => part.key),
    // the parts that hold a reaction: taking it back clears each of them, so what is shown and what is taken back agree
    reactedSeqs: parts.filter((part) => part.reaction !== undefined).map((part) => part.seq as number),
  };
  kept.set(first, { parts, joined });
  return joined;
}

/**
 * The items with each old split reply made one: consecutive messages of your Sylo's from the same turn (client protocol, rule 172) and thread, none a
 * run's, none still being written, all written before `LEGACY_SPLIT_UNTIL`, none holding a `sylo-ui` block, and nothing between them. The joined item
 * keeps the first part's key, seq and steps, says the parts' words with a blank line between, keeps every part's reactions and documents (the first
 * reaction wins) and is as late as the last part. The same array comes back when nothing joins.
 */
export function joinLegacySplit(items: readonly ThreadItem[]): readonly ThreadItem[] {
  let out: ThreadItem[] | undefined;
  let at = 0;
  while (at < items.length) {
    const it = items[at] as ThreadItem;
    let end = at + 1;
    if (legacyPart(it)) while (end < items.length && continues(items[end - 1] as Sylo, items[end] as ThreadItem)) end++;
    if (end - at > 1) {
      out ??= items.slice(0, at);
      out.push(join(items.slice(at, end) as Sylo[]));
    } else out?.push(it);
    at = end;
  }
  return out ?? items;
}

/** What a joined item is made of, in order: the seq and key of every stored message, and the seqs among them that hold a reaction. Absent for an item that is one message. */
export function partsOf(
  it: ThreadItem,
): { readonly seqs: readonly number[]; readonly keys: readonly string[]; readonly reactedSeqs: readonly number[] } | undefined {
  if (it.kind !== "sylo") return undefined;
  const { seqs, keys, reactedSeqs } = it as Partial<Joined>;
  return seqs === undefined || keys === undefined || reactedSeqs === undefined ? undefined : { seqs, keys, reactedSeqs };
}

/**
 * What to tell your Sylo when the person reacts to a row, or takes the reaction back (`reaction` null): the row's own message, then, for a reply joined
 * from old split messages, every other part that holds a reaction cleared. The row shows the first reaction any part holds, so taking it back must clear
 * each of them, or the next part's would show as soon as the first was cleared; a new one is the only one the row then holds.
 */
export function reactionsTold(
  row: { readonly seq: number; readonly reactedSeqs?: readonly number[] | undefined },
  reaction: string | null,
): [number, string | null][] {
  return [[row.seq, reaction], ...(row.reactedSeqs ?? []).filter((seq) => seq !== row.seq).map((seq): [number, null] => [seq, null])];
}

/** A row as far as asking which messages it holds goes: the chat's rows (./store `ChatItem`) and the rows this file's callers look through. */
export type HeldRow = {
  readonly kind?: string;
  readonly id?: string;
  readonly seq?: number | undefined;
  readonly seqs?: readonly number[] | undefined;
  readonly serverId?: string | undefined;
  readonly serverIds?: readonly string[] | undefined;
};

/** The message a row is asked to hold: by its place in the record, by the id a reply names (`replyTo`), or by the key the thread keeps a message of your Sylo's under. */
export type HeldRef = { readonly seq: number } | { readonly messageId: string } | { readonly key: string };

/**
 * Whether `row` holds the message `ref` names, and the one place that says so. A reply joined from old split messages is one row that holds every
 * message it is made of, so a search hit, a link or a quote aimed at a later paragraph finds it, and for a row that is one message this is the
 * plain check. Every lookup of a row by a message's seq, id or key goes through here (./legacy-split.test.ts holds the chat to it).
 *
 *   { seq }         the row's `seq`, or one of a joined row's `seqs`
 *   { messageId }   a message by the id a reply names: yours are rows `p:<id>`, your Sylo's are held under `s:<id>`
 *   { key }         a message of your Sylo's by the key the thread keeps it under (`s:<id>`)
 */
export function rowHolds(row: HeldRow, ref: HeldRef): boolean {
  if ("seq" in ref) return row.seq === ref.seq || (row.seqs?.includes(ref.seq) ?? false);
  const key = "key" in ref ? ref.key : `s:${ref.messageId}`;
  if ("messageId" in ref && row.kind === "user") return row.id === `p:${ref.messageId}`;
  return row.serverId === key || (row.serverIds?.includes(key) ?? false);
}
