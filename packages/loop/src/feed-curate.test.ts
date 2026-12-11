import { describe, expect, it } from "vitest";

import { admitsGaps, commonOf, entitiesOf, factsOf, onTopic, sameEvent, sameTheme, storyFault, subjectNames, Themes, themeFactsOf } from "./feed-curate.ts";

const story = (title: string, over: { snippet?: string; source?: string; url?: string } = {}) => ({
  title,
  snippet: over.snippet ?? "",
  source: over.source ?? "Example News",
  url: over.url ?? "https://news.example/a",
});

describe("which stories are worth writing from", () => {
  it("refuses a wire service, a dateline lead, a release marker and a stock-alert source", () => {
    expect(storyFault(story("Acme raises a round", { url: "https://www.prnewswire.com/news-releases/acme" }))).toBe("press_release");
    expect(storyFault(story("Acme raises a round", { snippet: "LONDON, Oct. 21, 2026 /PRNewswire/ -- Acme today announced" }))).toBe("press_release");
    expect(storyFault(story("PRESS RELEASE: Acme raises a round"))).toBe("press_release");
    expect(storyFault(story("Acme raises a round", { source: "Business Wire" }))).toBe("press_release");
    expect(storyFault(story("Acme shares up", { url: "https://www.marketbeat.com/instant-alerts/acme" }))).toBe("low_quality");
  });

  it("refuses a documentation or how-to page and lets news through", () => {
    expect(storyFault(story("Use Supabase with Expo React Native | Supabase Docs", { url: "https://supabase.com/docs/guides/expo" }))).toBe("not_news");
    expect(storyFault(story("AdMob in Expo: Setup Guide for 2026"))).toBe("not_news");
    expect(storyFault(story("Cloudflare passes 10 million developers", { url: "https://thenextweb.com/news/cloudflare" }))).toBeUndefined();
  });

  it("refuses the pages that fill a feed without telling anyone anything: horoscopes, puzzle answers, quizzes, lottery numbers, deal roundups, where to watch", () => {
    const junk = [
      "Aries horoscope today: what the stars say for October 28",
      "Your daily horoscope for Scorpio",
      "NYT Connections hints and answers for October 28 (puzzle #870)",
      "Today's Wordle answer, hints and clues",
      "Strands hints and answers today, spangram revealed",
      "NYT Mini Crossword answers for Tuesday",
      "Sudoku: the daily puzzle",
      "The Guardian Quiz of the Week: football, food and more",
      "Football quiz: can you name every Premier League winner?",
      "Powerball winning numbers for Monday's jackpot",
      "The best Apple Watch deals this week",
      "Prime Day deals: the best discounts on headphones",
      "How to watch Dodgers vs Yankees: TV channel and live stream",
      "NordVPN Coupons: 75% Off",
      "Best Dyson Vacuum Deals for Dyson Week 2026",
      "Play the 100th edition of Who am I? Plus today's other quizzes",
      "The Saturday quiz: ten questions on the week",
      "Leo horoscope for October 28",
      "Horoscopes: what the stars say this week",
      "Your star sign this week: love, money and luck",
      "Zodiac signs ranked from calmest to most chaotic",
    ];
    for (const title of junk) {
      expect(storyFault(story(title)), title).toBe("low_value");
    }
    expect(storyFault(story("Daily star signs", { url: "https://news.example/horoscopes/aries" }))).toBe("low_value");
    expect(storyFault(story("Aries today", { url: "https://news.example/horoscope/aries" }))).toBe("low_value");
    for (const title of [
      "Terms and Conditions",
      "Enter for a Chance to Win a Prize Package",
      "The Best Gifts for the Baker",
      "I Tested 22 Milk Frothers",
      "Use this promo code for 20% off",
    ]) {
      expect(storyFault(story(title)), title).toBe("low_value");
    }
    expect(storyFault(story("Lottery numbers for Monday: Powerball results"))).toBe("low_value");
    expect(storyFault(story("Quiz: how well do you know the week's news?"))).toBe("low_value");
    expect(storyFault(story("Weekly news quiz: ten questions"))).toBe("low_value");
  });

  it("judges a page's address by its path segments, not by a word in a story's slug", () => {
    expect(storyFault(story("A review", { url: "https://www.theguardian.com/games/2026/oct/28/puzzle-game-review" }))).toBeUndefined();
    expect(storyFault(story("MPs to quiz bosses", { url: "https://news.example/politics/mps-to-quiz-bosses" }))).toBeUndefined();
    expect(storyFault(story("Cryptic", { url: "https://www.theguardian.com/crosswords/cryptic/29000" }))).toBe("low_value");
    expect(storyFault(story("Weekly", { url: "https://news.example/quiz/weekly" }))).toBe("low_value");
  });

  it("lets real stories that use the same words through", () => {
    const real = [
      "Microsoft closes its $5bn deal for the chip maker",
      "Zodiac Aerospace founder dies at 91",
      "Quiz show host Jeremy retires after 20 years",
      "Connections between the two attacks remain unclear, police say",
      "The puzzle of the missing cargo ship is solved",
      "Sony headphones review: a worthy upgrade",
      "Lottery winner donates jackpot to hospital",
      // words of the junk shapes used as ordinary words (found by a review against real headlines)
      "MPs to quiz Post Office bosses over Horizon scandal",
      "Senators quiz Powell on interest rate path",
      "Police quiz suspect over London stabbing",
      "Aurora students quiz visiting Colorado justices",
      "Top US envoy says Ukraine peace deal is close",
      "Early talks on EU trade deal stall",
      "Senate passes top-line spending deal",
      "Best-selling author signs film deal with Netflix",
      "Trump says China trade deal is the best deal ever",
      "Turkey's Zorlu Enerji to miss coupon on $1.1 billion bond",
      "Yes Bank unlikely to pay AT1 bond coupons",
      "Treasury auction: 10-year note coupon set at 4.25%",
      "How to watch Artemis II launch live",
      "Where to watch the northern lights tonight",
      "How to watch the solar eclipse safely",
      "Lottery results delayed after computer glitch",
      "Lottery winner sues state after numbers drawing error",
      "Astrology app Co-Star raises $15m",
      "Tarot reader convicted of fraud",
      "Strands of DNA reveal new clues about Neanderthals",
      "Police find answers to puzzle of missing hiker",
      "Sudoku inventor Maki Kaji dies at 69",
      "NYT buys Wordle",
      // "star signs" is a daily sports headline; a horoscope word and a puzzle word in a news headline
      "Celtic star signs new bumper five-year contract",
      "Ex-Man United star signs new deal eight months after leaving last club",
      "Teenage pop star signs £1m record deal with Sony Music",
      "Horoscope writer Mystic Meg dies aged 80",
      "Sudoku daily habit linked to lower dementia risk, study finds",
      // plural "deals" in business news, with a brand in the headline
      "Amazon signs AI licensing deals with Condé Nast and Hearst",
      "Apple strikes deals with carriers to subsidise iPhone 17 in India",
      "Walmart strikes supplier deals to absorb tariff costs",
      "Canada signs trade deals with three Gulf states",
      "SK Hynix has long-term deals with 14 major buyers",
      "Early talks on EU trade deals stall",
      "I tested every major AI browser for a day. Here's the best one",
    ];
    for (const title of real) {
      expect(storyFault(story(title)), title).toBeUndefined();
    }
  });

  it("takes a story that shares a word with the item and refuses one that shares none", () => {
    const item = { topic: "Japanese whisky", angle: "What is new", queries: ["japanese whisky news"] };
    expect(onTopic({ title: "Suntory opens a new whisky distillery", snippet: "" }, item)).toBe(true);
    expect(onTopic({ title: "A school bus catches fire", snippet: "No one was hurt." }, item)).toBe(false);
    // an item that names nothing specific takes any story
    expect(onTopic({ title: "Anything", snippet: "" }, { topic: "World news today", angle: "x", queries: ["world news today"] })).toBe(true);
  });
});

describe("whether two stories are one event", () => {
  const same = (a: string, b: string, snippets: [string, string] = ["", ""]) => sameEvent(factsOf(a, snippets[0]), factsOf(b, snippets[1]));

  it("sees the same event in other words by the names it carries", () => {
    expect(
      same("Dark.ai raises 40 million for agent security", "London's Dark.ai lands Northstar funding", [
        "Dark.ai, a London startup, raised 40 million from Northstar.",
        "Dark.ai has raised 40 million led by Northstar to secure agents.",
      ]),
    ).toBe(true);
    expect(same("Cloudflare passes 10 million developers, up 35%", "More than 10 Million Developers Are Building on Cloudflare")).toBe(true);
    expect(same("Anthropic Joins the A.I. Agent Race With Claude Duet", "Claude Duet: Anthropic Agent Takes on Rivals")).toBe(true);
  });

  it("keeps apart two events that share a subject", () => {
    const pool = [
      "Zero DS sets a Guinness World Record on one charge",
      "Empower secures two Guinness World Records for a Dubai project",
      "Guinness World Records names the oldest dog",
      "Guinness World Records adds a bagpipe category",
      "Largest pizza earns a Guinness World Record",
      "Meta posts record third-quarter revenue",
      "Cloudflare passes 10 million developers",
    ].map((title) => factsOf(title, undefined));
    const ignore = commonOf(pool);
    expect(sameEvent(pool[0] as never, pool[1] as never, ignore)).toBe(false);
    expect(sameEvent(pool[5] as never, pool[6] as never, ignore)).toBe(false);
  });

  it("ignores the words every story of a search holds", () => {
    const pool = [
      "Use Supabase with Expo React Native",
      "Build a User Management App with Expo React Native",
      "How to build Line sign-in with Expo React Native",
    ];
    const facts = [
      ...pool,
      "Expo React Native 2026 news",
      "Expo React Native tips",
      "Expo React Native update",
      "Expo React Native release",
      "Other news",
      "More news",
      "Fine news",
      "Another",
    ].map((title) => factsOf(title, undefined));
    const ignore = commonOf(facts);
    expect(ignore.has("expo")).toBe(true);
    expect(sameEvent(facts[0] as never, facts[1] as never, ignore)).toBe(false);
  });

  it("reads names out of a text", () => {
    expect([...entitiesOf("Today Dark.ai and GPT-5 met Northstar in London.")].sort()).toEqual(["dark.ai", "gpt-5", "london", "northstar"]);
  });
});

describe("how many posts of one theme an edition holds", () => {
  const post = (theme: string, title: string, body = "") => themeFactsOf(theme, title, body);

  it("takes two and refuses a third of the same theme, spelled alike or sharing a word", () => {
    const themes = new Themes();
    for (const each of [post("agent security", "Agents get permission prompts"), post("Agent security", "Permissions for agents tighten")]) {
      expect(themes.fits(each)).toBe(true);
      themes.add(each);
    }
    expect(themes.fits(post("agent security", "Another agent flaw"))).toBe(false);
    expect(themes.fits(post("whisky", "Suntory opens a distillery"))).toBe(true);
  });

  it("tells two posts on one subject apart from two on two", () => {
    expect(sameTheme(post("agent security", "A"), post("agent security", "B"))).toBe(true);
    expect(sameTheme(post("london startups", "A"), post("whisky", "B"))).toBe(false);
    expect(
      sameTheme(
        post("", "Agents get a permission model", "A permission model for agents ships with tighter rules."),
        post("", "Permission model for agents tightens", "A tighter permission model for agents ships with new rules."),
      ),
    ).toBe(true);
  });
});

describe("an event the person already has, told in a publisher's own words", () => {
  it("is known by a looser comparison with their post's headline than two fresh stories get", () => {
    const post = factsOf("Walmart opens its storefronts to AI shopping agents", undefined);
    const told = factsOf("Walmart opens its catalog to approved AI agents", "Walmart said approved agents can browse and buy from its catalog.");
    expect(sameEvent(told, post)).toBe(false);
    expect(sameEvent(told, post, new Set(), true)).toBe(true);
    expect(sameEvent(factsOf("Walmart cuts 1,000 jobs in tech", "Walmart is cutting jobs in its tech teams."), post, new Set(), true)).toBe(false);
  });
});

describe("a topic's named subjects and a draft that lacks its facts", () => {
  it("names the capitalised subjects of a topic, without the words every topic has", () => {
    expect([...subjectNames("Cloudflare developer news")]).toEqual(["cloudflare"]);
    expect([...subjectNames("London startup scene")]).toEqual(["london"]);
    expect([...subjectNames("AI agents at work")]).toEqual([]);
    expect([...subjectNames("Business today")]).toEqual(["business"]);
    expect([...subjectNames("In the world today")]).toEqual([]);
  });

  it("refuses a draft that talks about its own material, and not one that reports what a company did not say", () => {
    expect(admitsGaps("Ranking out", "A ranking came out. The snippet did not name the winner.")).toBe(true);
    expect(admitsGaps("Deal agreed", "The report does not say how much was paid.")).toBe(true);
    expect(admitsGaps("Deal agreed", "Who won is unclear from the headline.")).toBe(true);
    expect(admitsGaps("Chip firm sued", "The suit was filed Monday. Further details are still limited.")).toBe(true);
    expect(admitsGaps("Deal agreed", "The company did not disclose the price. It closes in May.")).toBe(false);
    expect(admitsGaps("Police name no suspect", "Police did not name the man.")).toBe(false);
  });
});
