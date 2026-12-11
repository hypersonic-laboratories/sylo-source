/**
 * Which choice of a block the person already sent, read from the chat itself, so a block stays spent after the app reloads or on a second
 * device (rule 273: a block sends once). What the tap sends is a message of the person's like any other, so it is in the thread: the first
 * message of theirs after the block's own that is exactly the words one of its sending choices sends is that pick. The look stops at the next
 * reply that holds a block of its own, whose picks are not this block's. Nothing is stored or sent here.
 */
import { findUiBlocks } from "@sylo/protocol/client/ui";

import { rowHolds } from "../legacy-split";
import type { ChatItem } from "../store";

/** The part of a choice this reads: its place in the block and what a tap on it sends, when it sends. */
export type EchoChoice = { readonly key: string; readonly send: string | undefined };

/** A block's key is its message's id and its place in it (`<message id>:<block index>`): the message's id. */
export function messageOf(blockKey: string): string {
  const cut = blockKey.lastIndexOf(":");
  return cut < 0 ? blockKey : blockKey.slice(0, cut);
}

/**
 * What was read, per snapshot of the thread's rows: every block of choices on screen asks again on each write to the chat's store (each streamed word
 * among them), and the rows are the same array until one of them changes, so a block's look runs once per change of the rows, not once per write.
 */
const answered = new WeakMap<readonly ChatItem[], Map<string, string | undefined>>();
/** Whether a reply holds a block of its own: a row is a new object when its words change, so each reply's words are parsed once, for every block. */
const holdsBlock = new WeakMap<ChatItem, boolean>();

function hasBlock(item: ChatItem): boolean {
  let held = holdsBlock.get(item);
  if (held === undefined) {
    held = findUiBlocks(item.text).length > 0;
    holdsBlock.set(item, held);
  }
  return held;
}

export function echoedKey(items: readonly ChatItem[], blockKey: string, choices: readonly EchoChoice[]): string | undefined {
  if (!choices.some((choice) => choice.send !== undefined)) return undefined;
  const asked = `${blockKey}\u0000${choices.map((choice) => `${choice.key}\u0001${choice.send ?? ""}`).join("\u0002")}`;
  let reads = answered.get(items);
  if (reads === undefined) {
    reads = new Map();
    answered.set(items, reads);
  } else if (reads.has(asked)) {
    return reads.get(asked);
  }
  const found = look(items, blockKey, choices);
  reads.set(asked, found);
  return found;
}

function look(items: readonly ChatItem[], blockKey: string, choices: readonly EchoChoice[]): string | undefined {
  const message = messageOf(blockKey);
  const at = items.findLastIndex((item) => item.kind === "assistant" && (item.id === message || rowHolds(item, { key: message })));
  if (at < 0) return undefined;
  for (let i = at + 1; i < items.length; i += 1) {
    const item = items[i];
    if (item === undefined) continue;
    if (item.kind === "assistant") {
      if (hasBlock(item)) return undefined;
      continue;
    }
    const words = item.text.trim();
    const found = choices.find((choice) => choice.send !== undefined && choice.send.trim() === words);
    if (found !== undefined) return found.key;
  }
  return undefined;
}
