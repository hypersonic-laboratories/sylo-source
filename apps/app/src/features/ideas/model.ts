/**
 * The pure part of Ideas: the sections and their pills, what a pill shows, the words of a source tag, and what Let's do it puts in the composer.
 * No React, no session: the tests hold it to the words.
 */
import { t } from "@lingui/core/macro";
import { type IdeaWire, ideaOrigin } from "@sylo/protocol/client/ideas";
import type { IdeasView } from "@sylo/protocol/client/ideas-held";

import { topicIconKey } from "../../ui/topic-icons";
import { askOf } from "./ask";
import type { Idea, IdeaOrigin, IdeaSection, IdeasPhase } from "./shape";

/** A pill: All, then one per section, in this order. */
export type Pill = "all" | IdeaSection;

export const PILLS: readonly { key: Pill; label: string }[] = [
  {
    key: "all",
    get label() {
      return t`All`;
    },
  },
  {
    key: "money",
    get label() {
      return t`Money`;
    },
  },
  {
    key: "time",
    get label() {
      return t`Time`;
    },
  },
  {
    key: "shopping",
    get label() {
      return t`Shopping`;
    },
  },
  {
    key: "people",
    get label() {
      return t`People`;
    },
  },
  {
    key: "health",
    get label() {
      return t`Health`;
    },
  },
  {
    key: "projects",
    get label() {
      return t`Projects`;
    },
  },
];

/** The pills that show: All always, a section only while it has an idea. */
export function pillsFor(ideas: readonly Idea[]): readonly { key: Pill; label: string }[] {
  const has = new Set(ideas.map((i) => i.section));
  return PILLS.filter((p) => p.key === "all" || has.has(p.key));
}

/** The ideas a pill shows. A pill whose section has no idea left shows All (a person who took the last Health idea is not left on an empty page). */
export function shownFor(ideas: readonly Idea[], pill: Pill): readonly Idea[] {
  if (pill === "all") return ideas;
  const mine = ideas.filter((i) => i.section === pill);
  return mine.length > 0 ? mine : ideas;
}

/** The pill that is lit: the one asked for while it has ideas, else All. */
export function litPill(ideas: readonly Idea[], pill: Pill): Pill {
  return pill === "all" || ideas.some((i) => i.section === pill) ? pill : "all";
}

/** The source tag's words and what a screen reader says for it. */
export const ORIGIN_WORDS: Record<IdeaOrigin, { tag: string; spoken: string }> = {
  email: {
    get tag() {
      return t`From your email`;
    },
    get spoken() {
      return t`from your email`;
    },
  },
  notes: {
    get tag() {
      return t`From what you've told me`;
    },
    get spoken() {
      return t`from what you've told me`;
    },
  },
  chat: {
    get tag() {
      return t`You said`;
    },
    get spoken() {
      return t`from what you said`;
    },
  },
  tasks: {
    get tag() {
      return t`On your list`;
    },
    get spoken() {
      return t`on your list`;
    },
  },
  start: {
    get tag() {
      return t`Getting started`;
    },
    get spoken() {
      return t`to get started`;
    },
  },
};

// A name keeps its first capital only when it is a name of someone or something: a word the idea's own words write with a capital inside a
// sentence (Kunwar, Lisbon). Any other starts with a small letter, as it stands in the middle of a sentence.
function properNouns(text: string): Set<string> {
  const out = new Set<string>();
  for (const sentence of text.split(/[.!?]+\s+/u)) {
    for (const word of sentence.split(/\s+/u).slice(1)) {
      const noun = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "").replace(/['’]s$/u, "");
      if (/^\p{Lu}/u.test(noun) && noun.length > 1) out.add(noun);
    }
  }
  return out;
}

function inSentence(name: string, nouns: ReadonlySet<string>): string {
  const first = (name.split(/\s+/u)[0] ?? "").replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "").replace(/['’]s$/u, "");
  const keeps = first === "I" || /^\p{Lu}{2,}$/u.test(first) || nouns.has(first);
  return keeps ? name : `${name.charAt(0).toLowerCase()}${name.slice(1)}`;
}

/**
 * What Let's do it puts in the composer: the idea itself is the reference over it, so the words only ask for it, the way the person would
 * ("Can you draft my reply to Kunwar?"), from the offer's own title. A title not in that shape is asked for by what it brings.
 */
export function draftFor(idea: Pick<Idea, "does"> & Partial<Pick<Idea, "title" | "body" | "why">>): string {
  const ask = idea.title === undefined ? undefined : askOf(idea.title);
  if (ask !== undefined) return ask;
  const nouns = properNouns([idea.title, idea.body, idea.why].filter((each) => each !== undefined).join(". "));
  const names = idea.does.map((d) => inSentence(d.name, nouns));
  if (names.length === 0) return t`Can you go ahead with this?`;
  const last = names[names.length - 1];
  const head = names.slice(0, -1).join(", ");
  const list = names.length === 1 ? last : t`${head} and ${last}`;
  return t`Can you go ahead with this? I'd like ${list}.`;
}

/** The phase the screen shows: a list with nothing on it is `empty` (an offline one keeps saying so). */
export function phaseOf(base: IdeasPhase, count: number): IdeasPhase {
  return count === 0 && (base === "ready" || base === "new") ? "empty" : base;
}

/** What a card says to a screen reader, in one go: the offer, what it rests on, and where it came from. */
export function cardSpoken(idea: Idea, now: number, when: (at: number, now: number) => string): string {
  const { title, body } = idea;
  const spoken = ORIGIN_WORDS[idea.origin].spoken;
  const ago = when(idea.at, now);
  const said = idea.origin === "start" ? t`${title}. ${body} ${spoken}.` : t`${title}. ${body} ${spoken}, ${ago}.`;
  return idea.rating === "up" ? `${said} ${t`You liked this.`}` : said;
}

/**
 * How many lines a card gives its offer and its body: two and four, until the person's text is large (from 1.3×): then
 * the card grows to hold the words, since a cut offer is no offer. Everything on a card scales; only the clamp is lifted.
 */
export function cardLines(fontScale: number): { title: number; body: number } {
  return fontScale >= 1.3 ? { title: 6, body: 10 } : { title: 2, body: 4 };
}

/** An idea as the list draws it, from the words your Sylo told. */
export function ideaOf(wire: IdeaWire): Idea {
  const first = wire.basis[0];
  return {
    id: wire.id,
    section: wire.section,
    icon: topicIconKey(wire.icon),
    title: wire.title,
    body: wire.body,
    origin: ideaOrigin(first?.kind ?? "note"),
    at: wire.createdAt,
    why: wire.why,
    basis: wire.basis.map((each) => each.line),
    does: wire.does.map(({ name, line }) => ({ name, line })),
    ...(wire.rating === "up" ? { rating: "up" as const } : {}),
  };
}

/**
 * Where the list stands, from the session's: a read in flight is `loading` (and a round going with nothing yet to show is too), a connection
 * that is not there or refused for now is `offline`, a Sylo with no ideas to give is honestly `empty`, and a list of only getting-started
 * ideas is `new`.
 */
export function phaseOfView(view: Pick<IdeasView, "status" | "generating">, ideas: readonly Pick<Idea, "origin">[]): IdeasPhase {
  switch (view.status) {
    case "idle":
    case "loading":
    case "locked":
      return "loading";
    case "offline":
    case "busy":
      return "offline";
    case "unavailable":
      return "empty";
    default:
      if (ideas.length === 0) return view.generating ? "loading" : "empty";
      return ideas.every((idea) => idea.origin === "start") ? "new" : "ready";
  }
}

/** Lets the clocks of the device and the edge differ by this much before a look that came a little early is asked again. */
const LOOK_SLACK_MS = 1_000;
/** After an ask that moved nothing (the edge still says wait), the next is no sooner than this, and each one after it twice as long, up to the cap. */
const LOOK_AGAIN_MS = 30_000;
const LOOK_AGAIN_MAX_MS = 600_000;

/**
 * How long until the open Ideas tab asks for the list again, so that your Sylo can begin the round it said it would: when it said it would look
 * again (`nextAt`), and no sooner than `LOOK_AGAIN_MS` after an ask that changed nothing, doubling with each (`asks` made for this `nextAt`, so an edge that keeps
 * saying wait, a clock apart from the device's, is not asked every second). Undefined when nothing was promised, or a round is going and ends with a list of its own.
 */
export function lookAgainIn(view: Pick<IdeasView, "nextAt" | "generating">, now: number, asks: number): number | undefined {
  if (view.generating || view.nextAt === undefined) return undefined;
  const wait = Math.max(0, view.nextAt - now) + LOOK_SLACK_MS;
  return asks === 0 ? wait : Math.max(wait, Math.min(LOOK_AGAIN_MAX_MS, LOOK_AGAIN_MS * 2 ** (asks - 1)));
}
