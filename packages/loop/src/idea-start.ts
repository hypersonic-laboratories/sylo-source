// The getting-started ideas: things your Sylo does, offered to a person it has just met, written here by code and never by a model. Three of them start a
// routine when tapped (a morning brief of the inbox, once email is connected; a daily news briefing; a watch for deals), the others bring over what
// another AI knows and make a visual page. Each rests on
// nothing of theirs (`start`), so a sheet says it is a place to begin. They are made only while a person has few ideas of their own, one at a time
// until each has been taken up or turned down, and never at a cost. Setting up an account is the to-do list's, not these: an idea here is a thing
// done for the person, with the value as its headline.

import { START_TITLES } from "@sylo/protocol/client/ideas";
import type { IdeaCandidate } from "./idea-choose.ts";

/** The most getting-started ideas a list holds at once. */
export const START_MAX = 5;

const START: readonly IdeaCandidate[] = [
  {
    section: "time",
    icon: "work",
    title: START_TITLES.email,
    body: "Once it's connected I read your inbox and send you the few things worth your attention, every morning.",
    why: "Most of what is waiting on someone sits in their inbox, and a morning brief is the quickest way for me to be useful.",
    does: [{ name: "A morning brief", line: "Every morning, what matters in your inbox. Nothing is sent without your OK." }],
    basis: [{ kind: "start", line: "Getting started" }],
    topic: "Getting started",
    storyKey: "start-email-brief",
    days: 14,
  },
  {
    section: "time",
    icon: "newspaper",
    title: START_TITLES.news,
    body: "Tell me the topics you follow and I'll set up a short news briefing that arrives every morning.",
    why: "A daily briefing on what you care about is something I can run by myself, once you say what.",
    does: [{ name: "A daily news briefing", line: "A few lines on each topic you follow, every morning." }],
    basis: [{ kind: "start", line: "Getting started" }],
    topic: "Getting started",
    storyKey: "start-news-brief",
    days: 14,
  },
  {
    section: "shopping",
    icon: "deal",
    title: START_TITLES.deals,
    body: "Name what you're after and I'll keep an eye out for discounts, then tell you when one turns up.",
    why: "Watching for a deal is the kind of thing I can do for you without you checking.",
    does: [{ name: "An alert for each deal", line: "When something you named goes on sale, with the price." }],
    basis: [{ kind: "start", line: "Getting started" }],
    topic: "Getting started",
    storyKey: "start-deals",
    days: 14,
  },
  {
    section: "projects",
    icon: "ai",
    title: START_TITLES.import,
    body: "Its memories come across in a minute, so I don't start from nothing.",
    why: "You may have spent months teaching another AI about yourself, and I can start from that.",
    does: [{ name: "A page of you, to read and fix", line: "Everything you bring, for you to read, fix or remove." }],
    basis: [{ kind: "start", line: "Getting started" }],
    topic: "Getting started",
    storyKey: "start-import",
    days: 14,
  },
  {
    section: "projects",
    icon: "newspaper",
    title: START_TITLES.deepDive,
    body: "Pick a topic. I'll read up and lay it out as a page you can open and keep.",
    why: "A page from me is the quickest way to see what I make, and it takes one topic from you.",
    does: [{ name: "A visual page", line: "Laid out to read, with pictures, and kept in your Library." }],
    basis: [{ kind: "start", line: "Getting started" }],
    topic: "Getting started",
    storyKey: "start-deep-dive",
    days: 14,
  },
];

// What a person's own words already say, so a starter that offers the same need is not shown: a starter is for a person the Sylo has nothing
// from, and one that repeats what they wrote reads as not having listened.
const COVERED: Readonly<Record<string, RegExp>> = {
  // a morning briefing, of the news or of the inbox, they already ask for
  "start-news-brief":
    /\b(?:(?:morning|daily)\s+(?:news\s+)?(?:brief(?:ing)?|digest|roundup|summary)|news\s+(?:brief(?:ing)?|digest|roundup)|brief\s+me\s+(?:each|every)\s+morning)\b/iu,
  // deals they already want watched
  "start-deals":
    /\b(?:(?:watch|track)(?:ing)?\s+(?:for\s+|the\s+)?(?:deals?|discounts?|sales?|prices?)|price\s+(?:drop|alert|watch)|(?:deals?|discounts?)\s+(?:on|for)|wait(?:ing)?\s+for\s+\S+(?:\s+\S+){0,4}\s+to\s+(?:drop|go\s+on\s+sale))\b/iu,
};

/**
 * The story keys of the getting-started ideas whose need is already met: by the person's own words or ideas (`said`), or, for bringing over another AI's
 * memories, by an import that is done or was skipped in the guided start (`imported`), and, for the morning brief of the inbox, by an email account
 * already connected (`mail`): that one is offered only to a person whose email is not.
 */
export function coveredStarts(said: readonly string[], imported = false, mail = false): ReadonlySet<string> {
  const words = said.join("\n");
  const keys = Object.entries(COVERED).flatMap(([key, pattern]) => (pattern.test(words) ? [key] : []));
  return new Set([...keys, ...(imported ? ["start-import"] : []), ...(mail ? ["start-email-brief"] : [])]);
}

/**
 * The getting-started ideas to offer, given how many ideas of the person's own the list holds (`personal`) and the story keys already made
 * (`have`: on offer now, or taken up or turned down within the days an idea is kept). None once six of their own are there; two of the five
 * from three; all five before. Those already made are never offered again, nor one whose need the person's own words (`said`: their notes, chat
 * lines and to-dos, and the ideas of their own on offer) already name, nor the import once one has been done or skipped.
 */
export function startCandidates(personal: number, have: ReadonlySet<string>, said: readonly string[] = [], imported = false, mail = false): IdeaCandidate[] {
  let room = START_MAX;
  if (personal >= 6) {
    room = 0;
  } else if (personal >= 3) {
    room = 2;
  }
  const covered = coveredStarts(said, imported, mail);
  return START.filter((idea) => !have.has(idea.storyKey) && !covered.has(idea.storyKey)).slice(0, room);
}
