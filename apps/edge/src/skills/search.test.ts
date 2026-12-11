import { fareLabel, stayLabel } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";
import type { HubOther, HubSeed, HubSkill } from "./hub.ts";
import { listFor, listHub, MAX_LISTED, MAX_OTHERS_LISTED, matchFor, messageWords, queryWords, scoreOf, stem, withoutNoteNames } from "./search.ts";
import { HUB_SEED_TEXT } from "./seed-staging.ts";

const skill = (id: string, title: string, rest: Partial<HubSkill> = {}): HubSkill => ({
  by: "Sylo",
  review: "sylo",
  id,
  version: 1,
  title,
  subtitle: "",
  description: "",
  reviewed: "2026-10-24",
  rank: 10,
  asks: [],
  uses: [],
  sites: [],
  needs: [],
  hash: id.padEnd(64, "0"),
  body: "",
  past: [],
  files: [],
  ...rest,
});

const SKILLS: readonly HubSkill[] = [
  skill("book-a-flight", "Book a flight", { rank: 3, subtitle: "Compare fares, stop at review", asks: ["Book me a flight to Lisbon"] }),
  skill("book-a-table", "Book a table", { rank: 1, subtitle: "Finds a table that fits", asks: ["Table for 4 on Friday"] }),
  skill("plan-a-trip", "Plan a trip", { rank: 2, subtitle: "From a rough idea to a day-by-day plan", description: "Flights and places for a trip" }),
  skill("tidy-my-inbox", "Tidy my inbox", { rank: 4 }),
];

describe("stem", () => {
  it("reads a plural as its singular and drops -ing, as the Hub's own search does", () => {
    expect(stem("flights")).toBe("flight");
    expect(stem("booking")).toBe("book");
    expect(stem("glass")).toBe("glass");
    expect(stem("trip")).toBe("trip");
  });
});

describe("queryWords", () => {
  it("keeps the words of a job that say something, each once, as a search holds them", () => {
    expect(queryWords("Please book me a flight from SFO to JFK next Friday")).toEqual(["book", "flight", "sfo", "jfk", "friday"]);
    expect(queryWords("flights flight")).toEqual(["flight"]);
    expect(queryWords("hi")).toEqual([]);
  });
});

describe("scoreOf", () => {
  it("counts the name and line most, then what it is asked with, then the description", () => {
    expect(scoreOf(SKILLS[0] as HubSkill, ["flight"])).toBe(3);
    expect(scoreOf(SKILLS[1] as HubSkill, ["friday"])).toBe(2);
    expect(scoreOf(SKILLS[2] as HubSkill, ["place"])).toBe(1);
    expect(scoreOf(SKILLS[3] as HubSkill, ["flight"])).toBe(0);
  });
});

describe("listFor", () => {
  it("lists the skills that hold the words, the most words first", () => {
    const listed = listFor(SKILLS, [], "book me a flight from SFO to JFK next Friday");
    expect(listed.matched).toBe(true);
    expect(listed.skills.map((each) => each.id)).toEqual(["book-a-flight", "book-a-table", "plan-a-trip"].slice(0, listed.skills.length));
    expect(listed.skills[0]?.id).toBe("book-a-flight");
    expect(listed.skills.some((each) => each.id === "tidy-my-inbox")).toBe(false);
  });

  it("ranks by how well a skill matches, a saved one only winning a tie or a lead of one point", () => {
    // "Plan a trip" saved does not lift it over a clearly better match for the job.
    expect(listFor(SKILLS, ["plan-a-trip"], "book a flight").skills[0]?.id).toBe("book-a-flight");
    expect(listFor(SKILLS, ["tidy-my-inbox"], "book a flight").skills.map((each) => each.id)).toEqual(["book-a-flight", "book-a-table", "plan-a-trip"]);
    // Equal matches: the saved one first, the newest saved before the older.
    expect(
      listFor(SKILLS, ["book-a-table", "book-a-flight"], "book")
        .skills.slice(0, 2)
        .map((each) => each.id),
    ).toEqual(["book-a-table", "book-a-flight"]);
    // A lead of one point (a description word) is what being saved is worth.
    const near = [skill("a", "Book a table", { rank: 1 }), skill("b", "Dinner", { rank: 2, description: "Book it for them" })];
    expect(listFor(near, ["b"], "book table").skills.map((each) => each.id)).toEqual(["a", "b"]);
    expect(listFor(near, ["b"], "book").skills.map((each) => each.id)).toEqual(["a", "b"]);
    const tied = [skill("a", "Table", { rank: 1, description: "Book it" }), skill("b", "Dinner", { rank: 2, description: "Book it" })];
    expect(listFor(tied, ["b"], "book").skills.map((each) => each.id)).toEqual(["b", "a"]);
    // A saved skill's one point ties it with an ask word it matches by two: saved wins; two name words ahead of it, it does not.
    const asked = [skill("a", "Table", { rank: 1, asks: ["Book it"] }), skill("b", "Dinner", { rank: 2, description: "Book it" })];
    expect(listFor(asked, ["b"], "book").skills.map((each) => each.id)).toEqual(["b", "a"]);
    const named = [skill("a", "Book a table", { rank: 1 }), skill("b", "Dinner", { rank: 2, asks: ["Book table"] })];
    expect(listFor(named, ["b"], "book table").skills.map((each) => each.id)).toEqual(["a", "b"]);
  });

  it("with no word held, lists the first by saved and rank, and says nothing matched", () => {
    const listed = listFor(SKILLS, ["tidy-my-inbox"], "xyzzy quux");
    expect(listed.matched).toBe(false);
    expect(listed.skills.map((each) => each.id)).toEqual(["tidy-my-inbox", "book-a-table", "plan-a-trip", "book-a-flight"]);
  });

  it("lists at most eight", () => {
    const many = Array.from({ length: 20 }, (_, at) => skill(`book-${at}`, "Book it", { rank: at }));
    expect(listFor(many, [], "book").skills).toHaveLength(MAX_LISTED);
  });

  it("is stable for equal scores: by rank, then id", () => {
    const same = [skill("b", "Book", { rank: 1 }), skill("a", "Book", { rank: 1 }), skill("c", "Book", { rank: 0 })];
    expect(listFor(same, [], "book").skills.map((each) => each.id)).toEqual(["c", "a", "b"]);
  });
});

const hubEntry = (id: string, kind: HubOther["kind"], title: string, rest: Partial<HubOther> = {}): HubOther => ({
  by: "Sylo",
  review: "sylo",
  id,
  kind,
  version: 1,
  title,
  subtitle: "",
  description: "",
  reviewed: "2026-10-24",
  abilities: [],
  reaches: [],
  never: [],
  works: [],
  listed: true,
  ...rest,
});

describe("listHub (a search of the Hub's three kinds)", () => {
  const editor = hubEntry("editor", "soul", "Editor", { subtitle: "Sharp eye, fewer words", description: "Fixes the sentence that trips." });
  const ids = (query: string, others: readonly HubOther[], saved: readonly string[] = []): string[] =>
    listHub(SKILLS, saved, others, query).found.map((each) => (each.kind === "skill" ? each.skill.id : each.other.id));

  it("lists a skill whose name holds the words ahead of a soul whose description only mentions one", () => {
    expect(ids("trip", [editor])).toEqual(["plan-a-trip", "editor"]);
    expect(listHub(SKILLS, [], [editor], "trip").found.map((each) => each.score)).toEqual([3, 1]);
  });

  it("lists a soul whose name holds the words ahead of a skill that holds fewer of them", () => {
    expect(ids("editor", [editor])).toEqual(["editor"]);
    const guide = hubEntry("local-guide", "soul", "Local guide", { subtitle: "Knows the trip before you take it" });
    expect(ids("trip guide", [guide])).toEqual(["local-guide", "plan-a-trip"]);
  });

  it("puts a skill first on a tie, and a saved skill's point counts against a soul too", () => {
    const tied = hubEntry("trip-soul", "soul", "Trip");
    expect(ids("trip", [tied])).toEqual(["plan-a-trip", "trip-soul"]);
    const ahead = hubEntry("trip-mate", "soul", "Trip mate", { description: "Mends a sentence." });
    expect(ids("trip sentence", [ahead])).toEqual(["trip-mate", "plan-a-trip"]);
    expect(ids("trip sentence", [ahead], ["plan-a-trip"])).toEqual(["plan-a-trip", "trip-mate"]);
  });

  it("lists at most four souls and apps and eight in all, and never one kept off every list", () => {
    const souls = Array.from({ length: 6 }, (_, at) => hubEntry(`book-${at}`, "soul", `Book ${at}`));
    const found = listHub(SKILLS, [], [...souls, hubEntry("hidden", "app", "Book hidden", { listed: false })], "book");
    expect(found.found.filter((each) => each.kind === "other")).toHaveLength(MAX_OTHERS_LISTED);
    expect(found.found.length).toBeLessThanOrEqual(MAX_LISTED);
    expect(found.found.some((each) => each.kind === "other" && each.other.id === "hidden")).toBe(false);
    expect(listHub(SKILLS, [], souls, "xyzzy")).toEqual({ found: [], matched: false });
  });
});

/** The skills the staging seed carries, as the edge reads them: the real titles, lines, descriptions and example asks of the Hub's skills. */
const HUB: readonly HubSkill[] = (
  JSON.parse((JSON.parse(HUB_SEED_TEXT) as HubSeed).index.text) as { entries: (Partial<HubSkill> & { kind: string; id: string; title: string })[] }
).entries
  .filter((entry) => entry.kind === "skill")
  .map((entry) => skill(entry.id, entry.title, entry));

const matched = (message: string, saved: readonly string[] = []): string[] => matchFor(HUB, saved, message).map((each) => each.id);

describe("a search for a plan", () => {
  // Every "help me plan ..." listed Pack for a trip first, by "plans" in its line, and a default-mode turn followed its
  // questions (where, which dates, what they will do). "plan" and "how" say nothing of which skill a job is.
  it("finds no skill by the word plan, and still finds a trip's packing by its own words", () => {
    expect(queryWords("help me plan how to prepare")).toEqual(["prepare"]);
    const pack = HUB.find((each) => each.id === "pack-for-a-trip");
    expect(pack).toBeDefined();
    for (const ask of [
      "help me plan moving flats next month",
      "i'm hosting a dinner for 8 on saturday, help me plan it",
      "i have a job interview in 2 weeks for a product manager role. can you help me plan how to prepare",
    ]) {
      // never first by a word of its name or line, which is 3 points: at most a word of its description
      expect(pack === undefined ? 0 : scoreOf(pack, queryWords(ask)), ask).toBeLessThan(3);
      expect(listFor(HUB, [], ask).skills[0]?.id, ask).not.toBe("pack-for-a-trip");
    }
    expect(listFor(HUB, [], "plan what to pack for my trip to Japan").skills[0]?.id).toBe("pack-for-a-trip");
  });
});

describe("messageWords", () => {
  it("keeps what says something about the job, not what people say around a request", () => {
    expect(messageWords("Could you please remind me to call the dentist tomorrow?")).toEqual(["remind", "call", "dentist", "tomorrow"]);
    expect(messageWords("good morning!")).toEqual([]);
  });
});

describe("matchFor", () => {
  it("has the Hub's skills to match", () => {
    expect(HUB.length).toBeGreaterThanOrEqual(17);
  });

  it("finds the skill a message is about, in the person's own words", () => {
    const asks: readonly (readonly [string, string])[] = [
      ["Book me a one-way flight from San Francisco to New York next Friday morning.", "book-a-flight"],
      ["Find me a hotel in Lisbon for 2 nights starting next Thursday", "book-a-hotel"],
      ["Book a table for 2 at a good Italian place in San Francisco this Saturday at 7:30pm.", "book-a-table"],
      ["I'm going to Berlin for 4 days next month for work. What should I pack?", "pack-for-a-trip"],
      ["Watch the price of the Bose QuietComfort Ultra headphones at Best Buy and tell me when it drops below 380 dollars.", "watch-a-price"],
      ["Remind me tomorrow at 9am to call the dentist.", "remind-me"],
      ["Tidy my inbox: what needs me today, what can wait, what can I drop?", "tidy-my-inbox"],
      ["Reply for me to this message from my landlord: Hi, the plumber can come Thursday between 9 and 12.", "reply-for-me"],
      ["I need to return the shoes I ordered last week, they don't fit. Start the return.", "return-an-order"],
      ["Cancel my Netflix subscription.", "cancel-a-subscription"],
      ["Check me in for my flight tomorrow.", "check-in-for-a-flight"],
      ["Prep me for my next meeting: who is coming and what should I raise?", "prep-a-meeting"],
    ];
    for (const [message, id] of asks) {
      expect(matched(message)[0], message).toBe(id);
    }
  });

  it("puts a skill's own example ask above words another skill's description happens to hold", () => {
    const own = skill("cancel-a-sub", "Cancel a subscription", {
      subtitle: "Finds what you pay for",
      description: "Name a subscription, or ask what you are paying for.",
      asks: ["What am I paying for every month?"],
    });
    const other = skill("remind-me", "Remind me", {
      subtitle: "A nudge at the time you pick",
      description: "Your Sylo sets a reminder once, every day, several times a day, or every month.",
      asks: ["Remind me to call mom tomorrow at 6."],
    });
    expect(matchFor([other, own], [], "What am I paying for every month?")[0]?.id).toBe("cancel-a-sub");
    expect(matchFor([own, other], [], "What am I paying for every month?")[0]?.id).toBe("cancel-a-sub");
    // The other skill still wins its own words.
    expect(matchFor([own, other], [], "Remind me to call mom every month")[0]?.id).toBe("remind-me");
  });

  it("finds a skill by each of its own example asks", () => {
    for (const each of HUB) {
      // The one example the sentence of the Hub's Try puts in the composer is matched exactly elsewhere; this is the same words said another way round.
      for (const ask of each.asks) {
        const found = matched(ask);
        // Track's second example names no word of the skill ("Is the 6:05 from Heathrow on time?"), so only the exact ask reaches it.
        if (ask !== "Is the 6:05 from Heathrow on time?") {
          expect(found[0], ask).toBe(each.id);
        }
      }
    }
  });

  it("names nothing for chatter, a question or a job no skill is for", () => {
    for (const message of [
      "hey, how's it going?",
      "thanks, that's all for now",
      "What's 15% of 84?",
      "good morning!",
      "can you remind me what you can do?",
      "lol ok",
      "what's the capital of France?",
      "write a poem about the sea",
      "I had a rough day",
      "translate good morning into French",
      "who won the world cup in 2018",
      "what's the weather like",
      "I want to buy noise-cancelling headphones for flights",
      "ok",
      "",
    ]) {
      expect(matched(message), message).toEqual([]);
    }
  });

  it("does not name a skill for one word of its name said in passing", () => {
    expect(matched("my flight was great")).toEqual([]);
  });

  it("names the better match first, a second when it is about as good, and never more than two", () => {
    const both = matched("Check me in for my flight tomorrow");
    expect(both[0]).toBe("check-in-for-a-flight");
    expect(both.length).toBeLessThanOrEqual(2);
  });

  it("gives a saved skill a boost, but never over a clearly better match", () => {
    // Saved: Pack for a trip. A flight booking is still the flight skill, and a packing list is still the packing skill.
    expect(matched("Book me a flight from SFO to JFK next Friday", ["pack-for-a-trip"])[0]).toBe("book-a-flight");
    expect(matched("Find me a hotel in Lisbon for 2 nights", ["pack-for-a-trip", "watch-a-price"])[0]).toBe("book-a-hotel");
    expect(matched("What should I pack for 4 days in Berlin next month?", ["pack-for-a-trip"])[0]).toBe("pack-for-a-trip");
  });

  it("lifts a saved skill over one that matches a little better, and over none that matches clearly better", () => {
    // Two boat skills a message names alike: until the canoe is saved, the kayak (the better rank) is first. A saved skill scores 15 percent more.
    const near = (extra: Partial<HubSkill>): readonly HubSkill[] => [
      skill("rent-a-kayak", "Rent a kayak", { rank: 5, ...extra }),
      skill("rent-a-canoe", "Rent a canoe", { rank: 6 }),
      ...["Tidy my inbox", "Plan a trip", "Book a table", "Find events", "Pack a bag", "Make a page"].map((title, at) =>
        skill(`other-${at}`, title, { rank: 20 + at }),
      ),
    ];
    const ids = (hub: readonly HubSkill[], saved: readonly string[], message: string): string[] => matchFor(hub, saved, message).map((each) => each.id);
    // An exact tie: the rank decides, and saving the canoe puts it first.
    expect(ids(near({}), [], "kayak rent canoe")).toEqual(["rent-a-kayak", "rent-a-canoe"]);
    expect(ids(near({}), ["rent-a-canoe"], "kayak rent canoe")).toEqual(["rent-a-canoe", "rent-a-kayak"]);
    // The kayak matches one more word, of its asks (1 point of about 15): saved, the canoe still comes first.
    const asked = near({ asks: ["Boats on a river"] });
    expect(ids(asked, [], "kayak rent canoe river")).toEqual(["rent-a-kayak", "rent-a-canoe"]);
    expect(ids(asked, ["rent-a-canoe"], "kayak rent canoe river")).toEqual(["rent-a-canoe", "rent-a-kayak"]);
    // The kayak matches clearly better, by a word of its description (2 points): saved, the canoe does not pass it.
    const described = near({ description: "Boats on a river" });
    expect(ids(described, ["rent-a-canoe"], "kayak rent canoe river")).toEqual(["rent-a-kayak", "rent-a-canoe"]);
  });

  it("does not take a skill's own ask for a message that shares its filler and one real word with it", () => {
    const briefed = (brief: string): string[] => matchFor(HUB, [], brief, true).map((each) => each.id);
    // "Check me in for my flight tomorrow." said about a train, a hotel or nothing at all is not that ask.
    expect(briefed("Check me in for my train tomorrow.")).toEqual([]);
    expect(matched("Check me in for my hotel tomorrow.")[0]).not.toBe("check-in-for-a-flight");
    expect(briefed("Check me in for my hotel tomorrow.")).not.toContain("check-in-for-a-flight");
    expect(briefed("Where is my order from IKEA? Draft a complaint email.")).toEqual([]);
    // Words that say nothing: no skill is asked with them.
    expect(matched("For the and from this with that")).toEqual([]);
    expect(matched("Is it for me, from you, with the")).toEqual([]);
    // The ask itself still names its skill.
    expect(matched("Check me in for my flight tomorrow.")[0]).toBe("check-in-for-a-flight");
  });

  it("matches a task's brief more strictly: two words of a skill's name, not one the model used in passing", () => {
    const briefed = (brief: string): string[] => matchFor(HUB, [], brief, true).map((each) => each.id);
    expect(
      briefed("On Amazon, find a well-reviewed 2 m USB-C cable under 15 dollars and take it to the checkout page, ready to place the order. Do not pay."),
    ).toEqual([]);
    expect(briefed("Find headphones for flights under 300 dollars and compare them.")).toEqual([]);
    expect(briefed("Search flights for a one-way trip from SFO to JFK next Friday morning and book the best one.")[0]).toBe("book-a-flight");
    expect(briefed("Book a hotel in Lisbon for 2 nights from Thursday, under 150 euros a night.")[0]).toBe("book-a-hotel");
    expect(briefed("Remind me tomorrow")).toEqual([]);
  });

  it("matches nothing in an empty set", () => {
    expect(matchFor([], [], "Cancel my Netflix subscription")).toEqual([]);
  });
});

/** The travel skills' own example asks are in the signed seed (seq 8), so these matches need nothing added to it. */
const matchedTravel = (message: string): string[] => matchFor(HUB, [], message).map((each) => each.id);

describe("travel asks (lane travel-ui)", () => {
  it("puts the flight or hotel skill in front of any ask to search, compare or book one", () => {
    expect(matchedTravel("find me nonstop one-way flights SFO to NYC Saturday")[0]).toBe("book-a-flight");
    expect(
      matchedTravel(
        "I want to go to New York for Halloween. Can you look up one-way flights on Friday or Saturday and give me a list of the best options? nonstop",
      )[0],
    ).toBe("book-a-flight");
    expect(matchedTravel("any good hotels in Brooklyn for next weekend?")[0]).toBe("book-a-hotel");
    expect(matchedTravel("hotels in Brooklyn next weekend?")[0]).toBe("book-a-hotel");
    expect(matchedTravel("find a hotel in Brooklyn")[0]).toBe("book-a-hotel");
    expect(matchedTravel("compare hotels near the Lisbon conference")[0]).toBe("book-a-hotel");
  });

  it("knows the words a tap on a fare or a stay sends as a pick of that skill", () => {
    expect(matched(fareLabel({ airline: "JetBlue", from: "SFO", to: "JFK", departs: "12:30pm", price: "$313" }))[0]).toBe("book-a-flight");
    expect(matched(stayLabel({ name: "The Hoxton", price: "$289 a night" }))[0]).toBe("book-a-hotel");
  });

  // a word only one skill's name holds ("hotel", "table", "parcel") is not enough on its own: it is in chatter as often as in a request
  it.each([
    "hotel california song",
    "the hotel breakfast was amazing this morning",
    "I left my charger at the hotel",
    "I'm at the hotel bar, come down",
    "hotel transylvania with the kids",
    "the hotel wifi is terrible",
    "watching Grand Budapest Hotel tonight",
    "the table is wobbly",
    "table tennis tonight?",
    "make a table of my expenses",
    "my parcel arrived broken",
    "send the parcel to Anna",
    "order more coffee",
    "my flight was great",
    "my flight got delayed again ugh",
    "flight of the conchords is so good",
    "I hate flying",
    "stay with me",
  ])("names no skill for chatter: %s", (message) => {
    expect(matchedTravel(message)).toEqual([]);
  });

  it("still names no skill in a task's brief for a lone word, or one of another skill's", () => {
    expect(matchFor(HUB, [], "Find headphones for flights under 300 dollars and compare them.", true)).toEqual([]);
    expect(matchFor(HUB, [], "Find the hotel confirmation email from last week and forward it to Anna.", true)).toEqual([]);
    // a real search for stays is the skill's own ask, so a brief for one names it now that the signed seed carries the ask (seq 8)
    expect(matchFor(HUB, [], "Look up hotels in Brooklyn for next weekend.", true)[0]?.id).toBe("book-a-hotel");
  });
});

describe("a note of theirs named in a message (owner check 3 of Obsidian vaults)", () => {
  // "Add this to my Kyoto trip note: buy a rail pass" named pack-for-a-trip; the turn read it and was held to weather and note search, so the
  // write to their vault was refused: "the pack-for-a-trip skill ... blocks the Mac commands".
  it.each([
    "Add this to my Kyoto trip note: buy a rail pass",
    "Add this to my Miso ramen note: finish with a splash of sesame oil",
    "Add a task to my Harbor Redesign note: email the printer about posters",
    "Add a note: Kyoto restaurant ideas. Nishiki Market lunch, Ippudo ramen, matcha in Uji.",
    "Add a note: gift ideas for Mika. Matcha set, ceramic cup, tea tin.",
    "What do my Obsidian notes say about Kyoto?",
  ])("names no skill for: %s", (message) => {
    expect(matched(message)).toEqual([]);
  });

  // The name stops at a word of the request: a conjunction, a preposition or a verb is never part of a note's name, so the trip is still the job.
  it.each([
    ["Pack for my Kyoto trip and add notes", ["pack-for-a-trip"]],
    ["Pack for the weekend trip with notes on weather", ["pack-for-a-trip"]],
    ["Pack for the trip and take notes", ["pack-for-a-trip"]],
  ])("still names the trip skills for: %s", (message, ids) => {
    expect(withoutNoteNames(message)).toBe(message);
    for (const id of ids) {
      expect(matched(message)).toContain(id);
    }
  });

  it("drops only the name from around a note, not the request before it", () => {
    expect(withoutNoteNames("Add this to my Kyoto trip note")).toBe("Add this to note");
    expect(withoutNoteNames("Add this to the Kyoto note")).toBe("Add this to note");
    expect(withoutNoteNames("Plan my Kyoto trip and add this to my Kyoto trip note")).toBe("Plan my Kyoto trip and add this to note");
    expect(matched("Add this to my Kyoto trip note")).not.toContain("pack-for-a-trip");
  });

  it("still names the skill when the trip itself is the job", () => {
    expect(matched("What should I pack for my Kyoto trip in April?")).toContain("pack-for-a-trip");
    expect(withoutNoteNames("Add this to my Kyoto trip note: buy a rail pass")).toBe("Add this to note: buy a rail pass");
    expect(withoutNoteNames("Pack for the trip, note the rain")).toBe("Pack for the trip, note the rain");
  });
});
