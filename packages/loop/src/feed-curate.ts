// What an edition of the Feed is held to before and after it is written, in code: which stories may be written from at all (not a press release, not
// a feed of stock alerts, about the item's topic), which are one event told by two publishers or again a day later, and how many posts of one theme an
// edition may hold. The model is asked for the same things in its instruction, but a model is not the check: these decide.
//
// Pure: no IO, no clock, no log. What a story's headline or snippet says is data here, compared and never obeyed.

import { trigramJaccard } from "./feed-dedup.ts";

/** The most posts of one theme in an edition. */
export const THEME_MAX = 2;

// ── The source ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Wire services that carry companies' own announcements, and the reposters of them: a press release is not news that something happened. */
const PRESS_HOSTS: readonly string[] = [
  "prnewswire.com",
  "prnewswire.co.uk",
  "businesswire.com",
  "globenewswire.com",
  "einpresswire.com",
  "accesswire.com",
  "accessnewswire.com",
  "prweb.com",
  "newswire.com",
  "openpr.com",
  "24-7pressrelease.com",
  "send2press.com",
  "issuewire.com",
  "prlog.org",
  "pr.com",
  "prfire.com",
  "newsfilecorp.com",
  "marketersmedia.com",
  "einnews.com",
  "digitaljournal.com",
  "bignewsnetwork.com",
  "pressat.co.uk",
  "pressreleasepoint.com",
  "mynewsdesk.com",
  "newsdirect.com",
  "presswire.com",
  "webwire.com",
  "financialcontent.com",
  "morningstar.com",
];

/** Stock-alert and automated-finance feeds, and other sites that rewrite headlines for search: not a story in anyone's words. */
const LOW_HOSTS: readonly string[] = [
  "marketbeat.com",
  "tipranks.com",
  "zacks.com",
  "simplywall.st",
  "insidermonkey.com",
  "gurufocus.com",
  "ainvest.com",
  "stocktwits.com",
  "stockhouse.com",
  "msn.com",
  "newsbreak.com",
  "dailyhunt.in",
  "flipboard.com",
  "pinterest.com",
  "reddit.com",
  "youtube.com",
  "facebook.com",
  "linkedin.com",
  "x.com",
  "twitter.com",
  "tiktok.com",
  "instagram.com",
  "quora.com",
  "medium.com",
  "wikipedia.org",
  "amazon.com",
  "ebay.com",
];

/** A headline or lead that says what it is. */
const PRESS_WORDS =
  /(?:^|[\s([/])(?:press release|pr newswire|prnewswire|business wire|businesswire|globe ?newswire|accesswire|ein presswire|newsfile|sponsored content|sponsored post|advertorial|partner content|paid post|\/prnewswire\/|\/pr newswire\/)(?:$|[\s)\]/:-])/iu;
/** A digest of many stories, not one: "Tech News Today, October 20", "Top 10 headlines", "Day in pics", a live blog. */
const ROUNDUP =
  /\b(?:news today|today'?s (?:top|news|headlines)|top \d+|day in pics|daily digest|morning briefing|evening briefing|news briefing|headlines|live updates?|live blog|newsletter|what you need to know|news roundup|week in review|in pictures)\b/iu;
/** A page that explains how to do something is not a story: documentation, a tutorial, a set-up guide. */
const NOT_NEWS = /\b(?:docs?|documentation|tutorial|setup guide|set-up guide|getting started|api reference|cheat ?sheet|changelog)\b/iu;
/** A dateline lead: "LONDON, Oct. 21, 2026 /PRNewswire/ --" or "NEW YORK, Oct 21 (GLOBE NEWSWIRE) -". */
const DATELINE = /^\s*[A-Z][A-Za-z .,'-]{2,40},\s+[A-Z][a-z]{2,8}\.?\s+\d{1,2}(?:,\s+\d{4})?\s*(?:\/|\(|--|—|–)/u;

function hostOf(address: string): string {
  try {
    return new URL(address).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return "";
  }
}

function onHost(host: string, list: readonly string[]): boolean {
  return list.some((each) => host === each || host.endsWith(`.${each}`));
}

/** What keeps a story from being written from, or undefined when nothing does. */
export type StoryFault = "press_release" | "low_quality" | "not_news" | "roundup" | "low_value";

// A story that is not news to anyone who opens a feed to be told what happened: a horoscope, the answer to a day's puzzle, a quiz, lottery numbers, a roundup of
// shopping deals, where to watch a game. They ran as the day's general headlines, from outlets that publish them every day; they are left out of the pool
// and of every pick. Matched on the headline (and the page's address), never on the body, so a story that mentions a puzzle in passing stays. A rule is the
// shape of the junk page, not a word that also turns up in real news ("MPs to quiz bosses", "a peace deal", "a bond coupon", "how to watch the eclipse").
const SIGNS = "aries|taurus|gemini|cancer|leo|virgo|libra|scorpio|sagittarius|capricorn|aquarius|pisces";
// A horoscope page: a sign beside "horoscope", "daily/your/weekly horoscope", "horoscope today/for/:", "your star sign", "zodiac signs", astrology and tarot
// readings. Never a bare "horoscope" ("Horoscope writer Mystic Meg dies"), and never "star signs" on its own: "Celtic star signs new five-year contract" is sport.
const HOROSCOPE = new RegExp(
  [
    `\\b(?:${SIGNS})\\b[^.]{0,25}\\bhoroscopes?\\b`,
    `\\b(?:daily|weekly|monthly|yearly|today'?s|tomorrow'?s|your|free|love|career|money)\\s+horoscopes?\\b`,
    `\\bhoroscopes?\\s*(?:[:|]|today\\b|tomorrow\\b|for\\b|this (?:week|month|year)\\b|predictions?\\b|forecast\\b)`,
    `\\bhoroscopes\\b`,
    `\\bzodiac signs?\\b`,
    `\\b(?:your|each|every|by|which) (?:star|zodiac) sign\\b`,
    `\\b(?:your|all 12|the 12) (?:star|zodiac) signs\\b`,
    `\\bstar signs? (?:ranked|compatibility|predictions?|horoscope)\\b`,
    `\\b(?:daily|weekly|monthly|today'?s|your)\\s+(?:astrology|tarot)\\b`,
    `\\b(?:astrology|tarot)\\s+(?:readings?|forecast|predictions?|today)\\b`,
  ].join("|"),
  "iu",
);
// "Wordle #1234", "Sudoku: the daily puzzle", "crossword answers": a puzzle's name with what a puzzle page carries; the NYT's two games that are also plain
// English only with the NYT, a number or an answer beside them
const PUZZLES: readonly RegExp[] = [
  /\b(?:wordle|quordle|sudoku|crosswords?|word ?search|spelling bee|daily jumble|letter boxed)\b[^.]{0,40}(?:\b(?:answers?|hints?|clues?|solutions?|today|puzzle|tips)\b|#\s?\d+)/iu,
  /\b(?:answers?|hints?|clues?|solutions?|today'?s)\b[^.]{0,30}\b(?:wordle|quordle|sudoku|crosswords?|word ?search|spelling bee|daily jumble|letter boxed)\b/iu,
  /\b(?:nyt|today'?s)\s+(?:connections|strands)\b/iu,
  /\b(?:connections|strands)\b[^.]{0,20}(?:#\s?\d+|\b(?:hints?|answers?)\b|\bspangram\b)/iu,
  /\b(?:hints?|answers?)\s+(?:and|&)\s+(?:answers?|hints?)\b|\btoday'?s (?:answers?|hints?)\b|\b(?:puzzle|crossword) (?:answers?|solutions?)\b/iu,
];
// "Quiz:", "quiz of the week", "news quiz", "take our quiz"; never the verb ("MPs to quiz bosses") and never "quiz show"
const QUIZ =
  /\bquiz\s*[:|]|\bquiz of the (?:week|day|month|year)\b|\b(?:news|weekly|daily|pop|sports?|picture|general knowledge|christmas|holiday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+quiz\b|\b(?:today'?s|other|weekly|daily|more)\s+quizzes\b|\b(?:take|try|play|test yourself)\b[^.]{0,30}\bquiz\b|\btrivia\b/iu;
// the numbers of a draw, not a story about a lottery ("Lottery results delayed", "Lottery winner sues state")
const LOTTERY =
  /\bwinning numbers\b|\b(?:lottery|lotto|powerball|mega millions|euromillions)\b[^.]{0,30}\b(?:numbers?|results?)\s+(?:for|on|today|tonight)\b|\b(?:numbers?|results?)\s+for\b[^.]{0,30}\b(?:lottery|lotto|powerball|mega millions|euromillions)\b/iu;
// a shopping roundup: "deals" (more than one) with something to buy or a sale event; a code to type at a till; "deal of the day"
const SHOPPING = /\b(?:prime day|black friday|cyber monday|right now|on sale|\d+% off|\$\d+ off|discounts?|lowest price)\b/iu;
const DEALS = /\bdeals\b/iu;
const DEALS_THIS_WEEK = /\b(?:best|top|biggest|early)\b[^.]{0,30}\bdeals\b[^.]{0,15}\b(?:this week|this weekend|today|now)\b/iu;
// "Best Dyson Vacuum Deals" is a shopping page, "Early talks on EU trade deals" is not: only "best" counts
const DEAL_PAGE =
  /\bdeals? (?:of the day|alert)\b|\b(?:coupon|promo|discount|voucher) codes?\b|\bbest\b[^.]{0,30}\bdeals\b|\bcoupons?\b[^.]{0,20}\d+% off|\d+% off\b[^.]{0,20}\bcoupons?\b/iu;
// what a food or shopping site publishes that is not news: its terms, prize draws, gift guides and "I tested" product pieces
const SHOP_NOISE =
  /^\s*terms (?:and|&) conditions\b|\benter (?:for|to) (?:a chance to )?win\b|\bsweepstakes\b|\bgift guide\b|\bbest gifts? for\b|^\s*i tested \d+/iu;
// where to watch a game: "How to watch Dodgers vs Yankees"; not "How to watch the eclipse" or a launch
const WHERE_TO_WATCH = /\b(?:how|where) to (?:watch|stream)\b[^.]{0,60}(?:\bvs\.?\s|\bv\s|\bversus\b|\btv channel\b|\bkick-?off\b)/iu;
// a section of a site made of these pages, as a whole path segment ("/horoscopes/aries"); never a word in a story's slug
const LOW_VALUE_PATH = /\/(?:horoscopes?|wordle|crosswords?|sudoku|quizzes|quiz|puzzles?|sweepstakes)(?:\/|$)/iu;

// An offer, not a story: a trip, ticket or package sold in the headline ("Miami Grand Prix tickets plus cruise ... from just £2,579"), a sale or a price cut, a
// sponsored or affiliate page. A price alone is news ("MacBook Pro could cost $2,899", "rises from $5 to $7"): it takes ad copy beside the price, a ticket or
// flight bundled with a stay, or the words of a promotion.
const SOLD = [
  "tickets?",
  "flights?",
  "holidays?",
  "cruises?",
  "packages?",
  "getaways?",
  "hotels?",
  "breaks?",
  "stays?",
  "resorts?",
  "vacations?",
  "bundles?",
  "memberships?",
  "subscriptions?",
  "mattress(?:es)?",
].join("|");
const PRICE = /[£$€]\s?\d/u.source;
const SELLING_PRICE = new RegExp(
  [
    `\\b(?:${SOLD})\\b[^.?!]{0,90}\\b(?:starting (?:at|from)|from (?:just |only |as little as |as low as )|(?:just|only|as little as|as low as))\\s*${PRICE}`,
    `\\bfrom (?:just|only|as little as|as low as) ${PRICE}`,
    `\\b(?:just|only|as little as|as low as) ${PRICE}[\\d,.]*\\s*(?:a|per|each|/)\\s?(?:month|mo|week|night|person|pp|year)\\b`,
  ].join("|"),
  "iu",
);
const BUNDLE_TRIP =
  /\b(?:tickets?|flights?)\s+(?:plus|and|\+|with)\s+(?:a |an )?(?:\w+\s+)?(?:cruise|hotel|holiday|stay|package|getaway|trip|break|resort)\b/iu;
const PROMOTION =
  /\b(?:book now|book today|shop now|buy now|order now|limited[- ]time offer|special offer|exclusive offer|while stocks last|start your free trial|hot deal|flash sale|clearance sale|sale ends|sale now on|save (?:up to )?[£$€]\d+|save up to \d+%|(?:get|take|save|extra|up to|enjoy) \d+% off|\d+% off (?:everything|sitewide|with|your|selected|all)|buy one,? get one|bogof|win a (?:holiday|trip|cruise|car|prize)|sponsored (?:content|post|by|links?)|paid partnership|brought to you by|affiliate links?)\b|^\s*sponsored\b|#ad\b/iu;
// a section of a site made of these pages, as a whole path segment
const OFFER_PATH =
  /\/(?:sponsored|advertorials?|advertisements?|partner-?content|brand-?voice|brand-?studio|paid-?content|promos?|promotions?|deals?|offers?|coupons?|vouchers?|travel-deals|holiday-deals|competitions?|giveaways?|bargains?)(?:\/|$)/iu;
const DEAL_HOSTS: readonly string[] = [
  "slickdeals.net",
  "dealnews.com",
  "retailmenot.com",
  "groupon.com",
  "hotukdeals.com",
  "couponfollow.com",
  "brads-deals.com",
  "dealsplus.com",
];

/** Whether a story is an offer for sale, an ad or a sponsored page, judged by its headline, its address and the way its summary opens; a news story that names a price is none. */
export function isOffer(story: { readonly title: string; readonly url: string; readonly description?: string | undefined }): boolean {
  let path = "";
  let host = "";
  try {
    const parsed = new URL(story.url);
    path = parsed.pathname;
    host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    // an address that does not parse is judged by its headline alone
  }
  const lead = (story.description ?? "").slice(0, 160);
  return (
    SELLING_PRICE.test(story.title) ||
    BUNDLE_TRIP.test(story.title) ||
    PROMOTION.test(story.title) ||
    OFFER_PATH.test(path) ||
    onHost(host, DEAL_HOSTS) ||
    SELLING_PRICE.test(lead) ||
    BUNDLE_TRIP.test(lead)
  );
}

/** Whether a story is one of the kinds of page that fill a feed without telling anyone anything: see above. */
export function lowValue(story: { readonly title: string; readonly url: string; readonly description?: string | undefined }): boolean {
  let path = "";
  try {
    path = new URL(story.url).pathname;
  } catch {
    // an address that does not parse is judged by its headline alone
  }
  const title = story.title;
  return (
    [HOROSCOPE, QUIZ, LOTTERY, DEAL_PAGE, DEALS_THIS_WEEK, SHOP_NOISE, WHERE_TO_WATCH, ...PUZZLES].some((each) => each.test(title)) ||
    (DEALS.test(title) && SHOPPING.test(title)) ||
    LOW_VALUE_PATH.test(path) ||
    isOffer(story)
  );
}

/** Whether a story is a press release or from a source that is not worth a post, judged by its address, its publisher and the way it opens. */
export function storyFault(story: { readonly title: string; readonly snippet: string; readonly source: string; readonly url: string }): StoryFault | undefined {
  const host = hostOf(story.url);
  if (
    onHost(host, PRESS_HOSTS) ||
    PRESS_WORDS.test(story.title) ||
    PRESS_WORDS.test(story.source) ||
    PRESS_WORDS.test(story.snippet.slice(0, 120)) ||
    DATELINE.test(story.snippet)
  ) {
    return "press_release";
  }
  if (onHost(host, LOW_HOSTS)) {
    return "low_quality";
  }
  if (ROUNDUP.test(story.title)) {
    return "roundup";
  }
  if (lowValue(story)) {
    return "low_value";
  }
  return NOT_NEWS.test(story.title) || host.startsWith("docs.") || /\/docs?\//u.test(story.url) ? "not_news" : undefined;
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const STOP = new Set(
  (
    "a about after again all also am an and any are as at be been before being between both but by can could did do does doing down during each even few for from further had has have having he her here hers him his how i if in into is it its just like may me more most my no nor not now of off on once one only or other our out over own per said same say says she should so some such than that the their them then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your " +
    "new news today latest update updates report reports week year years day days first last next amid after over says will could may set sets get gets got make makes made take takes took back new live watch read view see full more top best big how why what here"
  ).split(" "),
);

/** Words that name no topic by themselves: a story that shares only these with an item is not about it. */
const GENERIC = new Set(
  "news today latest update updates world global national local city weekly daily headlines top story stories breaking things happening events week this year best new the in".split(
    " ",
  ),
);

/** One word's key: lower-case, a plural or an -ing/-ed gone, the first six letters. "Agents", "agent's" and "agenting" are one. */
export function stemOf(word: string): string {
  const lower = word.toLowerCase().replace(/['’]s$/u, "");
  const bare = lower.length > 5 ? lower.replace(/(?:ing|ed|es|s|ly)$/u, "") : lower.replace(/s$/u, "");
  return bare.slice(0, 6);
}

function wordsOf(text: string): string[] {
  return text.normalize("NFKC").match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu) ?? [];
}

/** The keys of the words of `text` that say something: no stop words, nothing under three letters. */
export function keysOf(text: string): Set<string> {
  const keys = new Set<string>();
  for (const word of wordsOf(text)) {
    const lower = word.toLowerCase();
    if (lower.length >= 3 && !STOP.has(lower)) {
      keys.add(stemOf(lower));
    }
  }
  return keys;
}

const SHORT_ENTITIES = new Set(["ai", "uk", "us", "eu", "un", "tv", "pm", "ev"]);

/**
 * The names in a text: runs of capitalised words that do not open a sentence, anything with a digit in it, and anything written with an inner dot or
 * hyphen ("Dark.ai", "GPT-5", "Q3"). Lower-cased. A word that opens a sentence is a name only when it is not an ordinary word.
 */
export function entitiesOf(text: string): Set<string> {
  const names = new Set<string>();
  let opening = true;
  for (const raw of text.normalize("NFKC").split(/\s+/u)) {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    const name = nameIn(word, opening);
    if (name !== undefined) {
      names.add(name);
    }
    opening = raw !== "" && /[.!?:]$/u.test(raw) && !/\.\w/u.test(word);
  }
  return names;
}

/** The name a word is, lower-cased, or undefined when it is none. */
function nameIn(word: string, opening: boolean): string | undefined {
  if (word.length < 2) {
    return undefined;
  }
  const lower = word.toLowerCase();
  const capital = /^\p{Lu}/u.test(word);
  const odd = /\d|[\p{L}][.-][\p{L}\p{N}]/u.test(word) || (capital && /\p{Lu}.*\p{Lu}/u.test(word.slice(1)));
  const named = (capital && !opening && !STOP.has(lower)) || odd;
  return named && (lower.length >= 3 || SHORT_ENTITIES.has(lower) || /\d/u.test(lower)) ? lower.replace(/['’]s$/u, "") : undefined;
}

function jaccard<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): number {
  const both = overlap(a, b).length;
  const all = a.size + b.size - both;
  return all === 0 ? 0 : both / all;
}

function overlap<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): T[] {
  return [...a].filter((each) => b.has(each));
}

// ── Whether a story is about the item ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a story is about what its item asked for: it shares a word with the item's topic, angle or queries. An item that names nothing specific takes any story. */
export function onTopic(
  story: { readonly title: string; readonly snippet: string },
  item: { readonly topic: string; readonly angle: string; readonly queries: readonly string[] },
): boolean {
  const wanted = new Set<string>();
  for (const word of wordsOf(`${item.topic} ${item.queries.join(" ")}`)) {
    const lower = word.toLowerCase();
    if (lower.length >= 3 && !STOP.has(lower) && !GENERIC.has(lower)) {
      wanted.add(stemOf(lower));
    }
  }
  if (wanted.size === 0) {
    return true;
  }
  const have = keysOf(`${story.title} ${story.snippet}`);
  return overlap(wanted, have).length > 0;
}

// ── One event ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What is compared of a story, worked out once: its headline's keys, the names in it, and the same of the headline with the snippet. */
export interface StoryFacts {
  readonly title: string;
  readonly headKeys: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
  readonly allKeys: ReadonlySet<string> | undefined;
}

/** The facts of a story; `snippet` is undefined for an earlier post, of which only the headline is known. */
export function factsOf(title: string, snippet: string | undefined): StoryFacts {
  const text = snippet === undefined ? title : `${title}. ${snippet}`;
  return { title, headKeys: keysOf(title), names: entitiesOf(text), allKeys: snippet === undefined || snippet === "" ? undefined : keysOf(text) };
}

const HEAD_ALIKE = 0.5;
const TRIGRAM_ALIKE = 0.5;
const TEXT_ALIKE = 0.4;
const STRICT = { head: HEAD_ALIKE, twoNames: 0.2, oneName: 0.3, text: TEXT_ALIKE } as const;
/** Against a post the person already has, known by its headline alone, a publisher's own wording of the same event shares fewer words. */
const LOOSE = { head: 0.4, twoNames: 0.1, oneName: 0.2, text: TEXT_ALIKE } as const;
/** A word in more than this share of a search's stories, and in at least `COMMON_MIN` of them, is the search's own subject and tells no two of them apart. */
const COMMON_SHARE = 0.07;
const COMMON_MIN = 5;

/** The words and names that too many of these stories hold to say which event is meant: pass the result to `sameEvent`. */
export function commonOf(pool: readonly StoryFacts[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const facts of pool) {
    for (const each of new Set([...facts.headKeys, ...facts.names])) {
      counts.set(each, (counts.get(each) ?? 0) + 1);
    }
  }
  const common = new Set<string>();
  for (const [each, count] of counts) {
    if (count >= COMMON_MIN && count > pool.length * COMMON_SHARE) {
      common.add(each);
    }
  }
  return common;
}

function without<T>(set: ReadonlySet<T>, ignore: ReadonlySet<T>): Set<T> {
  return new Set([...set].filter((each) => !ignore.has(each)));
}

/**
 * Whether two stories are one event, whatever the words and whichever the publisher: the headlines are alike; or they name two of the same
 * things and share some of their words; or they name one distinctive thing (a company, a product with a digit or a dot in it) and their
 * headlines share a third of their words; or, with snippets, the whole texts are alike. `ignore` holds what `commonOf` says tells nothing apart.
 */
export function sameEvent(a: StoryFacts, b: StoryFacts, ignore: ReadonlySet<string> = new Set(), loose = false): boolean {
  const bar = loose ? LOOSE : STRICT;
  if (trigramJaccard(a.title, b.title) >= TRIGRAM_ALIKE && ignore.size === 0) {
    return true;
  }
  const head = jaccard(without(a.headKeys, ignore), without(b.headKeys, ignore));
  if (head >= bar.head) {
    return true;
  }
  const names = overlap(without(a.names, ignore), without(b.names, ignore));
  if (names.length >= 3 || (names.length >= 2 && head >= bar.twoNames)) {
    return true;
  }
  if (names.some((name) => name.length >= 5 || /[\d.-]/u.test(name)) && head >= bar.oneName) {
    return true;
  }
  return a.allKeys !== undefined && b.allKeys !== undefined && jaccard(without(a.allKeys, ignore), without(b.allKeys, ignore)) >= bar.text;
}

// ── One theme ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A theme as the writer names it: one to three words. */
export function themeKeys(theme: string): Set<string> {
  const keys = new Set<string>();
  for (const word of wordsOf(theme)) {
    const lower = word.toLowerCase();
    if (lower.length >= 2 && !STOP.has(lower) && !GENERIC.has(lower)) {
      keys.add(stemOf(lower));
    }
  }
  return keys;
}

/** The words that carry a post whole: its headline and body, without the words every post of a news feed has. */
function bodyKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const key of keysOf(text)) {
    if (key.length >= 4) {
      keys.add(key);
    }
  }
  return keys;
}

/** What is known of a post for the theme count. */
export interface ThemeFacts {
  readonly keys: ReadonlySet<string>;
  readonly body: ReadonlySet<string>;
}

export function themeFactsOf(theme: string, title: string, body: string): ThemeFacts {
  return { keys: themeKeys(theme), body: bodyKeys(`${title} ${body}`) };
}

/** Whether two posts are on one theme: the writer's theme words are the same, mostly shared, or share a distinctive word; or their texts share many words. */
export function sameTheme(a: ThemeFacts, b: ThemeFacts): boolean {
  if (a.keys.size > 0 && b.keys.size > 0) {
    const together = overlap(a.keys, b.keys);
    if (together.length > 0 && (jaccard(a.keys, b.keys) >= 0.5 || together.length >= 2 || Math.min(a.keys.size, b.keys.size) === 1)) {
      return true;
    }
  }
  return overlap(a.body, b.body).length >= 4 && jaccard(a.body, b.body) >= 0.2;
}

/** The themes of an edition so far, and whether another post would make a third of one. */
export class Themes {
  readonly #held: ThemeFacts[] = [];
  readonly #max: number;

  constructor(max: number = THEME_MAX) {
    this.#max = max;
  }

  /** Whether a post of this theme still fits. */
  fits(facts: ThemeFacts): boolean {
    return this.#held.filter((held) => sameTheme(held, facts)).length < this.#max;
  }

  add(facts: ThemeFacts): void {
    this.#held.push(facts);
  }
}

/** The most posts one named subject may have in a day, across editions: a subject that is in the news all day is not the whole feed. */
export const DAY_THEME_MAX = 3;

const NOT_A_SUBJECT = new Set(["ai", "app", "apps", "tech", "and", "for", "the"]);

/**
 * The named subjects of a post's topic, by its label ("Cloudflare developer news" is Cloudflare, "London startup scene" London): its capitalised
 * words, lower-cased, without the words every news topic has. What the day's cap counts, as a post's topic is kept with it.
 */
export function subjectNames(label: string): Set<string> {
  const names = new Set<string>();
  for (const raw of label.normalize("NFKC").split(/\s+/u)) {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    const lower = word.toLowerCase().replace(/['’]s$/u, "");
    if (/^\p{Lu}/u.test(word) && lower.length >= 3 && !STOP.has(lower) && !GENERIC.has(lower) && !NOT_A_SUBJECT.has(lower)) {
      names.add(lower);
    }
  }
  return names;
}

// A draft that talks about its own material ("the snippet does not name the winner") has not got the news: it is refused, not written around.
const ADMITS_GAPS =
  /\b(?:snippets?|excerpts?|the headlines? (?:does|did|do)(?: not|n['’]t)|the (?:article|report|story|source|piece|text|post)s? (?:does|did|do)(?: not|n['’]t)|(?:unclear|not clear) from|not (?:said|stated|given) in the|no (?:further|other|more) details (?:are|were) (?:given|available)|(?:details|information|specifics) (?:are|remain|is) (?:still )?(?:limited|unclear|scarce|sparse|thin)|(?:are|remain|is) still (?:limited|unclear))\b/iu;

/** Whether a draft admits it lacks the facts it is about. */
export function admitsGaps(title: string, body: string): boolean {
  return ADMITS_GAPS.test(`${title} ${body}`);
}
