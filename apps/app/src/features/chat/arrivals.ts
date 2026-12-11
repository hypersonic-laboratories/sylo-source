/**
 * What is new at the end of the chat, apart from rows that came in elsewhere: the rows after the last one seen. Rows read from further back
 * (./scroll-history.ts) and rows swapped for another run of the chat's history lie before it or replace it, and are no arrival; the chat rises
 * for what its person wrote here and settles for what Sylo wrote, never for what these are. Pure, so each case is tested apart.
 */
import type { ChatItem } from "./store";

type Row = Pick<ChatItem, "id" | "kind">;

/** The rows after `seenEnd`, the id of the last row at the last look; every row when there was none, none when it is no longer there. */
export function arrivedAtEnd<T extends Row>(items: readonly T[], seenEnd: string | undefined): readonly T[] {
  if (seenEnd === undefined) return items;
  const at = items.findLastIndex((it) => it.id === seenEnd);
  return at < 0 ? [] : items.slice(at + 1);
}

/** More rows than a turn brings (your message and Sylo's reply) landing on a list that held none: a chat's history opening, not a turn arriving. */
const TURN_ROWS = 2;

/** Whether the rows that arrived are a chat's history landing in one piece on an empty list (the chat opening), which is no message of yours: the list is not carried to its end. */
export function isHistoryLanding(arrived: readonly unknown[], seenEnd: string | undefined): boolean {
  return seenEnd === undefined && arrived.length > TURN_ROWS;
}

/**
 * Whether a person's row was written on this device. A live chat marks what it sent while it waits for your Sylo (`delivery`); one that
 * comes already kept was written on another device, and moves nothing here. The sample chat has no other device.
 */
export function writtenHere(item: ChatItem, live: boolean): boolean {
  if (item.kind !== "user") return false;
  return !live || item.delivery !== undefined || item.pasted !== undefined || item.importing !== undefined || item.voice !== undefined;
}
