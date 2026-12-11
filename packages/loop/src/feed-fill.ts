// What an edition draws on when its own topics gave too few stories: the subjects in the person's notes it did not plan for, the same subjects
// asked another way (a report, a launch, a study), and local news where the person's brief allows a place in a search. The day's general news
// is only for a person whose notes say nothing: for anyone else a short edition stays short rather than fill with what they did not ask for.
// Pure: the items come out as plan items, so the same checks and the same writer take them.

import type { FeedBasis, FeedTopicKey } from "@sylo/protocol/client/feed";
import { FEED_TOPIC_LABEL_MAX, FEED_WHY_DAY, FEED_WHY_LOCAL, feedWhyNotes } from "@sylo/protocol/client/feed";
import type { PlanInterest, PlanItem } from "./feed-plan.ts";

/** What the fill may draw on. */
export interface FillSource {
  /** The subjects in the person's notes, any order. */
  readonly interests: readonly PlanInterest[];
  /** The ids of the pages the plan already rests on. */
  readonly used: ReadonlySet<string>;
  /** The person's city, for a local item. */
  readonly city: string | undefined;
  /** The items the plan itself asked about: a person whose subjects are not pages of their own (what they said in chat) is filled from these, not from the day's news. */
  readonly planned?: readonly PlanItem[];
}

/** Stories that have something new at any hour, one query each, in the order they are tried: topics, never "the news", which a search answers with digests. Used only for a person with no subjects in their notes and no topic of the plan's own. */
const EVERGREEN: readonly { readonly topic: string; readonly icon: FeedTopicKey; readonly query: string; readonly angle: string }[] = [
  { topic: "Science this week", icon: "science", query: "scientists discover", angle: "A discovery or result from this week" },
  { topic: "Technology today", icon: "tech", query: "technology breakthrough", angle: "The biggest technology story today" },
  { topic: "In the world today", icon: "world", query: "world leaders", angle: "The biggest story in the world today" },
  { topic: "Business today", icon: "business", query: "global economy", angle: "The business story of the day" },
  { topic: "Space", icon: "space", query: "space mission", angle: "What is happening in space this week" },
  { topic: "Health", icon: "health", query: "health study researchers", angle: "A study or finding from this week" },
];

const FROM_NOTES = 2;
/** The subjects in a person's notes that are the app itself ("Your Sylo", "Sylo (product)", "Pod"): there is no news about them to fill a feed with. */
const OWN_SUBJECT = /\bsylo\b|\(product\)|^pod$/iu;
/** The ways a subject is asked again once its plain query is spent, one for each round: each is a different slice of the same subject's news. */
const ANOTHER_WAY = ["report", "launch", "study", "market"] as const;
/** The most items a round of fill holds. */
export const FILL_ITEMS_MAX = 3;

function label(text: string): string {
  return text.length <= FEED_TOPIC_LABEL_MAX ? text : `${text.slice(0, FEED_TOPIC_LABEL_MAX - 1).trimEnd()}…`;
}

function ofNotes(interest: PlanInterest): PlanItem {
  const basis: FeedBasis[] = [{ kind: "interest", page: interest.pageId }];
  return {
    topic: label(interest.name),
    icon: "spark",
    queries: [`${interest.name} news`],
    angle: `What is new with ${interest.name}`,
    whyDraft: feedWhyNotes(interest.name),
    basis,
    scope: "yours",
  };
}

function ofCity(city: string): PlanItem {
  return {
    topic: label(`Around ${city}`),
    icon: "city",
    queries: [`${city} news today`],
    angle: `What is happening in ${city} today`,
    whyDraft: FEED_WHY_LOCAL,
    basis: [{ kind: "local", place: city }],
    scope: "adjacent",
  };
}

function ofDay(each: (typeof EVERGREEN)[number]): PlanItem {
  return {
    topic: each.topic,
    icon: each.icon,
    queries: [each.query],
    angle: each.angle,
    whyDraft: FEED_WHY_DAY,
    basis: [{ kind: "brief" }],
    scope: "general",
  };
}

/**
 * The items for fill round `round` (1 or 2): up to two subjects from the notes the plan did not use, heaviest first; a local item in the first round
 * when the person has a city; then the heaviest subjects asked another way (a different one each round); and, for a person whose notes have no
 * subject, the day's evergreen items. A query in `asked` (lower-cased) is never offered twice.
 */
export function fillItems(source: FillSource, asked: ReadonlySet<string>, round: number): PlanItem[] {
  const items: PlanItem[] = [];
  const add = (item: PlanItem, room: number): void => {
    const query = (item.queries[0] ?? "").toLowerCase();
    if (items.length < room && !asked.has(query) && !items.some((each) => each.queries[0]?.toLowerCase() === query)) {
      items.push(item);
    }
  };
  const heaviest = source.interests.filter((each) => !OWN_SUBJECT.test(each.name)).sort((a, b) => b.importance - a.importance);
  for (const interest of heaviest.filter((each) => !source.used.has(each.pageId)).slice(0, FROM_NOTES * 2)) {
    add(ofNotes(interest), FROM_NOTES);
  }
  if (round === 1 && source.city !== undefined) {
    add(ofCity(source.city), FILL_ITEMS_MAX);
  }
  const way = ANOTHER_WAY[(round - 1) % ANOTHER_WAY.length] ?? "report";
  for (const interest of heaviest) {
    add({ ...ofNotes(interest), queries: [`${interest.name} ${way}`] }, FILL_ITEMS_MAX);
  }
  const planned = heaviest.length === 0 ? (source.planned ?? []).filter((each) => each.scope !== "general") : [];
  for (const item of planned) {
    const plain = (item.queries[0] ?? "").replace(/\s+news$/iu, "").trim();
    if (plain !== "") {
      add({ ...item, queries: [`${plain} ${way}`] }, FILL_ITEMS_MAX);
    }
  }
  for (const each of heaviest.length === 0 && planned.length === 0 ? EVERGREEN : []) {
    add(ofDay(each), FILL_ITEMS_MAX);
  }
  return items;
}
