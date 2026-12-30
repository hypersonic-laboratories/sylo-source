// What a device reads of the answers and the frames of the chats spec (docs/specs/chats/v1.md, rules 5 to 7, 12, 24, 29 and 37, and for a group from 1.1
// rules 38 to 53). A member it doesn't know is
// left out, and a frame of a `type` it doesn't know is skipped, as a later minor version may add either. What isn't of the form the spec gives it is no answer:
// a device asks again, and never goes by half of one. Bytes stay base64url text here, and whoever checks them reads them.
import * as z from "zod";
import { type ChatGroupListRow, type ChatListRow, type ChatPassGiven, type ChatRow, type ChatTaken, chatAlerts } from "./chat.ts";

const count = z.int().min(0);
const number = z.int().min(1);
const place = z.object({ seq: count, run: z.string() });
const entry = z.object({ n: count, id: z.string() });

/** Why the chat takes no message, or `unknown`: a state only a later version writes, in which this build sends nothing (rule 36). */
const state = z
  .string()
  .nullable()
  .transform((said) => (said === null || said === "card_needed" || said === "paused" || said === "waiting" ? said : "unknown"));
export type ChatStateRead = z.infer<typeof state>;

const row = z.object({
  seq: number,
  at: count,
  run: z.string(),
  id: z.string(),
  from: z.string(),
  card: z.object({ rotations: count, n: number }),
  count: number,
  epoch: number,
  log: number,
  size: count,
  hash: z.string(),
  envelope: z.string().exactOptional(),
  removal: z.string().exactOptional(),
});

const removed = z.object({ n: count, id: z.string().exactOptional() });
/** A gone mark in a group (rule 46): the account, and the epoch from whose next one on it counts. */
const mark = z.object({ account: z.string(), epoch: count });
const now = z.object({
  newest: place,
  log: entry,
  epoch: count,
  state,
  gone: z.boolean(),
  closed: z.boolean(),
  removals: removed,
  marks: z.array(mark).exactOptional(),
  /** The object's clock (rule 10); absent from an object before it was given, which the reader takes as unknown. */
  at: count.exactOptional(),
});
/** Where a chat stands, as its object says it: the newest of each thing, its newest removal by its number and its message's id among them. */
export type ChatNowRead = z.infer<typeof now>;

const removal = z.object({ n: number, seq: number, id: z.string(), removal: z.string() });
export type ChatRemovalRead = z.infer<typeof removal>;

const keySet = z.object({ epoch: number, set: z.string(), unopened: z.boolean() });

/** `GET /chat/{name}/messages`. */
export const chatPageRead = z.object({ messages: z.array(row), now });
export type ChatPageRead = z.infer<typeof chatPageRead>;
/** `GET /chat/{name}/log`. */
export const chatLogRead = z.object({ entries: z.array(z.string()), newest: entry, at: count.exactOptional() });
export type ChatLogRead = z.infer<typeof chatLogRead>;
/** `GET /chat/{name}/keys`. */
export const chatKeysRead = z.object({ sets: z.array(keySet) });
export type ChatKeysRead = z.infer<typeof chatKeysRead>;
/** `GET /chat/{name}/removals`. */
export const chatRemovalsRead = z.object({ removals: z.array(removal) });
export type ChatRemovalsRead = z.infer<typeof chatRemovalsRead>;

const listRow = z.object({
  chat: z.string(),
  with: z.string(),
  newest: z.object({ seq: number, at: count, mine: z.boolean() }).nullable(),
  read: count,
  unread: count,
  muted: z.boolean(),
  hidden: z.boolean(),
  gone: z.boolean(),
  spans: z.array(z.tuple([count, count])),
  rev: count,
}) satisfies z.ZodType<ChatListRow>;

/** Where the person stands in a group, or `unknown` for a standing only a later version tells: such a row is kept and shown as nothing (rule 36). */
const groupState = z
  .string()
  .transform((said) =>
    said === "invited" || said === "member" || said === "left" || said === "removed" || said === "declined" || said === "ended" ? said : "unknown",
  );
export type ChatGroupStateRead = z.infer<typeof groupState>;

const groupRow = z.object({
  chat: z.string().regex(/^g\.[A-Za-z0-9_-]{22}$/),
  kind: z.literal("group"),
  newest: z.object({ seq: number, at: count, mine: z.boolean() }).nullable(),
  read: count,
  unread: count,
  hidden: z.boolean(),
  state: groupState,
  by: z.string().exactOptional(),
  // a setting only a later version knows is taken as the start
  alerts: z.string().transform((said) => (chatAlerts.some((each) => each === said) ? (said as ChatGroupListRow["alerts"]) : "all")),
  rev: count,
});
/** A group's row (rules 29 and 53), as a device that asked with `kinds=group` reads it. */
export type ChatGroupRowRead = z.infer<typeof groupRow>;
/** A row of either kind: a group's says so with `kind`, and a direct chat's has none. */
const anyRow = z.union([groupRow, listRow]);
export type ChatAnyRowRead = z.infer<typeof anyRow>;

/** `POST /chats/{account}/pass`. */
export const chatPassRead = z.object({
  chat: z.string(),
  pass: z.string(),
  can: z.enum(["send", "read"]),
  until: count,
}) satisfies z.ZodType<ChatPassGiven>;
/** `GET /chats/{account}/list`. */
export const chatListRead = z.object({ chats: z.array(listRow), next: z.string().exactOptional() });
export type ChatListRead = z.infer<typeof chatListRead>;
/** `POST /chats/{account}/set`. */
export const chatRowSetRead = z.object({ row: listRow });
/** `GET /chats/{account}/list?kinds=group`: the rows of either kind. */
export const chatAnyListRead = z.object({ chats: z.array(anyRow), next: z.string().exactOptional() });
export type ChatAnyListRead = z.infer<typeof chatAnyListRead>;
/** `POST /chats/{account}/set` for a group: the row as it is now. */
export const chatAnyRowSetRead = z.object({ row: anyRow });
/** `GET /chat/{name}/notes` in a group (rule 44): each line note the object holds, its account and its statements. */
export const chatNotesRead = z.object({ notes: z.array(z.object({ account: z.string(), statements: z.array(z.string()) })) });
export type ChatNotesRead = z.infer<typeof chatNotesRead>;
/**
 * Any refusal of either object's, with where the chat stands where it says so (`ChatRefused`): the sender's newest `count` and the `hash` of that message, the
 * newest entry's `n` and `id`, or the newest message's `seq` and `run`.
 */
export const chatRefusedRead = z.object({
  error: z.string(),
  detail: z.string().exactOptional(),
  count: count.exactOptional(),
  hash: z.string().exactOptional(),
  n: count.exactOptional(),
  id: z.string().exactOptional(),
  seq: count.exactOptional(),
  run: z.string().exactOptional(),
  /** With `wrong_time` in a group: the object's clock (rule 39). */
  at: count.exactOptional(),
});
/** `POST /chat/{name}/messages`: where the chat put the message (rule 10). */
export const chatTakenRead = z.object({ seq: number, at: count, run: z.string() }) satisfies z.ZodType<ChatTaken>;
export type ChatTakenRead = z.infer<typeof chatTakenRead>;
/** `POST /chat/{name}/log` and `/removals`: taken. What else the answer says is the chat's to tell again, on its socket and its pages. */
export const chatDoneRead = z.object({});

const chatFrames = {
  now: now.extend({ type: z.literal("now") }),
  message: row.extend({ type: z.literal("message") }) satisfies z.ZodType<ChatRow>,
  entries: z.object({ type: z.literal("entries"), n: number, entries: z.array(z.string()) }),
  set: keySet.extend({ type: z.literal("set") }),
  unopened: z.object({ type: z.literal("unopened"), epoch: number }),
  removal: removal.extend({ type: z.literal("removal") }),
  state: z.object({ type: z.literal("state"), state }),
  // in a group a gone mark names its account and epoch (rule 46)
  gone: z.object({ type: z.literal("gone"), account: z.string().exactOptional(), epoch: count.exactOptional() }),
  closed: z.object({ type: z.literal("closed") }),
} as const;
export type ChatFrameRead = z.infer<(typeof chatFrames)[keyof typeof chatFrames]>;
/** A group's socket adds `note`: the object holds a line note of that account (rule 44). */
const groupFrames = { ...chatFrames, note: z.object({ type: z.literal("note"), account: z.string() }) } as const;
export type GroupFrameRead = z.infer<(typeof groupFrames)[keyof typeof groupFrames]>;

const listFrames = { row: listRow.extend({ type: z.literal("row") }) } as const;
export type ChatListFrameRead = z.infer<(typeof listFrames)["row"]>;
const anyListFrames = { row: z.union([groupRow.extend({ type: z.literal("row") }), listRow.extend({ type: z.literal("row") })]) } as const;
export type ChatAnyListFrameRead = z.infer<(typeof anyListFrames)["row"]>;

/** `skip`: a frame of a type this build doesn't know. None for one that isn't of its form. */
type Read<T> = T | "skip" | undefined;

function frameOf<T>(schemas: Readonly<Record<string, z.ZodType<T>>>, text: string): Read<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return;
  }
  const type: unknown = typeof value === "object" && value !== null ? Reflect.get(value, "type") : undefined;
  if (typeof type !== "string") {
    return;
  }
  const schema = Object.hasOwn(schemas, type) ? schemas[type] : undefined;
  return schema === undefined ? "skip" : schema.safeParse(value).data;
}

/** One text of a chat's socket. */
export const readChatFrame = (text: string): Read<ChatFrameRead> => frameOf<ChatFrameRead>(chatFrames, text);
/** One text of a group's socket. */
export const readGroupFrame = (text: string): Read<GroupFrameRead> => frameOf<GroupFrameRead>(groupFrames, text);
/** One text of the list's socket. */
export const readChatListFrame = (text: string): Read<ChatListFrameRead> => frameOf<ChatListFrameRead>(listFrames, text);
/** One text of the list's socket opened with `kinds=group`. */
export const readChatAnyListFrame = (text: string): Read<ChatAnyListFrameRead> => frameOf<ChatAnyListFrameRead>(anyListFrames, text);
