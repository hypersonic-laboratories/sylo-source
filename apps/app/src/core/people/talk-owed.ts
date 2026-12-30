// What a full device notes of its own account's talk card, in its own store, so nothing owed is lost when the app stops (the chats spec, rule 18):
// - `newest`, the newest card it checked, and `inChats`, the newest every chat of the person is known to have. While the first is the newer one, this
//   account has a card its chats may not have yet, and whoever puts cards into chats has work to do;
// - `past`, a number the account's next card must be beyond, set just before a line that starts over goes out with no card made for it yet.
//
// The one place that says so. Numbers alone are kept, and `newest` and `inChats` only ever go up. A note that is gone or doesn't read counts as one
// of an account whose chats have nothing: they are looked through once more, and a chat that has the card already takes nothing.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { isNewer, lookAtRotated, lookAtTalk, type TalkInput, type TalkLook, type TalkNumber } from "./talk-keys.ts";
import { inTurn } from "./turns.ts";

interface Note {
  readonly newest?: TalkNumber;
  readonly inChats?: TalkNumber;
  readonly past?: TalkNumber;
}

function noteKey(me: string): string {
  return `sylo.people.talk-owed.${me}`;
}

function numberOf(value: unknown): TalkNumber | undefined {
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const [rotations, n] = [member("rotations"), member("n")];
  return Number.isSafeInteger(rotations) && Number.isSafeInteger(n) ? { rotations: Number(rotations), n: Number(n) } : undefined;
}

async function read(store: DeviceStore, me: string): Promise<Note> {
  const text = await store.get(noteKey(me));
  let value: unknown;
  try {
    value = JSON.parse(text ?? "{}");
  } catch {
    return {};
  }
  const member = (name: string): TalkNumber | undefined => (typeof value === "object" && value !== null ? numberOf(Reflect.get(value, name)) : undefined);
  const [newest, inChats, past] = [member("newest"), member("inChats"), member("past")];
  return { ...(newest === undefined ? {} : { newest }), ...(inChats === undefined ? {} : { inChats }), ...(past === undefined ? {} : { past }) };
}

function change(store: DeviceStore, me: string, to: (was: Note) => Note): Promise<void> {
  const key = noteKey(me);
  return inTurn(store, key, async () => {
    const was = await read(store, me);
    const now = to(was);
    if (now.newest !== was.newest || now.inChats !== was.inChats || now.past !== was.past) {
      await store.set(key, JSON.stringify(now));
    }
  });
}

/** The newer of two numbers, either of which may be none; `left` when they are the same. */
export function newerOf(left: TalkNumber | undefined, right: TalkNumber | undefined): TalkNumber | undefined {
  if (left === undefined || right === undefined) {
    return left ?? right;
  }
  return isNewer(right, left) ? right : left;
}

/** Notes that `number` is a card of `me` this device checked. One past the number a line started over asked for has met it. */
export function noteCard(store: DeviceStore, me: string, number: TalkNumber): Promise<void> {
  return change(store, me, ({ past, ...was }) => ({
    ...was,
    newest: newerOf(was.newest, number) ?? number,
    ...(past === undefined || isNewer(number, past) ? {} : { past }),
  }));
}

/** Notes that every chat of the person has the card `number`, or a newer one. */
export function noteInChats(store: DeviceStore, me: string, number: TalkNumber): Promise<void> {
  return change(store, me, (was) => ({ ...was, inChats: newerOf(was.inChats, number) ?? number }));
}

/** Notes that the next card of `me` must be past `number`. */
export function notePast(store: DeviceStore, me: string, number: TalkNumber): Promise<void> {
  return change(store, me, (was) => ({ ...was, past: newerOf(was.past, number) ?? number }));
}

/** The newest card of `me` this device checked. */
export async function newestNoted(store: DeviceStore, me: string): Promise<TalkNumber | undefined> {
  return (await read(store, me)).newest;
}

/** The card of `me` that its chats may not have yet; undefined when they all have the newest, or there is none. */
export async function owedToChats(store: DeviceStore, me: string): Promise<TalkNumber | undefined> {
  const { newest, inChats } = await read(store, me);
  return newest !== undefined && (inChats === undefined || isNewer(newest, inChats)) ? newest : undefined;
}

/**
 * The look at the account's talk keys (./talk-keys.ts) as every caller runs it: past the number a line that started over left, and with the card it
 * came to noted. A stop before the note is mended by the next look, which comes to the same card.
 */
export async function lookAndNote(store: DeviceStore, input: Omit<TalkInput, "past">): Promise<TalkLook> {
  const me = encodeBase64url(input.device.account());
  const { past } = await read(store, me);
  const look = await lookAtTalk({ ...input, past });
  if (look.state === "ready") {
    await noteCard(store, me, look.number);
  }
  return look;
}

/**
 * The home computer's look (./talk-keys.ts `lookAtRotated`): only the card its own lock-out owes, past the number a line that started over left as
 * every look is, and noted as every look's card is, so the card goes into the person's chats later, from this device or another (the chats spec, rule
 * 18). Undefined when none is owed, or when the one that stands is from before the line started over.
 *
 * The home computer writes no `past` of its own: only a phone starts a line over (./line-over.ts). Where the backend held no line, that phone sends the
 * next card right after the new statement 0, and a look here in between notes the card from before, as any device's look would that didn't start it.
 * That is harmless, since no chat goes by this note for which card it puts in: each puts in the card the record serves, and only where its log has no
 * entry of the person's with it (../chats/sending.ts `isCardIn`). A log that has it refuses it with the new line but in the two cases of crypto objects
 * rule 381, and one that hasn't takes it as it takes any newer card of the same identity and count, then the next card after it on the same line
 * (../chats/held-chat.test.ts, ../chats/card-in-chats.test.ts). Nothing here goes to anyone else, so no contact's check of a card changes by it.
 */
export async function lookAtOwedAndNote(store: DeviceStore, input: Omit<TalkInput, "past">): Promise<TalkLook | undefined> {
  const me = encodeBase64url(input.device.account());
  const { past } = await read(store, me);
  const look = await lookAtRotated({ ...input, past });
  if (look?.state === "ready") {
    await noteCard(store, me, look.number);
  }
  return look;
}
