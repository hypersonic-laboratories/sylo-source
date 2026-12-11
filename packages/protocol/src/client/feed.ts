// The person's feed as the records it is kept in: the posts your Sylo writes for them each day, and the one record of the feed's state (its
// brief, its routine, the day's counts and what it has learned to lean towards). Both are sealed `core` records on the server, and a post
// is what a device shows. This file is data only: the limits, the topic icons and the schemas of the two records, which the edge's store,
// the edition's checks and the apps' screens all read. Nothing here is a frame. A post's words, its sources and its reason are the
// person's content, as a note's words are: they go nowhere but the sealed store and the person's own connections, never into a log line.
//
// A post's words are plain text: its title, body and reason hold no Markdown, no tag and no address, and a screen draws them as text with no
// link detection of its own (what the web wrote is never parsed for addresses). The only links a post has are its `sources`: each is a page
// the run read, at the address the search returned for it, which the edge chose (the model named the page by its number and wrote no
// address). A screen draws a source as a chip showing the site it takes from the stored `url` alone, never from `title` or `site`, which are labels (a
// label that looks like a site is dropped by the edge, but a client must not rely on that).

import * as z from "zod";

/** The most code points of a post's headline, its body, a source's title and a reason. */
export const FEED_TITLE_MAX = 90;
export const FEED_BODY_MAX = 600;
export const FEED_SOURCE_TITLE_MAX = 200;
export const FEED_WHY_MAX = 280;
/** The topic's label, in code points, and the most sources and media a post holds. */
export const FEED_TOPIC_LABEL_MAX = 32;
export const FEED_SOURCES_MAX = 3;
export const FEED_MEDIA_MAX = 4;
/** The longest alt text of a picture and title of a card, and a card's body (`ui`), in code points; the most statements a card's body holds (rule 479). */
export const FEED_ALT_MAX = 200;
export const FEED_CARD_TITLE_MAX = 60;
export const FEED_CARD_UI_MAX = 1500;
/** The longest story key and the most url keys a post holds. */
export const FEED_STORY_KEY_MAX = 48;
/** The brief, in code points: the schedule instructions' limit. */
export const FEED_BRIEF_MAX = 2000;
/** How many posts the feed keeps (the newest) and for how long, in days, whichever is fewer; how long a tombstone is kept. */
export const FEED_KEEP_POSTS = 300;
export const FEED_KEEP_DAYS = 90;
export const FEED_TOMBSTONE_DAYS = 30;
/** The most entries `seen` keeps, and how many days back; and the most taste lines. */
export const FEED_SEEN_MAX = 2000;
export const FEED_SEEN_DAYS = 30;
export const FEED_TASTE_MAX = 60;

/**
 * The original topic icons: every key's parent (`feedTopicIconParent`) is one of them, so a client that has no picture for a newer key, or
 * speaks a minor before keys were added, draws its parent. `spark` is the fallback for anything else.
 */
export const feedTopicIcons = [
  "spark",
  "world",
  "city",
  "politics",
  "business",
  "markets",
  "money",
  "tech",
  "ai",
  "science",
  "space",
  "health",
  "fitness",
  "food",
  "travel",
  "weather",
  "sport",
  "football",
  "motorsport",
  "music",
  "film",
  "tv",
  "books",
  "art",
  "games",
  "design",
  "fashion",
  "home",
  "garden",
  "pets",
  "family",
  "education",
  "work",
  "career",
  "law",
  "environment",
  "transport",
  "history",
  "culture",
  "mind",
] as const;
export type FeedTopicIcon = (typeof feedTopicIcons)[number];

/** The topic icons added after the original forty (rule 480), each with the original it falls back to. */
const addedTopicIconParents = {
  phone: "tech",
  laptop: "tech",
  code: "tech",
  robot: "ai",
  deal: "business",
  shop: "business",
  bank: "money",
  coin: "money",
  "chart-up": "markets",
  "chart-down": "markets",
  crypto: "markets",
  atom: "science",
  dna: "science",
  telescope: "space",
  rocket: "space",
  satellite: "space",
  pill: "health",
  heart: "health",
  hospital: "health",
  "running-shoe": "fitness",
  bike: "fitness",
  coffee: "food",
  wine: "food",
  "cooking-pot": "food",
  pizza: "food",
  map: "travel",
  beach: "travel",
  sun: "weather",
  rain: "weather",
  snow: "weather",
  storm: "weather",
  trophy: "sport",
  medal: "sport",
  tennis: "sport",
  basketball: "sport",
  "f1-car": "motorsport",
  headphones: "music",
  microphone: "music",
  guitar: "music",
  vinyl: "music",
  popcorn: "film",
  "play-button": "tv",
  newspaper: "world",
  podcast: "culture",
  museum: "art",
  camera: "art",
  column: "history",
  joystick: "games",
  dice: "games",
  sofa: "home",
  tools: "home",
  flower: "garden",
  dog: "pets",
  cat: "pets",
  hedgehog: "pets",
  calendar: "work",
  gavel: "law",
  ballot: "politics",
  capitol: "politics",
  train: "transport",
  car: "transport",
  "ev-charger": "transport",
  plane: "transport",
  leaf: "environment",
  recycle: "environment",
} as const satisfies Record<string, FeedTopicIcon>;
export type FeedTopicKey = FeedTopicIcon | keyof typeof addedTopicIconParents;
/** Every topic icon key a post may carry: the original forty, then the added ones. */
export const feedTopicKeys = [...feedTopicIcons, ...(Object.keys(addedTopicIconParents) as [keyof typeof addedTopicIconParents])] as [
  FeedTopicKey,
  ...FeedTopicKey[],
];
/** The original icon a key falls back to (itself for an original one): what a client draws that has no picture for the key. */
export function feedTopicIconParent(key: FeedTopicKey): FeedTopicIcon {
  return Object.hasOwn(addedTopicIconParents, key) ? addedTopicIconParents[key as keyof typeof addedTopicIconParents] : (key as FeedTopicIcon);
}

/** What kind of edition wrote a post: the morning one, a refresh, a brief edit, one the person asked for, or a getting-started post. */
export const feedEditionKinds = ["daily", "refresh", "brief", "asked", "intro"] as const;
export type FeedEditionKind = (typeof feedEditionKinds)[number];

const codePoints = (max: number) => z.string().refine((text) => [...text].length <= max, `at most ${max} characters`);
const nonEmpty = (max: number) => codePoints(max).refine((text) => text.trim() !== "", "not empty");
const time = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "an ISO time in UTC, to the millisecond");
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date");
const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "a ulid");
const urlKey = z.string().regex(/^[0-9a-f]{32}$/, "16 bytes in hex");
const storyKey = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "kebab-case")
  .max(FEED_STORY_KEY_MAX);

/**
 * Whether a thumbs up or down is offered on a post (client protocol, rule 964): a post picked from the web, which the morning edition, a refresh or a
 * brief edit writes. Not the getting-started post, nor one the person asked for in a chat, nor the inbox brief: those rest on the person's own words
 * and mail, and a thumb would carry them into the search for news.
 */
export function takesThumb(post: { readonly edition: { readonly kind: string } }): boolean {
  return post.edition.kind === "daily" || post.edition.kind === "refresh" || post.edition.kind === "brief";
}

/** What justifies a post, which the reason sheet names. */
export const feedBasisSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("brief") }),
  z.strictObject({ kind: z.literal("interest"), page: nonEmpty(64) }),
  z.strictObject({ kind: z.literal("local"), place: nonEmpty(80) }),
  z.strictObject({ kind: z.literal("discussed"), post: ulid }),
]);
export type FeedBasis = z.infer<typeof feedBasisSchema>;

/** A page the post rests on. `url` is the address a search returned; `site` and `title` are labels and say nothing a screen should trust over `url`. */
export const feedSourceSchema = z.strictObject({
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    // The authority ends at the first `/`, `?`, `#` or `\`; an `@` before it is a user name, which a screen would not show as the site.
    .refine((address) => !/^https?:\/\/[^/?#\\]*@/i.test(address), "an address with no user name or password in it"),
  title: codePoints(FEED_SOURCE_TITLE_MAX),
  site: codePoints(100),
});
export type FeedSource = z.infer<typeof feedSourceSchema>;

/** A picture of a post (rule 479): the sealed record that holds its bytes, the source it came from, its size and its words. The bytes travel apart. */
export const feedMediaRefSchema = z.strictObject({
  id: ulid,
  /** An index into `sources`: the page the picture came from. */
  source: z
    .int()
    .min(0)
    .max(FEED_SOURCES_MAX - 1),
  w: z.int().min(1).max(10_000),
  h: z.int().min(1).max(10_000),
  alt: nonEmpty(FEED_ALT_MAX),
  /** The colour drawn while the bytes load. */
  tone: z
    .string()
    .regex(/^#[0-9a-f]{6}$/, "a colour")
    .exactOptional(),
});
export type FeedMediaRef = z.infer<typeof feedMediaRefSchema>;

/** A card instead of pictures (rule 479): a caption, a body in the feed subset of the UI grammar, and the one source its figures come from. */
export const feedCardSchema = z.strictObject({
  title: nonEmpty(FEED_CARD_TITLE_MAX),
  ui: nonEmpty(FEED_CARD_UI_MAX),
  source: z
    .int()
    .min(0)
    .max(FEED_SOURCES_MAX - 1),
});
export type FeedCard = z.infer<typeof feedCardSchema>;

/**
 * A post's place in the feed's order (rule 481): posts go by it, greatest first, and then by id. It is the post's `createdAt` in milliseconds
 * until the person moves it. The wire carries it only when it is not that.
 */
const placeKey = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

// What a post is made of, as it is kept and as it is sent to a device (rules 326 and 479).
const postMembers = {
  id: ulid,
  edition: z.strictObject({ id: nonEmpty(64), kind: z.enum(feedEditionKinds), localDate }),
  topic: z.strictObject({ label: nonEmpty(FEED_TOPIC_LABEL_MAX), icon: z.enum(feedTopicKeys) }),
  title: nonEmpty(FEED_TITLE_MAX),
  /** Plain text. */
  body: nonEmpty(FEED_BODY_MAX),
  /** The pages read, by the address the search returned for each. Draw the site of `url`; `title` is a label. */
  sources: z.array(feedSourceSchema).max(FEED_SOURCES_MAX),
  /** Pictures in the order drawn, or none. */
  media: z.array(feedMediaRefSchema).max(FEED_MEDIA_MAX),
  /** A card, which keeps the post from having pictures. */
  card: feedCardSchema.exactOptional(),
  why: z.strictObject({ text: nonEmpty(FEED_WHY_MAX), basis: z.array(feedBasisSchema).max(6) }).exactOptional(),
  createdAt: time,
  discussedAt: time.exactOptional(),
};
const sourcedPost = (post: { edition: { kind: string }; sources: readonly unknown[] }) =>
  post.edition.kind === "intro" || post.edition.kind === "asked" || post.sources.length > 0;
const reasonedPost = (post: { edition: { kind: string }; why?: unknown }) => post.edition.kind === "intro" || post.why !== undefined;
// A picture or a card names a source the post has, and a post holds a card or pictures, not both (rule 479).
const visualPost = (post: { sources: readonly unknown[]; media: readonly { source: number }[]; card?: { source: number } | undefined }) =>
  post.media.every((each) => each.source < post.sources.length) &&
  (post.card === undefined || (post.media.length === 0 && post.card.source < post.sources.length));

const postV2Members = {
  v: z.literal(2),
  ...postMembers,
  place: placeKey.exactOptional(),
  storyKey,
  urlKeys: z.array(urlKey).max(FEED_SOURCES_MAX),
  deletedAt: time.exactOptional(),
};
// Version 1 of the record: pictures were a placeholder that no post held, and a topic's icon one of the original forty.
const postV1Members = {
  v: z.literal(1),
  ...postMembers,
  topic: z.strictObject({ label: nonEmpty(FEED_TOPIC_LABEL_MAX), icon: z.enum(feedTopicIcons) }),
  media: z.array(z.strictObject({ blob: nonEmpty(100), alt: codePoints(200), w: z.int().min(1).max(10_000), h: z.int().min(1).max(10_000) })).max(2),
  storyKey,
  urlKeys: z.array(urlKey).max(FEED_SOURCES_MAX),
  deletedAt: time.exactOptional(),
};
const { card: _card, ...postV1Shape } = postV1Members;

/**
 * `core/feed-post`, version 2: one post. A tombstone (`deletedAt`) is kept for `FEED_TOMBSTONE_DAYS` so a delete syncs and a story never
 * returns. Version 1 records are read and kept as version 2 with no pictures and no card; a store writes version 2 only.
 */
const feedPostV2Schema = z
  .strictObject(postV2Members)
  .refine(visualPost, "a picture or card names a source the post has, and a post has pictures or a card")
  .refine(sourcedPost, "a post cites at least one source")
  .refine(reasonedPost, "a post says why, unless it is a getting-started post");
export type FeedPost = z.infer<typeof feedPostV2Schema>;
export const feedPostSchema = z.union([
  feedPostV2Schema,
  z
    .strictObject(postV1Shape)
    .refine(sourcedPost, "a post cites at least one source")
    .refine(reasonedPost, "a post says why, unless it is a getting-started post")
    .transform(({ v: _v, media: _media, topic, ...rest }): FeedPost => ({ ...rest, v: 2, topic, media: [] })),
]);

/**
 * A post as the wire carries it (rules 326 and 479): what a screen draws, without the record's version, story key and url keys, which are the
 * server's for de-duplication. A post that was deleted travels as `feedGoneSchema`, and nothing of what it held. `place` is there only for a
 * post the person moved (rule 481). `rating` is there only for a post the person gave a thumbs up (rule 964): a device lights it from that, and
 * a post with a thumbs down is deleted, so is never sent as one.
 */
export const feedWirePostSchema = z
  .strictObject({ ...postMembers, place: placeKey.exactOptional(), rating: z.literal("up").exactOptional() })
  .refine(visualPost, "a picture or card names a source the post has, and a post has pictures or a card")
  .refine(sourcedPost, "a post cites at least one source")
  .refine(reasonedPost, "a post says why, unless it is a getting-started post");
export type FeedWirePost = z.infer<typeof feedWirePostSchema>;
/** A deleted post on the wire: its id and when, and nothing it held. */
export const feedGoneSchema = z.strictObject({ id: ulid, deletedAt: time });
export type FeedGone = z.infer<typeof feedGoneSchema>;
/** The person's feed brief as a device is told it. */
export const feedBriefWireSchema = z.strictObject({ text: codePoints(FEED_BRIEF_MAX), edited: z.boolean(), at: time });
export type FeedBriefWire = z.infer<typeof feedBriefWireSchema>;
/** The place a post holds in the order: its own, or its `createdAt` in milliseconds (rule 481). */
export function postPlace(post: { readonly place?: number | undefined; readonly createdAt: string }): number {
  return post.place ?? Date.parse(post.createdAt);
}
/**
 * The wire's post for a stored one: live, without the server's own members; a deleted post as its tombstone. The place goes only when the
 * post was moved, so a post nobody moved looks as it always did.
 */
export function wirePost(post: FeedPost): FeedWirePost | FeedGone {
  if (post.deletedAt !== undefined) {
    return { id: post.id, deletedAt: post.deletedAt };
  }
  const { v: _v, storyKey: _storyKey, urlKeys: _urlKeys, deletedAt: _deletedAt, place: held, ...rest } = post;
  return held === undefined || held === Date.parse(post.createdAt) ? rest : { ...rest, place: held };
}
/**
 * A wire post as a connection before the pictures minor reads it (rule 485): the same post with no pictures, no card, no place and its
 * topic icon's original, which is what version 1 could say.
 */
export function wirePostBeforeVisuals(post: FeedWirePost): FeedWirePost {
  const { card: _withoutCard, place: _withoutPlace, ...rest } = post;
  return { ...rest, media: [], topic: { ...post.topic, icon: feedTopicIconParent(post.topic.icon) } };
}

/** A wire post as a connection before the thumbs minor reads it (rule 966): the same post without its `rating`. */
export function wirePostBeforeRating(post: FeedWirePost): FeedWirePost {
  const { rating: _rating, ...rest } = post;
  return rest;
}

/** One taste line (what the person leans towards or away from), newest last in the record. */
export const feedTasteLineSchema = z.strictObject({
  at: time,
  kind: z.enum(["discussed", "deleted", "brief"]),
  topic: nonEmpty(FEED_TOPIC_LABEL_MAX),
  basis: nonEmpty(80).exactOptional(),
  /** At most 12 words on what the person wanted, from a discussion. */
  note: codePoints(100).exactOptional(),
});
export type FeedTasteLine = z.infer<typeof feedTasteLineSchema>;

/** `core/feed-state`, version 1: the feed's one record. */
export const feedStateSchema = z.strictObject({
  v: z.literal(1),
  brief: z.strictObject({ text: codePoints(FEED_BRIEF_MAX), edited: z.boolean(), updatedAt: time }),
  routineId: nonEmpty(64).exactOptional(),
  /** The time zone the person's latest device reported (an IANA name), kept sealed here so their days are counted in it after the object sleeps. */
  zone: z
    .string()
    .regex(/^[A-Za-z0-9_+/-]{1,64}$/, "an IANA zone name")
    .exactOptional(),
  lastStartedAt: time.exactOptional(),
  /** The local date the day's counts belong to; a different day starts them over. */
  day: localDate.exactOptional(),
  refreshesToday: z.int().min(0).max(100),
  spentTodayUsd: z.number().min(0).max(1000),
  seen: z.strictObject({
    urls: z.array(z.strictObject({ key: urlKey, at: time })).max(FEED_SEEN_MAX),
    stories: z.array(z.strictObject({ key: storyKey, at: time })).max(FEED_SEEN_MAX),
  }),
  taste: z.array(feedTasteLineSchema).max(FEED_TASTE_MAX),
});
export type FeedState = z.infer<typeof feedStateSchema>;

/** A new person's feed: the starting brief, nothing seen, nothing learned. */
export const FEED_DEFAULT_BRIEF = "Useful global or local news and areas of interest for me";

/**
 * The three reasons the feed's fill writes itself when the planner gave none (a post's `why.text`). They are English words in the post as stored; an app that
 * shows another language knows them by `feedWhyFallback` and draws its own words for them, so no wire change is needed.
 */
export const FEED_WHY_LOCAL = "I picked this because it is happening where you are.";
export const FEED_WHY_DAY = "I picked this to round out your feed with what is happening today.";
const WHY_NOTES_START = "I picked this because ";
const WHY_NOTES_END = " is in your notes.";
/** The reason for a subject in the person's notes. */
export function feedWhyNotes(subject: string): string {
  return `${WHY_NOTES_START}${subject}${WHY_NOTES_END}`;
}
/** Which fallback reason `text` is, with the subject for one from the notes; none for any other words. */
export function feedWhyFallback(text: string): { readonly kind: "local" | "day" } | { readonly kind: "notes"; readonly subject: string } | undefined {
  if (text === FEED_WHY_LOCAL) {
    return { kind: "local" };
  }
  if (text === FEED_WHY_DAY) {
    return { kind: "day" };
  }
  if (text.startsWith(WHY_NOTES_START) && text.endsWith(WHY_NOTES_END) && text.length > WHY_NOTES_START.length + WHY_NOTES_END.length) {
    return { kind: "notes", subject: text.slice(WHY_NOTES_START.length, text.length - WHY_NOTES_END.length) };
  }
  return undefined;
}
