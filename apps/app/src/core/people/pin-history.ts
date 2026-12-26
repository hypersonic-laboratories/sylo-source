// Where this device's pins for a contact have stood (the chats spec, rules 18 and 21): one place for each line of theirs it ever pinned, the
// newest it stood at, oldest line first and today's last, with the statements it walked to get there. The person's records keep only the pin of
// now, and a chat needs the ones before too: the words of an earlier line count only up to the statement a pin stood at there. So it is written
// from the first pin this build sees on, and it stays when a contact is removed, since the two find their chat again when they link again. It goes with
// the account (./people-notes.ts).
//
// All of it is public, and all of it was checked by the crypto core: a place is one of a pin that passed, and a statement one the walk to it
// verified. A statement left out costs a read (each names the one before, so the place fixes them whoever serves them); a wrong one never gets in.
import type { KnownLine } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { listContact } from "./people-notes.ts";
import { inTurn } from "./turns.ts";

/**
 * Where a pin that passed its check stands: its line's first id, and the number and id of the statement; and, as the pin itself states it (crypto objects
 * spec, rule 349), how many lock-outs the contact had there.
 */
export interface PinPlace {
  readonly first: Uint8Array;
  readonly n: number;
  readonly line: Uint8Array;
  readonly rotations?: number | undefined;
}

/** A line of a contact's this device pinned, as the core's checks take it, with the count of their lock-outs the pin states where that was noted. */
export type PinnedLine = KnownLine & { readonly rotations?: number };

/** The walk to a pin just signed: the contact's line as served, from statement 0, and the number of the statement it began at, already checked. */
export interface PinWalk {
  readonly from: number;
  readonly line: readonly Uint8Array[];
}

/** One line in the note, its statements the last ones before and at `n`, base64url as everything here, and the pin's count of lock-outs where noted. */
interface KeptLine {
  readonly first: string;
  readonly n: number;
  readonly id: string;
  readonly statements: readonly string[];
  readonly rotations?: number;
}

function historyKey(me: string, contact: string): string {
  return `sylo.people.pins.${me}.${contact}`;
}

function keptLine(value: unknown): KeptLine | undefined {
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const [first, n, id, statements, rotations] = [member("first"), member("n"), member("id"), member("statements"), member("rotations")];
  if (typeof first !== "string" || typeof id !== "string" || typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
    return undefined;
  }
  const walked = Array.isArray(statements) && statements.every((each) => typeof each === "string") ? (statements as string[]) : [];
  const counted = typeof rotations === "number" && Number.isSafeInteger(rotations) && rotations >= 0 ? { rotations } : {};
  return { first, n, id, statements: walked.length <= n ? walked : [], ...counted };
}

async function read(store: DeviceStore, key: string): Promise<KeptLine[]> {
  // a store that can't be read throws on: a note written over one it couldn't read would lose the lines before
  const text = await store.get(key);
  let value: unknown;
  try {
    value = JSON.parse(text ?? "[]");
  } catch {
    return [];
  }
  return (Array.isArray(value) ? value : []).flatMap((each) => keptLine(each) ?? []);
}

/**
 * `was` moved to `place`: never back, and with the statements between only where they are all there. A note from before the count of lock-outs was kept
 * takes it from the next pass over the same pin.
 */
function moved(was: KeptLine | undefined, place: PinPlace, walk: PinWalk | undefined): KeptLine {
  if (was !== undefined && was.n > place.n) {
    return was;
  }
  const id = encodeBase64url(place.line);
  const counted = place.rotations === undefined ? {} : { rotations: place.rotations };
  if (was?.n === place.n && was.id === id) {
    return place.rotations === undefined || was.rotations === place.rotations ? was : { ...was, ...counted };
  }
  const at = { first: encodeBase64url(place.first), n: place.n, id, ...counted };
  if (walk === undefined || walk.line.length <= place.n) {
    return { ...at, statements: [] };
  }
  const walked = walk.line.slice(walk.from + 1, place.n + 1).map(encodeBase64url);
  // the ones from before lead on to these only where the walk began at or before the statement they end at
  const before = was !== undefined && was.n >= walk.from ? was.statements.slice(0, Math.max(0, was.statements.length - (was.n - walk.from))) : [];
  return { ...at, statements: [...before, ...walked] };
}

/**
 * Notes that a pin of `contact` (base64url) stands at `place`, and the walk that led there when there was one. The line it stands on is the
 * contact's line of today, whichever came before.
 */
export function notePin(store: DeviceStore, me: string, contact: string, place: PinPlace, walk?: PinWalk): Promise<void> {
  return inTurn(store, historyKey(me, contact), () => note(store, me, contact, place, walk));
}

async function note(store: DeviceStore, me: string, contact: string, place: PinPlace, walk: PinWalk | undefined): Promise<void> {
  const key = historyKey(me, contact);
  const lines = await read(store, key);
  const first = encodeBase64url(place.first);
  const was = lines.find((each) => each.first === first);
  const now = moved(was, place, walk);
  if (now === was && lines.at(-1) === was) {
    return;
  }
  const next = [...lines.filter((each) => each !== was), now];
  await listContact(store, me, contact);
  try {
    await store.set(key, JSON.stringify(next));
  } catch {
    // a store that won't take it whole keeps the places, which nothing else can give again: the statements can be asked for
    await store.set(key, JSON.stringify(next.map((each) => ({ ...each, statements: [] }))));
  }
}

/** Every line of `contact`'s this device pinned, as the crypto core's checks of a chat's log take them: oldest first, today's last. */
export async function pinnedLines(store: DeviceStore, me: string, contact: string): Promise<readonly PinnedLine[]> {
  const account = decodeBase64url(contact) ?? new Uint8Array();
  return (await read(store, historyKey(me, contact))).flatMap((each): PinnedLine[] => {
    const [id, at, ...statements] = [each.first, each.id, ...each.statements].map((text) => decodeBase64url(text));
    if (id === undefined || at === undefined) {
      return [];
    }
    const line = statements.filter((statement) => statement !== undefined);
    const isWhole = line.length > 0 && line.length === statements.length;
    const counted = each.rotations === undefined ? {} : { rotations: each.rotations };
    return [{ account, id, statement: { n: each.n, id: at }, ...(isWhole ? { line } : {}), ...counted }];
  });
}
