// What a live side chat is called, and whether it's pinned or archived: your Sylo keeps them for every device (client protocol, rules 89 to
// 93), and the list shows this device's changes over them until your Sylo shows them back. Apart from store.ts so it's tested without the app.
import { type ThreadChange, threadTitleProblem } from "@sylo/protocol/client/session";

import type { ChatSnapshot, KeptThread } from "@/core/chat/store";

import { washedTitle } from "../../fx/plain-title";
import type { SideChat } from "./store";
import { NEW_TITLE, titleFrom } from "./title";

/** A side chat as an earlier build kept it on the device, and as the list is remembered between launches now. */
export type Kept = Pick<SideChat, "id" | "title" | "named" | "createdAt" | "updatedAt" | "pinned" | "archived"> & {
  /** A reply the person has not opened yet, as the row last showed it: the first frame draws its dot, so the sync does not bring it in later. */
  unread?: boolean;
};

/** What your Sylo keeps of the side threads, and this device's changes it hasn't shown back yet. */
export type ThreadKeeping = { kept: ReadonlyMap<string, KeptThread>; changes: ReadonlyMap<string, ThreadChange> };

const NONE: ThreadKeeping = { kept: new Map(), changes: new Map() };

/** A thread as the list shows it: your Sylo's, with this device's change laid over; a member neither holds is left out. */
export function shownThread(keeping: ThreadKeeping, id: string): ThreadChange {
  const kept = keeping.kept.get(id);
  const change = keeping.changes.get(id);
  const named = change?.title ?? kept?.title;
  // a name your Sylo made may carry an emoji or a mark: no list or header draws one
  const title = named === undefined ? undefined : washedTitle(named) || undefined;
  const pinned = change?.pinned ?? kept?.pinned;
  const archived = change?.archived ?? kept?.archived;
  return {
    ...(title === undefined ? {} : { title }),
    ...(pinned === undefined ? {} : { pinned }),
    ...(archived === undefined ? {} : { archived }),
  };
}

/** A listed side chat as `shown` has it: the same object when nothing the list shows changed. Without a title it keeps its own. */
export function withShown(chat: SideChat, shown: ThreadChange): SideChat {
  const naming = shown.title !== undefined && (shown.title !== chat.title || !chat.named);
  const pinning = shown.pinned !== undefined && shown.pinned !== chat.pinned;
  const archiving = shown.archived !== undefined && shown.archived !== chat.archived;
  if (!naming && !pinning && !archiving) return chat;
  return {
    ...chat,
    ...(naming ? { title: shown.title, named: true } : null),
    ...(pinning ? { pinned: shown.pinned } : null),
    ...(archiving ? { archived: shown.archived } : null),
  };
}

/**
 * A listed side chat with when it began and was last written in as your Sylo's chat entry says (capability `chats`, client protocol rule 1105): the entry's
 * start is the time of the chat's first message your Sylo stored, which a device that holds only its newest messages can't know. The same object when
 * neither moves it, or when there is no entry (a connection that doesn't speak `chats` builds the list from the messages as before).
 */
export function withEntry(chat: SideChat, kept: KeptThread | undefined): SideChat {
  if (kept?.made === undefined) return chat;
  const updatedAt = Math.max(chat.updatedAt, kept.last ?? kept.made);
  if (chat.createdAt === kept.made && chat.updatedAt === updatedAt && chat.kept) return chat;
  return { ...chat, createdAt: kept.made, updatedAt, kept: true };
}

/**
 * The list after what your Sylo keeps and this device's changes: each listed chat shows them, and a thread the list doesn't hold yet joins
 * it once it has a title or your Sylo keeps an entry for it (its messages may be older than what this device was sent). `hidden` (being erased,
 * or erased) never joins. The same array when nothing changed.
 */
export function withKeeping(threads: SideChat[], keeping: ThreadKeeping, hidden: ReadonlySet<string>, blank: (id: string) => SideChat): SideChat[] {
  let next = threads;
  const ids = new Set([...keeping.kept.keys(), ...keeping.changes.keys()]);
  for (const id of ids) {
    if (hidden.has(id)) continue;
    const shown = shownThread(keeping, id);
    const kept = keeping.kept.get(id);
    const at = next.findIndex((t) => t.id === id);
    if (at < 0) {
      if (shown.title !== undefined || kept?.made !== undefined) next = [...next, withEntry(withShown(blank(id), shown), kept)];
      continue;
    }
    const chat = withEntry(withShown(next[at], shown), kept);
    if (chat !== next[at]) next = next.map((t, i) => (i === at ? chat : t));
  }
  return next;
}

/**
 * The names, pins and archives an earlier build kept on this device that your Sylo doesn't have yet, to send once: a title your Sylo has
 * none for (unless it's only the first words, which every device names it by), and a pin or archive of a thread it keeps nothing of.
 * A change this device made since takes their place. A thread being erased, or erased, sends nothing: your Sylo would drop it unshown,
 * and the chat would send it again after every sync.
 */
export function carriedUp(
  legacy: readonly Kept[],
  keeping: ThreadKeeping = NONE,
  firstWords: ReadonlyMap<string, string | null> = new Map(),
  hidden: ReadonlySet<string> = new Set(),
) {
  const out: [string, ThreadChange][] = [];
  for (const k of legacy) {
    if (hidden.has(k.id)) continue;
    const kept = keeping.kept.get(k.id);
    const change = keeping.changes.get(k.id);
    const first = firstWords.get(k.id);
    // an earlier build took a name of any length: the part your Sylo takes
    const title = cleanTitle(k.title);
    const own = k.named && title !== "" && title !== NEW_TITLE && !(first && titleFrom(first) === title) && threadTitleProblem(title) === undefined;
    const carry: ThreadChange = {
      ...(own && kept?.title === undefined && change?.title === undefined ? { title } : null),
      ...(k.pinned && kept === undefined && change?.pinned === undefined ? { pinned: true } : null),
      ...(k.archived && kept === undefined && change?.archived === undefined ? { archived: true } : null),
    };
    if (Object.keys(carry).length > 0) out.push([k.id, carry]);
  }
  return out;
}

/**
 * Whether what an earlier build kept may go up now: this connection's sync is over, to a Sylo that keeps names, pins and archives, and it
 * said what it keeps. A sealed Sylo without keys says nothing until a session brings them, and what went up then would write over newer ones.
 */
export function canCarry(snapshot: Pick<ChatSnapshot, "isSynced" | "keepsThreads" | "isSyncHeld">): boolean {
  return snapshot.isSynced && snapshot.keepsThreads && !snapshot.isSyncHeld;
}

/**
 * The list a launch starts from: as it last showed (`listed`), or what an earlier build kept while none was ever remembered. Once one is, a
 * chat it lacks was deleted, and the earlier build's copy, kept until it has gone to your Sylo, must not bring it back.
 */
export function launchList(listed: readonly Kept[] | undefined, legacy: readonly Kept[]): Kept[] {
  return [...(listed ?? legacy)];
}

/** A side chat's new name as your Sylo takes one: one line, no space at either end, at most 80 characters; empty when nothing's left. */
export function cleanTitle(title: string): string {
  const flat = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return [...flat].slice(0, 80).join("").trim();
}

/**
 * What Rename names a chat: the name typed, or null when it is still the name the dialog opened with. Saving that untouched names nothing, so a
 * chat still called New Side Chat (or the "Untitled" an emoji-only title shows) is left for your Sylo or its first message to name.
 */
export function renamedTo(opened: string, typed: string): string | null {
  const name = cleanTitle(typed);
  return name === "" || name === cleanTitle(opened) ? null : name;
}

/** JSON as kept on the device, or undefined when there's none or it can't be read. */
export function parse(json: string | undefined): unknown {
  if (json === undefined) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** Whose chat a kept sign-in is, as `forAccount` stamps it: the user of a session; a dev token names nobody, so every dev user is one; none for no sign-in. */
export function chatAccountOf(credential: { readonly kind: string; readonly user?: string } | undefined): string | undefined {
  if (credential === undefined) return undefined;
  return credential.kind === "session" && typeof credential.user === "string" ? credential.user : "dev";
}

/**
 * What's kept on the device for one account (JSON), stamped with it. On the web every tab shares the device's storage, and a tab still signed
 * in as someone who signed out in another can write after they've gone: the next person to sign in here reads none of it (`ofAccount`).
 */
export function forAccount(account: string, value: unknown): string {
  return JSON.stringify({ account, value });
}

/** What `json` keeps for `account`: undefined when it's another account's, or can't be read. */
export function ofAccount(json: string | undefined, account: string): unknown {
  const kept = parse(json);
  if (typeof kept !== "object" || kept === null || Array.isArray(kept)) return undefined;
  const stamped = kept as Record<string, unknown>;
  return stamped.account === account ? stamped.value : undefined;
}

/**
 * The list a launch draws on its first frame: `json` (the list as it last showed, stamped with its account) for `account`, before any sync. Nothing for an
 * account that is not the stamp's, for no account, or for a list that holds nothing; the store never shows another person's chats, even for a frame.
 */
export function firstPaintList(json: string | undefined, account: string): Kept[] {
  if (account === "") return [];
  const listed = ofAccount(json, account);
  return listed === undefined ? [] : readKept(listed);
}

/** Side chats as kept on the device: each one that has an id and a title, or none when what's there isn't a list. */
export function readKept(kept: unknown): Kept[] {
  if (!Array.isArray(kept)) return [];
  return kept.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { id, title, named, createdAt, updatedAt, pinned, archived, unread } = entry as Record<string, unknown>;
    if (typeof id !== "string" || typeof title !== "string") return [];
    const at = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);
    return [
      {
        id,
        title,
        named: named === true,
        createdAt: at(createdAt),
        updatedAt: at(updatedAt),
        pinned: pinned === true,
        archived: archived === true,
        ...(unread === true ? { unread: true } : null),
      },
    ];
  });
}

/** This device's changes your Sylo hasn't shown back, as kept on the device, or none when what's there isn't a list of them. */
export function readChanges(kept: unknown): [string, ThreadChange][] {
  if (!Array.isArray(kept)) return [];
  return kept.flatMap((entry: unknown) => {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1] !== "object" || entry[1] === null) return [];
    const { title, pinned, archived } = entry[1] as Record<string, unknown>;
    const change: ThreadChange = {
      ...(typeof title === "string" ? { title } : null),
      ...(typeof pinned === "boolean" ? { pinned } : null),
      ...(typeof archived === "boolean" ? { archived } : null),
    };
    return Object.keys(change).length > 0 ? [[entry[0], change] as [string, ThreadChange]] : [];
  });
}

/** Whether the main chat had a reply the person had not seen, as `json` (stamped with its account) last showed it, for `account`: false for any other account or none. */
export function firstPaintMainUnread(json: string | undefined, account: string): boolean {
  return account !== "" && ofAccount(json, account) === true;
}
