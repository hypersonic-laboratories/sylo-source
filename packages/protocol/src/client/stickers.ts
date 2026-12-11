// Stickers: what the person and their Sylo have done together, collected in a book on Your Sylo (the stickers design). This file is the
// catalog both sides read: every sticker's id, the pack it sits in, its finish, whether it stays secret until earned, and its source, the
// feature a server must have before it offers the sticker. Your Sylo awards from it and says which ids it offers; the app draws the book from
// it. It is data only: no frame, no protocol minor. The words (a sticker's name, the line that says how it was earned) and the art stay in the
// app, so nothing here says more than an id does.
//
// An id is content: it says what the person did. It goes nowhere but the person's own sealed book and their own connections, never into a
// log line, an error report, diagnostics or analytics. An id is stable forever: a book keeps an earned id for good (a sticker is never
// revoked), so renaming one would orphan it. A sticker is added, then perhaps retired (`RETIRED_STICKERS`), never renamed or
// removed; the pinned list in this file's test holds every id ever shipped. A sticker is drawn in the look the person had when they earned it: the book records that look with the id, not this file.

/** The catalog's version. It goes up whenever a sticker is added, so your Sylo looks over what is already true once more and awards it. */
export const STICKERS_CATALOG_VERSION = 4;

/**
 * A sticker's id: kebab-case, starting with a letter, at most 32 characters. Ids start with their pack's short prefix (`hello-`, `day-`,
 * `tog-`, `mem-`, `link-`, `beat-`, `sec-`), which keeps them unique across packs; a reader never parses the prefix, it reads `pack`.
 */
export const STICKER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** The longest sticker id, in characters. */
export const MAX_STICKER_ID = 32;

/** The packs, in the order the book shows them. */
export const stickerPacks = ["hello", "everyday", "together", "memory", "connections", "rhythm", "secret"] as const;
export type StickerPack = (typeof stickerPacks)[number];

/** The die-cut shapes a sticker is cut in, one per pack. */
export const stickerShapes = ["circle", "rounded-square", "speech-bubble", "dog-eared-page", "ticket-stub", "scalloped-badge", "star"] as const;
export type StickerShape = (typeof stickerShapes)[number];

/**
 * Each pack's shape: Hello a circle, Everyday a rounded square, Together a speech bubble, Memory a dog-eared page, Connections a ticket
 * stub, Rhythm a scalloped badge, Secret a star.
 */
export const STICKER_PACK_SHAPES: Readonly<Record<StickerPack, StickerShape>> = Object.freeze({
  hello: "circle",
  everyday: "rounded-square",
  together: "speech-bubble",
  memory: "dog-eared-page",
  connections: "ticket-stub",
  rhythm: "scalloped-badge",
  secret: "star",
});

/**
 * How a sticker is finished. `paper`: matte, most of them. `foil`: a metallic rim and one shine that sweeps across as it appears. `holo`: a
 * rainbow sheen that follows the sticker's tilt.
 */
export const stickerFinishes = ["paper", "foil", "holo"] as const;
export type StickerFinish = (typeof stickerFinishes)[number];

/**
 * The kinds of action object a carried-out approval can be (the crypto objects spec, rule 76), as a source names them. Only the ones a
 * sticker is earned by matter here; the rest are listed so a source can name any.
 */
export const stickerActionKinds = ["send", "event", "purchase", "delete", "share"] as const;
export type StickerActionKind = (typeof stickerActionKinds)[number];

/**
 * What a server must have before it offers a sticker. A sticker whose source this server lacks is dormant: it isn't offered, so no locked
 * silhouette promises a feature that isn't there, and when a lane brings the feature, its sticker is offered with no app release. An earned
 * sticker is always shown, whatever its source.
 *
 * - `always`: every server has it.
 * - `provider:<id>`: the connectors' provider table has a row of that id (`gmail`, `outlook`).
 * - `providers:<n>`: the provider table has at least n rows (being connected to three accounts at once needs three providers to connect).
 * - `action:<kind>`: a command carries out an approved action of that kind (`send` through `sylo mail send`; no `event` or `purchase` yet).
 * - `wallet`: the wallet keeps payment cards.
 * - `hosts`: your Sylo links device hosts, a Mac's hands (local and staging today).
 * - `autonomy`: the person can choose how much their Sylo does on its own (client protocol 1.17).
 * - `feed`: your Sylo keeps the person a feed.
 */
export type StickerSource = "always" | "wallet" | "hosts" | "autonomy" | "feed" | `provider:${string}` | `providers:${number}` | `action:${StickerActionKind}`;

/** One sticker of the catalog. */
export interface Sticker {
  readonly id: string;
  readonly pack: StickerPack;
  readonly finish: StickerFinish;
  /** Shown as a "?" slot, with no name or condition, until earned. Every secret sticker is in the Secret pack, and only those. */
  readonly secret: boolean;
  readonly source: StickerSource;
}

const sticker = (id: string, pack: StickerPack, finish: StickerFinish, source: StickerSource = "always"): Sticker =>
  Object.freeze({ id, pack, finish, secret: pack === "secret", source });

/**
 * Every sticker your Sylo awards and offers, by pack in the book's order and, within a pack, in the order the book shows the locked ones.
 * The comment on each says what earns it; the pod's own facts decide, and only completed outcomes count. Each is a moment where something
 * real happened for the person: no streak, no count that climbs, no time of day, nothing for using a feature.
 */
export const STICKERS: readonly Sticker[] = Object.freeze([
  sticker("hello-kept-words", "hello", "paper"), // The recovery words were saved (claimed by the device that saw it).
  sticker("hello-connected", "hello", "paper", "providers:1"), // The first account connected.
  sticker("hello-imported", "hello", "paper"), // An import brought at least one note.
  sticker("hello-feed", "hello", "paper", "feed"), // The person set what their feed is about.
  sticker("day-sent", "everyday", "foil", "action:send"), // The first email sent through an approval.
  sticker("day-routine", "everyday", "paper"), // The first routine signed.
  sticker("day-while-away", "everyday", "paper"), // A routine ran and ended well.
  sticker("day-bagged", "everyday", "foil", "action:purchase"), // A purchase carried out.
  sticker("day-penciled", "everyday", "paper", "action:event"), // A calendar event made.
  sticker("day-done", "everyday", "paper"), // A background run (a Thing) ended done.
  sticker("mem-noted", "memory", "paper"), // The first note kept, by anyone.
  sticker("mem-page-one", "memory", "paper"), // The first Mepedia page with an article.
  sticker("mem-house-rules", "memory", "paper"), // The person first set what their Sylo keeps.
  sticker("mem-kept-current", "memory", "paper"), // Their Sylo wrote a page's article again as its facts changed.
  sticker("link-mac", "connections", "foil", "hosts"), // A Mac linked as a device host.
]);

/**
 * The stickers that were shipped and are no longer awarded or offered. A book keeps an earned id for good, so each stays here with its pack,
 * its finish and its source as it was: a book that holds one still reads it, draws it and words it, and an older app that offers it still
 * knows it. Nothing awards one, no server offers one, and a device never celebrates one again. An id is moved here, never deleted or
 * renamed; moving one back to `STICKERS` makes it earnable again, with a `STICKERS_CATALOG_VERSION` bump so the sweep looks again.
 */
export const RETIRED_STICKERS: readonly Sticker[] = Object.freeze([
  sticker("hello-named", "hello", "paper"), // Your Sylo was given a name.
  sticker("hello-autonomy", "hello", "paper", "autonomy"), // The person first chose how much their Sylo does on its own.
  sticker("hello-first-words", "hello", "foil"), // The person's first message.
  sticker("hello-introduced", "hello", "paper"), // The person said what they'd like to be called.
  sticker("day-looked-up", "everyday", "paper"), // A web search or read, in a turn the person's message started.
  sticker("day-your-yes", "everyday", "paper"), // The first approval whose signature checked.
  sticker("day-card", "everyday", "paper", "wallet"), // A payment card added to the wallet.
  sticker("day-ran-now", "everyday", "paper"), // A routine run when the person asked, ended well.
  sticker("tog-side-chat", "together", "paper"), // The person's message in a side chat.
  sticker("tog-replied", "together", "paper"), // The person's message replying to (quoting) one of their Sylo's.
  sticker("tog-steered", "together", "foil"), // The person's message steering a run that was still going.
  sticker("tog-reacted", "together", "paper"), // The person reacted to a message (the one sticker a reaction of theirs earns).
  sticker("tog-sylo-reacted", "together", "paper"), // Their Sylo reacted to one of the person's messages.
  sticker("tog-pinned", "together", "paper"), // The person pinned a side chat.
  sticker("mem-your-words", "memory", "paper"), // A note the person wrote themselves.
  sticker("mem-ten", "memory", "paper"), // Ten live notes.
  sticker("mem-hundred", "memory", "foil"), // A hundred live notes.
  sticker("mem-small-world", "memory", "paper"), // Ten subjects in use.
  sticker("mem-big-world", "memory", "holo"), // Fifty subjects in use.
  sticker("mem-thousand", "memory", "holo"), // A thousand live notes.
  sticker("mem-world-born", "memory", "paper"), // The first subject in use: the globe's first point.
  sticker("mem-just-so", "memory", "paper"), // The person corrected a note.
  sticker("mem-your-page", "memory", "paper"), // The person wrote a Mepedia page's article themselves.
  sticker("mem-shelf", "memory", "foil"), // Ten Mepedia pages.
  sticker("link-gmail", "connections", "paper", "provider:gmail"), // Gmail connected.
  sticker("link-outlook", "connections", "paper", "provider:outlook"), // Outlook connected.
  sticker("link-three", "connections", "foil", "providers:3"), // Three live connections at once.
  sticker("beat-three", "rhythm", "paper"), // Three days in a row.
  sticker("beat-week", "rhythm", "foil"), // Seven days in a row.
  sticker("beat-month", "rhythm", "holo"), // Thirty days in a row.
  sticker("beat-two-weeks", "rhythm", "foil"), // Fourteen days in a row.
  sticker("beat-ten-days", "rhythm", "paper"), // Ten days together, in a row or not.
  sticker("beat-weekend", "rhythm", "paper"), // A Saturday and the Sunday after.
  sticker("sec-night-owl", "secret", "holo"), // A message between midnight and four, the person's time.
  sticker("sec-early-bird", "secret", "holo"), // A message between five and seven.
  sticker("sec-second-thoughts", "secret", "foil"), // A forgotten note put back.
  sticker("sec-hold-on", "secret", "foil"), // The person stopped a running turn or run.
  sticker("sec-not-that-one", "secret", "foil"), // The person declined an approval.
  sticker("sec-one-year", "secret", "holo"), // A message a year or more after the first.
  sticker("sec-all-in", "secret", "holo"), // The person set the level to Transcendence.
  sticker("sec-full-set", "secret", "holo"), // Every sticker a pack offers, earned (any pack but this one).
  sticker("sec-new-year", "secret", "foil"), // A message on New Year's Day, the person's time.
]);

/**
 * The stickers a device may claim with `sticker_claim`: facts only a device witnesses, so your Sylo has nothing of its own to award them
 * from. Today one, the recovery words saved. A modified client could claim it; the cost is a sticker in the person's own book, nothing more.
 * Every other sticker your Sylo awards from what it committed itself.
 */
export const CLAIMABLE_STICKERS: readonly string[] = Object.freeze(["hello-kept-words"]);

/** Every sticker ever shipped, retired ones last: what a book may hold, so what the words and the art must cover. */
export const EVERY_STICKER: readonly Sticker[] = Object.freeze([...STICKERS, ...RETIRED_STICKERS]);

const BY_ID: ReadonlyMap<string, Sticker> = new Map(EVERY_STICKER.map((each) => [each.id, each]));
const RETIRED_IDS: ReadonlySet<string> = new Set(RETIRED_STICKERS.map((each) => each.id));

/**
 * The sticker of id `id`, retired ones included (a book that holds one reads it as before), if the catalog has one. A book may hold ids
 * this catalog doesn't know (a newer one's): keep them, never drop them.
 */
export function stickerFor(id: string): Sticker | undefined {
  return BY_ID.get(id);
}

/** Whether `id` is a sticker that is no longer awarded or offered: one a book may still hold, earned before. */
export function isRetired(id: string): boolean {
  return RETIRED_IDS.has(id);
}

/** The stickers still awarded in `pack`, in the book's order. */
export function stickersIn(pack: StickerPack): readonly Sticker[] {
  return STICKERS.filter((each) => each.pack === pack);
}

/** Whether a device may claim the sticker of id `id` (anything else is refused `not_claimable`). */
export function isClaimable(id: string): boolean {
  return CLAIMABLE_STICKERS.includes(id);
}
