/**
 * The stickers' words, one source for the whole app: each pack's name, and what each sticker is called and how it was earned, in Sylo's own voice ("I" is your Sylo, "you" the person): a name of a few words and
 * one line. The line is in the past for an earned sticker ("You connected your first account.") and in the present for a locked one, saying
 * what earns it ("You connect your first account."). A secret sticker says nothing of itself until it's earned; an id this app doesn't know
 * (a newer catalog's) is "A newer sticker", never a blank.
 *
 * The catalog (@sylo/protocol/client/stickers) holds ids only, so nothing on the wire says more than an id; the words live here, in the app.
 * A test fails when the catalog gains a sticker without words here (words.test.ts). Kept short on purpose: the book shows the name, the
 * detail and the celebration show the line, the export's README lists the names.
 *
 * Pure data and plain functions, with no React and nothing from features/: the art (features/stickers/art), the book, the celebration and
 * the data export (core/export) all read it.
 */

import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import type { StickerPack } from "@sylo/protocol/client/stickers";

/** The same shape with every message turned into the string it says now. */
type Localized<T> = T extends MessageDescriptor ? string : T extends object ? { readonly [K in keyof T]: Localized<T[K]> } : T;

/**
 * Words kept as messages and read through getters: an access says the words in the language on screen at that moment, so these tables
 * keep their shape (`PACK_NAMES[pack]`, `BOOK_WORDS.empty`) though they are built once at import, before any language is chosen.
 */
function localized<T extends object>(table: T): Localized<T> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(table)) {
    const value = (table as Record<string, unknown>)[key];
    const isMessage = typeof value === "object" && value !== null && "id" in value;
    const nested = typeof value === "object" && value !== null && !isMessage ? localized(value) : undefined;
    Object.defineProperty(out, key, { enumerable: true, get: () => (isMessage ? i18n._(value as MessageDescriptor) : (nested ?? value)) });
  }
  return out as Localized<T>;
}

/** How a sticker is shown: earned (the creature, the prop, the finish), locked (a silhouette to earn), or secret (a "?" slot). */
export type StickerState = "earned" | "locked" | "secret";

/** Each pack's name, as the book's shelves and the export say it. */
export const PACK_NAMES: Readonly<Record<StickerPack, string>> = localized({
  hello: msg`Hello`,
  everyday: msg`Everyday`,
  together: msg`Together`,
  memory: msg`Memory`,
  connections: msg`Connections`,
  rhythm: msg`Rhythm`,
  secret: msg`Secret`,
});

/** A sticker's name and its two lines: how it was earned (past) and what earns it (present). */
export type StickerWords = { readonly name: string; readonly earned: string; readonly locked: string };

/** Every catalog sticker's words, by id. */
export const STICKER_WORDS: Readonly<Record<string, StickerWords>> = localized({
  // Hello
  "hello-named": { name: msg`It has a name`, earned: msg`You gave me a name.`, locked: msg`You give me a name.` },
  "hello-kept-words": { name: msg`Safe keeping`, earned: msg`You saved your recovery words.`, locked: msg`You save your recovery words.` },
  "hello-connected": { name: msg`Plugged in`, earned: msg`You connected your first account.`, locked: msg`You connect your first account.` },
  "hello-imported": { name: msg`Moved in`, earned: msg`You brought your memory over.`, locked: msg`You bring your memory over.` },
  "hello-autonomy": { name: msg`Your call`, earned: msg`You chose how much I do on my own.`, locked: msg`You choose how much I do on my own.` },
  "hello-first-words": { name: msg`First words`, earned: msg`You sent me your first message.`, locked: msg`You send me your first message.` },
  "hello-introduced": { name: msg`Nice to meet you`, earned: msg`You told me what to call you.`, locked: msg`You tell me what to call you.` },
  "hello-feed": { name: msg`Morning read`, earned: msg`You told me what your feed is about.`, locked: msg`You tell me what your feed is about.` },
  // Everyday
  "day-looked-up": { name: msg`Looked it up`, earned: msg`I searched the web for you.`, locked: msg`I search the web for you.` },
  "day-your-yes": { name: msg`Your yes`, earned: msg`You approved something I asked.`, locked: msg`You approve something I ask.` },
  "day-sent": { name: msg`Sent!`, earned: msg`I sent your first email.`, locked: msg`I send your first email.` },
  "day-routine": { name: msg`Like clockwork`, earned: msg`You set up your first routine.`, locked: msg`You set up a routine.` },
  "day-while-away": { name: msg`While you were away`, earned: msg`A routine ran for you.`, locked: msg`A routine runs for you.` },
  "day-bagged": { name: msg`Bagged it`, earned: msg`I bought something for you.`, locked: msg`I buy something for you.` },
  "day-card": { name: msg`Card in the wallet`, earned: msg`You added a payment card.`, locked: msg`You add a payment card.` },
  "day-penciled": { name: msg`Penciled in`, earned: msg`I put something in your calendar.`, locked: msg`I add something to your calendar.` },
  "day-ran-now": { name: msg`Right now`, earned: msg`A routine ran when you asked.`, locked: msg`A routine runs when you ask.` },
  "day-done": { name: msg`Off your plate`, earned: msg`I finished a task for you.`, locked: msg`I finish a task for you.` },
  // Together
  "tog-side-chat": { name: msg`On the side`, earned: msg`You talked to me in a side chat.`, locked: msg`You talk to me in a side chat.` },
  "tog-replied": { name: msg`Quote me`, earned: msg`You replied to something I said.`, locked: msg`You reply to something I say.` },
  "tog-steered": { name: msg`Change of plan`, earned: msg`You steered me mid-task.`, locked: msg`You steer me mid-task.` },
  "tog-reacted": { name: msg`Felt that`, earned: msg`You reacted to a message.`, locked: msg`You react to a message.` },
  "tog-sylo-reacted": { name: msg`Right back at you`, earned: msg`I reacted to your message.`, locked: msg`I react to your message.` },
  "tog-pinned": { name: msg`Pinned`, earned: msg`You pinned a side chat.`, locked: msg`You pin a side chat.` },
  // Memory
  "mem-noted": { name: msg`Noted`, earned: msg`I kept my first fact about you.`, locked: msg`I keep my first fact about you.` },
  "mem-your-words": { name: msg`In your words`, earned: msg`You wrote a fact yourself.`, locked: msg`You write a fact yourself.` },
  "mem-ten": { name: msg`Ten things`, earned: msg`I learned ten things about you.`, locked: msg`I learn ten things about you.` },
  "mem-hundred": { name: msg`A hundred things`, earned: msg`I learned a hundred things about you.`, locked: msg`I learn a hundred things about you.` },
  "mem-page-one": { name: msg`Page one`, earned: msg`Your Mepedia got its first page.`, locked: msg`Your Mepedia gets its first page.` },
  "mem-small-world": {
    name: msg`Small world`,
    earned: msg`Your world grew to ten people, places and things.`,
    locked: msg`Your world grows to ten people, places and things.`,
  },
  "mem-big-world": {
    name: msg`Big world`,
    earned: msg`Your world grew to fifty people, places and things.`,
    locked: msg`Your world grows to fifty people, places and things.`,
  },
  "mem-house-rules": { name: msg`House rules`, earned: msg`You told me what to keep.`, locked: msg`You tell me what to keep.` },
  "mem-thousand": {
    name: msg`A thousand things`,
    earned: msg`I learned a thousand things about you.`,
    locked: msg`I learn a thousand things about you.`,
  },
  "mem-world-born": {
    name: msg`A world begins`,
    earned: msg`Your world got its first person, place or thing.`,
    locked: msg`Your world gets its first person, place or thing.`,
  },
  "mem-just-so": { name: msg`Just so`, earned: msg`You corrected a fact.`, locked: msg`You correct a fact.` },
  "mem-your-page": { name: msg`Your own page`, earned: msg`You wrote a Mepedia page yourself.`, locked: msg`You write a Mepedia page yourself.` },
  "mem-kept-current": {
    name: msg`Kept current`,
    earned: msg`I updated an article as your facts changed.`,
    locked: msg`I update an article as your facts change.`,
  },
  "mem-shelf": { name: msg`A shelf of pages`, earned: msg`Your Mepedia grew to ten pages.`, locked: msg`Your Mepedia grows to ten pages.` },
  // Connections
  "link-gmail": { name: msg`Gmail`, earned: msg`You connected Gmail.`, locked: msg`You connect Gmail.` },
  "link-outlook": { name: msg`Outlook`, earned: msg`You connected Outlook.`, locked: msg`You connect Outlook.` },
  "link-mac": { name: msg`Hands on`, earned: msg`You linked your Mac.`, locked: msg`You link your Mac.` },
  "link-three": { name: msg`Well connected`, earned: msg`You connected three accounts at once.`, locked: msg`You connect three accounts at once.` },
  // Rhythm
  "beat-three": { name: msg`Three in a row`, earned: msg`We talked three days in a row.`, locked: msg`We talk three days in a row.` },
  "beat-week": { name: msg`A week of us`, earned: msg`We talked seven days in a row.`, locked: msg`We talk seven days in a row.` },
  "beat-month": { name: msg`A month of us`, earned: msg`We talked thirty days in a row.`, locked: msg`We talk thirty days in a row.` },
  "beat-two-weeks": { name: msg`Two weeks of us`, earned: msg`We talked fourteen days in a row.`, locked: msg`We talk fourteen days in a row.` },
  "beat-ten-days": { name: msg`Ten good days`, earned: msg`We talked on ten different days.`, locked: msg`We talk on ten different days.` },
  "beat-weekend": { name: msg`Weekend together`, earned: msg`We talked all weekend.`, locked: msg`We talk all weekend.` },
  // Secret: the locked lines are never shown (a secret sticker is a "?" until earned); they are here so every sticker reads the same way.
  "sec-night-owl": { name: msg`Night owl`, earned: msg`You wrote me between midnight and four.`, locked: msg`You write me between midnight and four.` },
  "sec-early-bird": { name: msg`Early bird`, earned: msg`You wrote me between five and seven.`, locked: msg`You write me between five and seven.` },
  "sec-second-thoughts": { name: msg`Second thoughts`, earned: msg`You put a fact back.`, locked: msg`You put a fact back.` },
  "sec-hold-on": { name: msg`Hold on`, earned: msg`You stopped me mid-task.`, locked: msg`You stop me mid-task.` },
  "sec-not-that-one": { name: msg`Not that one`, earned: msg`You said no to something I asked.`, locked: msg`You say no to something I ask.` },
  "sec-one-year": { name: msg`One year`, earned: msg`A year since your first words.`, locked: msg`A year since your first words.` },
  "sec-all-in": { name: msg`All in`, earned: msg`You let me do the most on my own.`, locked: msg`You let me do the most on my own.` },
  "sec-full-set": { name: msg`Full set`, earned: msg`You filled a whole pack.`, locked: msg`You fill a whole pack.` },
  "sec-new-year": { name: msg`Happy new year`, earned: msg`You wrote me on New Year’s Day.`, locked: msg`You write me on New Year’s Day.` },
});

/** What a secret sticker says before it's earned. */
export const SECRET_WORDS = localized({ name: msg`Secret sticker`, line: msg`Keep going. It’ll find you.` });
/** What a sticker this app doesn't know says (earned on a newer version of Sylo). */
export const NEWER_WORDS = localized({ name: msg`A newer sticker`, line: msg`Update the app to see this one.` });

/** The name and the one line to show for sticker `id` as it stands: earned (past), locked (present), secret (nothing of itself). */
export function wordsFor(id: string, state: StickerState): { name: string; line: string } {
  if (state === "secret") {
    return { ...SECRET_WORDS };
  }
  // an own key only: an id is the pod's, and "toString" must not find Object's
  const words = Object.hasOwn(STICKER_WORDS, id) ? STICKER_WORDS[id] : undefined;
  if (!words) {
    return { ...NEWER_WORDS };
  }
  return { name: words.name, line: state === "earned" ? words.earned : words.locked };
}

/**
 * The sticker's name and how it was earned, as one sentence: "Plugged in. You connected your first account." What a celebration's first
 * card says under "Your first sticker!", and what a screen reader hears as any celebration opens.
 */
export function earnedSentence(id: string): string {
  const { name, line } = wordsFor(id, "earned");
  // a name that ends a sentence of its own ("Sent!") takes no full stop
  return `${/[.!?]$/.test(name) ? name : `${name}.`} ${line}`;
}

/**
 * The book's own words (Your Sylo → Stickers, and a sticker's sheet): the line an empty book shows under its silhouettes, the shelf an
 * id this app doesn't know sits on, and the captions a locked sticker's sheet carries.
 */
export const BOOK_WORDS = localized({
  empty: msg`A sticker turns up here when something good happens between us.`,
  newerShelf: msg`Newer`,
  /** Said before a date ("Earned October 14, 2026"). */
  earned: msg`Earned`,
});

/** What a locked sticker's one button says, by where it goes. */
export const GO_WORDS = localized({
  connect: msg`Connect an account`,
  import: msg`Import memory`,
  routine: msg`Set up a routine`,
  words: msg`Save my recovery words`,
  keeping: msg`Choose what I keep`,
  email: msg`Ask me to write one`,
  mac: msg`Link my Mac`,
  feed: msg`Open my feed`,
});

/** Where a locked sticker's button goes. */
export type GoId = keyof typeof GO_WORDS;

/** What a locked sticker's sheet says besides its name: how to earn it, what it brings the person, and the one place that leads there. */
export type StickerGuide = {
  /** What earns it, as a request ("Set up a routine."). */
  readonly how: string;
  /** What it is worth to the person, in a sentence or two, warm and plain. */
  readonly value: string;
  /** The button that goes where it can be earned; absent where it comes of using Sylo, or there is no place to go. */
  readonly go?: GoId;
};

/**
 * What the locked sheet says for each sticker worth earning (a sticker only ever offered locked reads from here). A sticker without an
 * entry here shows its present-tense line and nothing else. Never a streak, a count or a time of day: each is a moment where something
 * real happened for the person.
 */
export const STICKER_GUIDE: Readonly<Record<string, StickerGuide>> = localized({
  "hello-kept-words": {
    how: msg`Save your recovery words.`,
    value: msg`They’re your way back in if you ever lose your phone. Only you hold them.`,
    go: "words",
  },
  "hello-connected": {
    how: msg`Connect your first account.`,
    value: msg`Then I can help with what’s in your email, like a booking, a bill or a reply, whenever you ask.`,
    go: "connect",
  },
  "hello-imported": {
    how: msg`Bring your memory over from another app.`,
    value: msg`I’ll know you from the first day instead of starting from nothing, and you see everything that comes in.`,
    go: "import",
  },
  "hello-feed": {
    how: msg`Tell me what you want your feed to be about.`,
    value: msg`I’ll look for things worth your time, and you can change what it’s about whenever you like.`,
    go: "feed",
  },
  "day-sent": {
    how: msg`Ask me to send an email for you.`,
    value: msg`You say what you mean in a line, I word it, and nothing goes out until you’ve read it and said yes.`,
    go: "email",
  },
  "day-routine": {
    how: msg`Set up a routine.`,
    value: msg`Something you’d do by hand every week, I’ll do for you. You can pause it anytime.`,
    go: "routine",
  },
  "day-while-away": {
    how: msg`Let a routine run on its own.`,
    value: msg`Small jobs get done while you get on with your day, and the result is waiting when you’re back.`,
  },
  "day-done": {
    how: msg`Hand me something that takes a while.`,
    value: msg`I’ll work on it in the background and tell you when it’s done, so you don’t have to wait on it.`,
  },
  "day-bagged": {
    how: msg`Ask me to buy something for you.`,
    value: msg`I do the finding and the checking out. Nothing is spent until you say yes.`,
  },
  "day-penciled": {
    how: msg`Ask me to put something in your calendar.`,
    value: msg`Plans land on your calendar without you opening it.`,
  },
  "mem-noted": {
    how: msg`Chat with me and I’ll keep a fact about you.`,
    value: msg`Anything I remember is something you don’t have to say twice. You can read, fix or remove any fact.`,
  },
  "mem-page-one": {
    how: msg`Let your facts grow into a Mepedia page.`,
    value: msg`A page about a person, place or thing in your life, written from what I’ve learned and always yours to edit.`,
  },
  "mem-house-rules": {
    how: msg`Tell me what to keep and what to leave out.`,
    value: msg`You decide what I hold on to, so I never keep what you’d rather I didn’t.`,
    go: "keeping",
  },
  "mem-kept-current": {
    how: msg`Let a page keep itself up to date.`,
    value: msg`When something in your life changes, the page about it changes too, so what I know stays true.`,
  },
  "link-mac": {
    how: msg`Link your Mac.`,
    value: msg`I can open and use the apps on your computer for you, only while I’m working on something you asked for. You can unlink anytime.`,
    go: "mac",
  },
});

/** The guide for sticker `id`, if it has one (an own key only: an id is the pod's). */
export function guideFor(id: string): StickerGuide | undefined {
  return Object.hasOwn(STICKER_GUIDE, id) ? STICKER_GUIDE[id] : undefined;
}

/**
 * The celebration's own words: the very first sticker's title and the line that card adds (the book's introduction), and the tap from any
 * card to the book. The bust in Chat's header the sticker flies into also opens it.
 */
export const CELEBRATION_WORDS = localized({
  first: msg`Your first sticker!`,
  /** On the first card alone: what stickers are (they unlock nothing) and where the rest are. */
  about: msg`Stickers are keepsakes of what we do together. See them all in Your Sylo.`,
  /** The way from a card to the book. */
  seeAll: msg`See all`,
});

/**
 * How far along the collection is: under a celebrated sticker ("Memory pack: 3 of 10", then "14 of 52 collected"), and in the book's header
 * ("14 of 52", "collected" under it). Counts of what the book shows only (earned, plus what your Sylo offers): a dormant sticker is never
 * counted.
 */
export const PROGRESS_WORDS = {
  pack: (have: number, of: number, pack: string) => t`${pack} pack: ${have} of ${of}`,
  total: (have: number, of: number) => t`${have} of ${of} collected`,
  /** The celebration's one line, beside the pack's: the whole book, said in full. */
  totalLong: (have: number, of: number) => t`${have} of ${of} stickers collected`,
  get collected(): string {
    return t`collected`;
  },
};

/** What the routine button puts in Chat's composer (never sent: the person finishes it). */
export function routineStarter(): string {
  return t`Set up a routine`;
}
/** What the email button puts in Chat's composer. */
export function emailStarter(): string {
  return t`Write an email for me`;
}

/** The caption over what earns a locked sticker. */
export const SHEET_WORDS = localized({ how: msg`How to earn it` });
