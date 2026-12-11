// The person's ideas as the records they are kept in: the offers your Sylo writes each day ("I can draft your reply to Kunwar tonight"), and
// the one record of the round's state (when it last ran, what it has learned to lean towards). Both are sealed `core` records on the server,
// and an idea is what a device shows. This file is data only: the limits, the schemas of the two records and of an idea on the wire, which the
// edge's store, the round's checks and the apps' screens all read. Nothing here is a frame.
//
// An idea's words are plain text: its title, body, reason and deliverables hold no Markdown, no tag and no address, and a screen draws them as
// text with no link detection of its own. An idea always rests on something (`basis`): a line of the person's own notes, a chat, a to-do or a
// task they have, never nothing; only a getting-started idea rests on `start`, which says it rests on nothing of theirs yet. The words are the
// person's content, as a note's are: they go nowhere but the sealed store and the person's own connections, never into a log line.

import * as z from "zod";
import { feedTopicKeys } from "./feed.ts";

/** The most code points of an offer's title, its body, its reason, a deliverable's name and line, a basis line and the kind-of-help label. */
export const IDEA_TITLE_MAX = 80;
export const IDEA_BODY_MAX = 280;
export const IDEA_WHY_MAX = 200;
export const IDEA_DELIVERABLE_NAME_MAX = 48;
export const IDEA_DELIVERABLE_LINE_MAX = 120;
export const IDEA_BASIS_LINE_MAX = 120;
export const IDEA_TOPIC_MAX = 32;
/** The most deliverables, and the most reasons, one idea holds. */
export const IDEA_DELIVERABLES_MAX = 3;
export const IDEA_BASIS_MAX = 3;
/** The most live ideas a round keeps on the list, and the most an `ideas` frame carries (the live ones, with room for a late top-up). */
export const IDEAS_LIVE_MAX = 12;
export const IDEAS_WIRE_MAX = 16;
/** The most live ideas read to make the list: more than it carries, since repeats of one another are left out before the cut. */
export const IDEAS_READ_MAX = 3 * IDEAS_WIRE_MAX;
/** How long an idea may live, at most, in days; and how long a taken or turned-down one is kept so a mistake can be undone and it is not made again. */
export const IDEA_LIFE_MAX_DAYS = 30;
export const IDEA_TOMBSTONE_DAYS = 30;
/** The most taste lines the round keeps. */
export const IDEA_TASTE_MAX = 60;
/** The longest an idea still open, or taken up, is held before it is let go, in days (a turned-down one is kept for `IDEA_TURNED_DOWN_KEEP_DAYS`). */
export const IDEA_KEEP_DAYS = 60;
/** How long an idea the person turned down is kept so it is never offered again, in days. */
export const IDEA_TURNED_DOWN_KEEP_DAYS = 180;

/**
 * The titles of the getting-started ideas, which the server writes (`@sylo/loop` idea-start) and the app matches by title: the email one opens the connect
 * flow on a tap, and each has a request written for it in the app. One home for them, so neither side can change a title alone.
 */
export const START_TITLES = {
  email: "Connect your email and I'll brief you each morning on what matters",
  news: "I can brief you each morning on what you're into",
  deals: "I can watch for deals on things you want",
  import: "I can bring over what ChatGPT knows",
  deepDive: "I can make you a visual deep dive",
} as const;

/** An idea whose life is this long or shorter (3 days and a half) is tied to a date: the list ranks those higher. */
export const IDEA_DATED_MS = 3.5 * 86_400_000;

/** The fixed set of sections, in the order a screen shows them as pills. */
export const ideaSections = ["money", "time", "shopping", "people", "health", "projects"] as const;
export type IdeaSection = (typeof ideaSections)[number];

/**
 * What an idea rests on. `note`, `chat`, `todo` and `task` are the person's own facts, a conversation of the last days, an open to-do and a task
 * going; `mail` is reserved for a reader of the person's mail, which no round has today;
 * `start` marks a getting-started idea.
 */
export const ideaBasisKinds = ["note", "chat", "todo", "task", "mail", "start"] as const;
export type IdeaBasisKind = (typeof ideaBasisKinds)[number];

/** Where an idea came from, as its source tag says it: the first basis, in the words a screen uses. */
export const ideaOrigins = ["email", "notes", "chat", "tasks", "start"] as const;
export type IdeaOrigin = (typeof ideaOrigins)[number];

/** The origin an idea's first basis gives it. */
export function ideaOrigin(kind: IdeaBasisKind): IdeaOrigin {
  switch (kind) {
    case "mail":
      return "email";
    case "chat":
      return "chat";
    case "todo":
    case "task":
      return "tasks";
    case "start":
      return "start";
    default:
      return "notes";
  }
}

/** What became of an idea: still offered, taken up in the conversation, or turned down. An idea past its time is not a state: it is let go. */
export const ideaStates = ["open", "chatted", "dismissed"] as const;
export type IdeaState = (typeof ideaStates)[number];
/** What the person said of an idea: a thumb up, a thumb down, or taking a thumb back (`none`, only as an op). */
export const ideaRatings = ["up", "down"] as const;
export type IdeaRating = (typeof ideaRatings)[number];

const codePoints = (max: number) => z.string().refine((text) => [...text].length <= max && text.isWellFormed(), `at most ${max} characters`);
const nonEmpty = (max: number) => codePoints(max).refine((text) => text.trim() !== "", "not empty");
// Plain text on one line: no control or format character, no angle bracket, no address with a scheme.
const plainLine = (max: number) =>
  nonEmpty(max).refine((text) => !/[\p{Cc}\p{Cf}<>]/u.test(text) && !/[a-z][a-z0-9+.-]*:\/\/|\/\/\S/iu.test(text), "plain words on one line");
const time = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "an ISO time in UTC, to the millisecond");
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date");
/** An idea's id: a ulid. */
export const ideaId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "a ulid");
const storyKey = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "kebab-case")
  .max(48);

/** What the person gets: a name and a line about it. */
export const ideaDeliverableSchema = z.strictObject({ name: plainLine(IDEA_DELIVERABLE_NAME_MAX), line: plainLine(IDEA_DELIVERABLE_LINE_MAX) });
export type IdeaDeliverable = z.infer<typeof ideaDeliverableSchema>;

/**
 * One thing an idea rests on: its kind and a line a sheet shows ("From what you've told me: your trip to Lisbon"). `ref` names the fact for the server
 * (a note's number, a chat's day), is told to no device and is the server's own to check.
 */
export const ideaBasisSchema = z.strictObject({ kind: z.enum(ideaBasisKinds), line: plainLine(IDEA_BASIS_LINE_MAX), ref: nonEmpty(64).exactOptional() });
export type IdeaBasis = z.infer<typeof ideaBasisSchema>;

const basisList = z
  .array(ideaBasisSchema)
  .min(1)
  .max(IDEA_BASIS_MAX)
  .refine((basis) => basis.every((each) => each.kind !== "start") || basis.length === 1, "start stands alone");

// What an idea is made of, as it is kept and as it is told to a device.
const ideaMembers = {
  id: ideaId,
  section: z.enum(ideaSections),
  icon: z.enum(feedTopicKeys),
  /** The offer, in the first person, naming one outcome. */
  title: plainLine(IDEA_TITLE_MAX),
  body: plainLine(IDEA_BODY_MAX),
  /** Why it was suggested, in the first person. */
  why: plainLine(IDEA_WHY_MAX),
  does: z.array(ideaDeliverableSchema).min(1).max(IDEA_DELIVERABLES_MAX),
};

/** An idea as the server keeps it, sealed (`core`). */
export const ideaSchema = z
  .strictObject({
    v: z.literal(1),
    ...ideaMembers,
    basis: basisList,
    /** The kind of help, a short label taste lines are written from. */
    topic: plainLine(IDEA_TOPIC_MAX),
    storyKey,
    round: z.strictObject({ id: nonEmpty(64), localDate }),
    /** How much it matters, 0 to 100, from the planner's three marks when it was made; the list's order is this, how fresh it still is and the person's taste. Ideas made before it have none. */
    priority: z.int().min(0).max(100).exactOptional(),
    createdAt: time,
    expiresAt: time,
    state: z.enum(ideaStates),
    stateAt: time.exactOptional(),
    rating: z.enum(ideaRatings).exactOptional(),
  })
  .refine((idea) => Date.parse(idea.expiresAt) > Date.parse(idea.createdAt), "it lives past its making")
  .refine((idea) => Date.parse(idea.expiresAt) - Date.parse(idea.createdAt) <= IDEA_LIFE_MAX_DAYS * 86_400_000, "it lives at most 30 days");
export type Idea = z.infer<typeof ideaSchema>;

/** An idea as a device is told it (rule `ideas`): the members a screen draws, with times in milliseconds, and no `ref`, state or round. */
export const ideaWireSchema = z
  .strictObject({
    ...ideaMembers,
    basis: z
      .array(z.strictObject({ kind: z.enum(ideaBasisKinds), line: plainLine(IDEA_BASIS_LINE_MAX) }))
      .min(1)
      .max(IDEA_BASIS_MAX),
    createdAt: z.int().min(0),
    expiresAt: z.int().min(0),
    rating: z.enum(ideaRatings).exactOptional(),
  })
  .refine((idea) => idea.expiresAt > idea.createdAt, "it lives past its making");
export type IdeaWire = z.infer<typeof ideaWireSchema>;

/** The wire form of a kept idea: what a screen draws. */
export function wireIdea(idea: Idea): IdeaWire {
  return {
    id: idea.id,
    section: idea.section,
    icon: idea.icon,
    title: idea.title,
    body: idea.body,
    why: idea.why,
    does: idea.does.map(({ name, line }) => ({ name, line })),
    basis: idea.basis.map(({ kind, line }) => ({ kind, line })),
    createdAt: Date.parse(idea.createdAt),
    expiresAt: Date.parse(idea.expiresAt),
    ...(idea.rating === undefined ? {} : { rating: idea.rating }),
  };
}

/**
 * What the round has learned of the person's leanings: a thumb up (or taking an idea up) leans towards its section, basis kind and kind of
 * help, a thumb down leans away. Written by code from what the person did, never by the model.
 */
export const ideaTasteLineSchema = z.strictObject({
  at: time,
  kind: z.enum(["up", "down"]),
  section: z.enum(ideaSections),
  topic: plainLine(IDEA_TOPIC_MAX),
  basis: z.enum(ideaBasisKinds).exactOptional(),
});
export type IdeaTasteLine = z.infer<typeof ideaTasteLineSchema>;

/** The round's one record: when it last began, how many rounds and new ideas today, the zone it counts the day in, and what it has learned. */
export const ideaStateSchema = z.strictObject({
  v: z.literal(1),
  lastStartedAt: time.exactOptional(),
  day: localDate.exactOptional(),
  roundsToday: z.int().min(0).max(100),
  newToday: z.int().min(0).max(1000),
  zone: z.string().max(64).exactOptional(),
  taste: z.array(ideaTasteLineSchema).max(IDEA_TASTE_MAX),
});
export type IdeaRoundState = z.infer<typeof ideaStateSchema>;
