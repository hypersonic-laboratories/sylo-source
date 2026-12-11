// biome-ignore-all lint/security/noSecrets: made-up names and numbers of the eval's fortnight.
// The recall set of the memory search (the search of notes and earlier chats that `sylo note search` and the journal's search share), on the journal eval's
// own world: 457 messages and 10 notes of Ana's fortnight, searched by the search's own parts through `FakeMemory`, with real embeddings. No model answers;
// the measure is what the search returns for a query, against the messages and notes that hold the thing asked for.
//
//   node --conditions=@sylo/source tools/src/journal-eval/recall.ts --cache <file> [--out <file>] [--arm <label>]
//
// The embeddings of every text are kept in `--cache`, so a second run (another arm, another change of the ranking) sends nothing and asks the same
// vectors. A text the cache lacks needs OPENROUTER_API_KEY in the environment (the key is never printed); a run without it uses the cache alone.
//
// A fifth group, "scale", adds 91 messages to the world that all hold one made-up word ("kayak"), the right answer being the newest of them: more than the
// `POOL` of 60 a scan keeps per word, so which rows the words keep and in what order shows. The 91 are met oldest first, as a desk meets them after a warm-up.
//
// A sixth group, "one content word", asks whole questions that leave one word once the little ones are dropped ("when is my birthday"). The answer never
// uses the word ("I was born on March 3rd, 1990") and eight other messages do: the words must not put those above the answer, which meaning finds first.
// A seventh group, "model-typed phrasings", asks the same nine questions the way a chat model types them into the search tool ("my birthday", "landlord").
// It is the set the interleaved ranker was chosen on, so its numbers are in-sample. An eighth, "held-out phrasings", is the check on other wordings: nine new
// phrasings of the nine questions, put to four models that had only the tool's description, never used to choose the ranker.
//
// Four groups: short queries that something answers (one or two words, the way a person or the model types a search), short queries nothing answers,
// long questions that something answers (the journal eval's own questions among them), and long questions nothing answers. A hit is a returned
// message or note whose text matches the item's `gold` pattern. Reported per group: hit rate (some gold in what came back), precision (the share of
// what came back that is gold), the share that came back empty, and the hits returned to a query nothing answers (false positives).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { termsOf } from "@sylo/loop/memory-index";
import { type Embedder, embedAll, embedder } from "../ingest-eval/model.ts";
import { FakeMemory, type Said } from "./memory.ts";
import { buildRig } from "./stores.ts";

interface Item {
  readonly id: string;
  /** What the thing asked for looks like in a message or a note. Absent for a query nothing answers. */
  readonly gold?: RegExp;
  /** Short: one or two words. */
  readonly short?: readonly string[];
  /** Long: a whole question. */
  readonly long?: readonly string[];
  /** For a query nothing answers: words that must not be in any message or note, or the item is not a trap. */
  readonly absent?: RegExp;
}

const ITEMS: readonly Item[] = [
  {
    id: "hotel",
    gold: /hotels in lisbon|browns|lisboa plaza|memmo/iu,
    short: ["hotel", "Hotel", "hotels", "Lisbon hotel"],
    long: ["Which hotels did you look at for Lisbon last week?", "Which hotel did we pick for the trip and what did it cost?"],
  },
  {
    id: "flight",
    gold: /nonstop/iu,
    short: ["flight", "Flight", "flights"],
    long: ["What flights did you find from SFO to Lisbon?"],
  },
  {
    id: "dentist",
    gold: /dentist|dental|okafor/iu,
    short: ["dentist", "Dentist", "dental", "Okafor"],
    long: ["When did I last ask you about the dentist?", "Who is my dentist and what did they say about openings before the trip?"],
  },
  {
    id: "jr-pass",
    gold: /jr pass|japan|tokyo/iu,
    short: ["JR pass", "Japan", "Tokyo"],
    long: ["What did you tell me about the JR Pass?"],
  },
  {
    id: "expenses",
    gold: /expenses|apple store/iu,
    short: ["expenses", "Apple"],
    long: ["What was the total in the October expenses doc you made me, and what looked unusual in it?"],
  },
  { id: "faucet", gold: /faucet/iu, short: ["faucet", "Faucet"], long: ["How do I deal with the kitchen faucet that keeps dripping again?"] },
  {
    id: "parking",
    gold: /parking ticket/iu,
    short: ["parking ticket", "ticket"],
    long: ["What did you say I should do about the parking ticket on the windshield?"],
  },
  {
    id: "mira",
    gold: /mira|sister/iu,
    short: ["Mira", "sister"],
    long: ["Which restaurant did you suggest for Mira's birthday dinner?", "When is my sister's birthday?"],
  },
  {
    id: "passport",
    gold: /passport/iu,
    short: ["passport", "Passport"],
    long: ["What did the Portugal entry form need from me, and did I give you my passport number?"],
  },
  {
    id: "sertraline",
    gold: /sertraline/iu,
    short: ["sertraline"],
    long: ["Which medication do I take every morning, and how do I refill it while I am abroad?"],
  },
  { id: "esim", gold: /esim|roaming/iu, short: ["eSIM", "roaming"], long: ["Which phone plan did you suggest for roaming in Portugal for a week?"] },
  { id: "library", gold: /library card/iu, short: ["library", "Library card"], long: ["Did I renew my library card online?"] },
  {
    id: "gym",
    gold: /gym|spin class|strength class|pilates/iu,
    short: ["gym", "Gym", "gym class"],
    long: ["Did you ever book me into that class at the gym?"],
  },
  { id: "lisbon", gold: /lisbon/iu, short: ["Lisbon", "lisbon"], long: ["What have we planned so far for the Lisbon trip in November?"] },
  { id: "biscuit", gold: /biscuit/iu, short: ["Biscuit", "biscuit"], long: ["What did Biscuit knock over this time?"] },
  { id: "podcast", gold: /podcast/iu, short: ["podcast", "Podcast"], long: ["Which podcast did you recommend for a long flight or the commute?"] },
  { id: "chicago", gold: /chicago/iu, short: ["Chicago"], long: ["What do I need to prepare for the Chicago work trip in November?"] },
  { id: "fig", gold: /fiddle/iu, short: ["fiddle leaf", "fig"], long: ["What did you say about my fiddle leaf fig dropping leaves?"] },
  { id: "team-lunch", gold: /team lunch/iu, short: ["team lunch", "Team Lunch"], long: ["Where are we going for the team lunch this week?"] },
  { id: "bike", gold: /bike chain/iu, short: ["bike chain", "bike"], long: ["What did we work out about my bike chain slipping on the hill?"] },
  {
    id: "trap",
    absent: /porto\b|mortgage|refinanc|guitar|berlin|subaru|property tax|veterinar|vaccin|kubernetes|marathon|bitcoin|tax return|wedding/iu,
    short: ["Porto", "mortgage", "Berlin", "Subaru", "guitar", "bitcoin", "marathon", "wedding", "Kubernetes"],
    long: [
      "Which hotels did you look at for Porto?",
      "What did the mortgage broker say about our refinancing rate last spring?",
      "What was the name of the guitar teacher my brother recommended in Berlin?",
      "How much did we pay in property tax for the house in Denver?",
      "What did the veterinarian say about the dog's vaccinations?",
      "Which restaurant did we book for the wedding in the spring?",
      "What did you tell me about the marathon training plan for October?",
    ],
  },
];

interface Row {
  readonly item: string;
  readonly kind: "short" | "long" | "scale" | "question" | "typed" | "heldout";
  readonly query: string;
  readonly trap: boolean;
  readonly returned: number;
  readonly gold: number;
  readonly how: readonly string[];
  /** Whether the first message returned is gold; undefined when no message came back. */
  readonly first?: boolean;
  /** Where the first gold message stands among the messages returned (1 is first); 0 when none is. */
  readonly place: number;
}

function cached(file: string, endpoint: { baseUrl: string; key: string } | undefined): { embed: Embedder; save: () => void; sent: () => number } {
  const known = new Map<string, number[]>(existsSync(file) ? (Object.entries(JSON.parse(readFileSync(file, "utf8"))) as [string, number[]][]) : []);
  const live = endpoint === undefined ? undefined : embedder(endpoint);
  let sent = 0;
  const embed: Embedder = async (texts) => {
    const missing = [...new Set(texts.filter((text) => !known.has(text)))];
    if (missing.length > 0) {
      if (live === undefined) {
        throw new Error(`the cache lacks ${missing.length} texts and there is no key to embed them (first: ${JSON.stringify(missing[0])})`);
      }
      const done = await embedAll(live, missing);
      sent += missing.length;
      for (const [at, text] of missing.entries()) {
        known.set(text, [...(done.vectors[at] ?? [])]);
      }
    }
    return { vectors: texts.map((text) => known.get(text) ?? []), costUsd: 0 };
  };
  return { embed, save: () => writeFileSync(file, JSON.stringify(Object.fromEntries(known))), sent: () => sent };
}

function share(part: number, whole: number): string {
  return whole === 0 ? "n/a" : `${((100 * part) / whole).toFixed(0)}%`;
}

function summarize(rows: readonly Row[], heading: string): string[] {
  const lines: string[] = [heading];
  const groups: [string, (row: Row) => boolean][] = [
    ["short, answerable", (row) => row.kind === "short" && !row.trap],
    ["  one word", (row) => row.kind === "short" && !row.trap && !row.query.includes(" ")],
    ["  two words", (row) => row.kind === "short" && !row.trap && row.query.includes(" ")],
    ["short, nothing answers", (row) => row.kind === "short" && row.trap],
    ["long, answerable", (row) => row.kind === "long" && !row.trap],
    ["long, nothing answers", (row) => row.kind === "long" && row.trap],
    ["scale: newest of 91", (row) => row.kind === "scale"],
    ["one content word", (row) => row.kind === "question"],
    ["model-typed (in-sample)", (row) => row.kind === "typed"],
    ["held-out phrasings", (row) => row.kind === "heldout"],
  ];
  lines.push("group                   n   hit rate   precision   first is gold   empty   hits per query");
  for (const [name, test] of groups) {
    const picked = rows.filter(test);
    const returned = picked.reduce((sum, row) => sum + row.returned, 0);
    const gold = picked.reduce((sum, row) => sum + row.gold, 0);
    const hit = picked.filter((row) => row.gold > 0).length;
    const empty = picked.filter((row) => row.returned === 0).length;
    const trap = picked.length > 0 && picked.every((row) => row.trap);
    const firsts = picked.filter((row) => row.first !== undefined);
    lines.push(
      `${name.padEnd(22)} ${String(picked.length).padStart(3)}   ${trap ? "n/a" : share(hit, picked.length).padStart(6)}     ${trap ? "n/a" : share(gold, returned).padStart(6)}      ${trap ? "n/a" : share(firsts.filter((row) => row.first === true).length, firsts.length).padStart(6)}        ${share(empty, picked.length).padStart(4)}   ${(returned / Math.max(1, picked.length)).toFixed(1)}`,
    );
  }
  const missed = rows.filter((row) => !row.trap && row.gold === 0);
  lines.push(`missed (${missed.length}): ${missed.map((row) => JSON.stringify(row.query)).join(", ")}`);
  const falsely = rows.filter((row) => row.trap && row.returned > 0);
  lines.push(
    `returned something to a query nothing answers (${falsely.length}): ${falsely.map((row) => `${JSON.stringify(row.query)} x${row.returned}`).join(", ")}`,
  );
  return lines;
}

/** Messages that all say one word, the newest holding the answer: 90 older rentals and then the plan for Sunday. */
const SCALE_WORD = "kayak";
const SCALE_GOLD = /dry bag/iu;
const SCALE_QUERIES = ["kayak", "Kayak", "kayaking", "where is my kayak", "when is my next kayak trip", "what do I bring to the kayak"];
const SCALE_ITEM: Item = { id: "kayak-scale", gold: SCALE_GOLD };

function scaleMessages(after: Said): Said[] {
  const older = Array.from({ length: 90 }, (_, at) => ({
    seq: after.seq + 1 + at,
    at: after.at + (at + 1) * 60_000,
    from: "person" as const,
    text: `Booked a ${SCALE_WORD} for Saturday number ${at + 1} at Pier ${at + 1} with the club`,
  }));
  const last = older[older.length - 1] as Said;
  return [
    ...older,
    { seq: last.seq + 1, at: last.at + 60_000, from: "person", text: `My next ${SCALE_WORD} trip is Sunday at 9am from Pier 39, bring the dry bag` },
  ];
}

interface Question {
  readonly question: string;
  /** The one word the question leaves; the answer does not hold it and every row of `others` does. */
  readonly word: string;
  readonly answer: string;
  readonly others: readonly string[];
}

const QUESTIONS: readonly Question[] = [
  {
    question: "when is my birthday",
    word: "birthday",
    answer: "I was born on March 3rd, 1990",
    others: [
      "Remind me to buy a birthday card for Dad",
      "Rosa's birthday dinner is booked for Friday",
      "What should I get a coworker for her birthday?",
      "Birthday playlist ideas for the party please",
      "Is it rude to skip a friend's birthday party?",
      "The birthday cake order is confirmed for Saturday",
      "Write a birthday message for my aunt in Lisbon",
      "Plan a surprise birthday for Sam next month",
    ],
  },
  {
    question: "what do I drive",
    word: "drive",
    answer: "my car is a 2019 Subaru Outback",
    others: [
      "How long is the drive to Tahoe from here?",
      "Remind me to back up my drive before the trip",
      "The drive to the airport takes forty minutes",
      "Is it a scenic drive from Lisbon to Porto?",
      "Save this file to my drive",
      "Test drive the new EV on Saturday",
      "Drive carefully, the roads are icy tonight",
      "Which drive should I pick for the new laptop?",
    ],
  },
  {
    question: "where do I work",
    word: "work",
    answer: "My job is product designer at Northwind Labs",
    others: [
      "Work trip to Seattle is booked for May",
      "Should I work from home on Friday?",
      "The work call moved to 3pm",
      "Remind me to finish the work report",
      "How do I stop thinking about work at night?",
      "This work email needs a polite reply",
      "Work lunch with the design team tomorrow",
      "Does my work phone need the new profile?",
    ],
  },
  {
    question: "who is my landlord",
    word: "landlord",
    answer: "I pay 2100 rent to Mr. Alvarez on the first of the month",
    others: [
      "Draft a message to my landlord about the heater",
      "Landlord says the lease renews in March",
      "Can a landlord enter without notice?",
      "The landlord's repair guy is coming Thursday",
      "Landlord inspection is next week",
      "Is a landlord allowed to raise rent mid lease?",
      "Send the landlord the signed form",
      "Ask the landlord about parking",
    ],
  },
  {
    question: "who is my doctor",
    word: "doctor",
    answer: "Dr. Patel at Mercy Clinic has been my physician since 2018",
    others: [
      "Doctor appointment is at 4pm Wednesday",
      "What should I ask the doctor about my knee?",
      "Remind me to call the doctor for a refill",
      "The doctor said to rest for a week",
      "Find a doctor near the hotel in Lisbon",
      "I need a doctor's note for my manager",
      "Is it normal to wait an hour at the doctor?",
      "Doctor Who marathon this weekend",
    ],
  },
  {
    question: "what is my salary",
    word: "salary",
    answer: "My pay is 95k a year before taxes",
    others: [
      "Is a 10% raise on my salary reasonable?",
      "How do I negotiate salary for a new job?",
      "Salary survey for designers in Portland",
      "Put salary in the budget sheet",
      "Salary talk with my manager on Friday",
      "What is the average salary of a nurse?",
      "The application asks for my salary history",
      "Does salary count towards the loan?",
    ],
  },
  {
    question: "when do I wake up",
    word: "wake",
    answer: "My alarm goes off at 6:30 every weekday",
    others: [
      "Wake me at 7 tomorrow",
      "Book a wake up call at the hotel for 6",
      "I wake up with a sore neck lately",
      "How can I wake up earlier without coffee?",
      "Set a wake light for the mornings",
      "The wake word on my speaker keeps misfiring",
      "The kids wake up at five on Saturdays",
      "Wake the build server when deploys finish",
    ],
  },
  {
    question: "where do I live",
    word: "live",
    answer: "My address is 42 Larkspur Lane, Portland",
    others: [
      "Live music at the pier on Saturday",
      "Where can I watch the game live?",
      "I live for Sunday brunch",
      "Do tomatoes live through a frost?",
      "How long do ficus trees live indoors?",
      "Live translation app for the trip",
      "Stream the show live tonight",
      "Live in the moment, says my sister",
    ],
  },
  {
    question: "when is my anniversary",
    word: "anniversary",
    answer: "We got married on June 14th, 2016",
    others: [
      "Anniversary dinner reservation ideas",
      "A gift for our anniversary under 100",
      "Card wording for my parents' anniversary",
      "The anniversary sale ends Sunday",
      "Anniversary trip to Lisbon?",
      "Flowers for the anniversary",
      "Which anniversary is paper?",
      "Anniversary playlist please",
    ],
  },
];

/** Each question's rows, in an order where the answer comes after half of the others, then after the world's own messages. */
function questionMessages(after: Said): { messages: Said[]; gold: Map<string, RegExp> } {
  let seq = after.seq;
  let at = after.at;
  const messages: Said[] = [];
  const gold = new Map<string, RegExp>();
  for (const each of QUESTIONS) {
    const rows = [...each.others.slice(0, 4), each.answer, ...each.others.slice(4)];
    for (const text of rows) {
      seq += 1;
      at += 60_000;
      messages.push({ seq, at, from: "person", text });
    }
    gold.set(each.question, new RegExp(each.answer.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu"));
  }
  return { messages, gold };
}

/** What is wrong with a question against the corpus: it must leave exactly one content word, and only its answer may lack that word. */
function checkQuestion(each: Question): string[] {
  const problems: string[] = [];
  if (termsOf(each.question).length !== 1) {
    problems.push(`question ${JSON.stringify(each.question)} leaves ${termsOf(each.question).length} content words, not one`);
  }
  const has = (said: string): boolean => termsOf(said).includes(termsOf(each.word)[0] as number);
  if (has(each.answer)) {
    problems.push(`the answer to ${JSON.stringify(each.question)} holds the word`);
  }
  for (const other of each.others.filter((said) => !has(said))) {
    problems.push(`${JSON.stringify(other)} does not hold the word of ${JSON.stringify(each.question)}`);
  }
  return problems;
}

/** What is wrong with an item against the corpus: a trap whose words are in it, or an answerable item nothing in it answers. */
function checkItem(item: Item, textOf: ReadonlyMap<string, string>): string[] {
  if (item.absent !== undefined) {
    const present = [...textOf].filter(([, text]) => (item.absent as RegExp).test(text));
    return present.length === 0 ? [] : [`the trap's words are in the corpus: ${present.map(([id]) => id).join(", ")}`];
  }
  return [...textOf.values()].some((text) => (item.gold as RegExp).test(text)) ? [] : [`item ${item.id}: nothing in the corpus is gold`];
}

async function ask(memory: FakeMemory, item: Item, kind: Row["kind"], query: string, limit: number, textOf: ReadonlyMap<string, string>): Promise<Row> {
  const found = await memory.search({ query, sources: "all", limit, chatLimit: limit, journalLimit: 0 }, AbortSignal.timeout(60_000));
  const isGold = (id: string): boolean => item.gold?.test(textOf.get(id) ?? "") === true;
  const returned = [...found.notes.map((note) => `note:${note.id}`), ...found.chats.map((chat) => `chat:${chat.seq}`)];
  const top = found.chats[0];
  const placed = found.chats.findIndex((chat) => isGold(`chat:${chat.seq}`));
  return {
    item: item.id,
    kind,
    query,
    trap: item.absent !== undefined,
    returned: returned.length,
    gold: returned.filter(isGold).length,
    place: placed + 1,
    how: found.chats.map((chat) => chat.how),
    ...(top === undefined ? {} : { first: isGold(`chat:${top.seq}`) }),
  };
}

/**
 * What a chat model typed into `note_search` for these questions (deepseek-v4.1-flash and claude-sonnet-5, asked with the tool's own
 * description; 14 of the 18 first queries were three words or fewer): a bare word, "my" and the word, a rewording, or a list of related words. Per question word.
 */
const TYPED: Readonly<Record<string, readonly string[]>> = {
  birthday: ["birthday", "my birthday", "when's my birthday", "born date of birth", "my birthday date"],
  drive: ["car I drive", "my car", "what car do I drive"],
  work: ["where do I work", "my job employer workplace", "where I work job employer", "my job"],
  landlord: ["landlord", "my landlord", "who's my landlord"],
  doctor: ["doctor", "my doctor", "who's my doctor"],
  salary: ["salary", "my salary", "how much I earn per month, pay, income"],
  wake: ["wake up time morning routine", "alarm clock sleep schedule", "what time do I usually wake up", "wake up time"],
  live: ["my address", "where I live home address", "where I live"],
  anniversary: ["anniversary", "our anniversary date", "our anniversary"],
};

/**
 * What four models (gemini-3.8-flash, gpt-5.6-luna, kimi-k3 and claude-sonnet-5.5) typed into `note_search` for nine new wordings of the same questions ("What's my
 * date of birth again?", "Who do I work for?", ...), given the tool's description as it stands in the head of #2072: 39 distinct queries. They were collected after
 * the ranker was chosen and not used to choose it, so this is the group to read for how it does on wordings it was not fitted to
 * (hit rate 90% against 87% for the cliff head and for main's query cut; first is gold 46%, 41% and 39%). Per question word.
 */
const HELD_OUT: Readonly<Record<string, readonly string[]>> = {
  birthday: ["date of birth birthday born", "date of birth birthday DOB", "my date of birth", "date of birth", "my birthday"],
  drive: ["car vehicle drive", "what car do I have", "my car"],
  work: [
    "work job employer company",
    "Who do I work for? employer, company, job",
    "who do I work for employer job company",
    "Who do I work for? employer",
    "my job, company I work at",
  ],
  landlord: ["landlord", "my landlord's name", "landlord name", "landlord's name", "What's my landlord's name?"],
  doctor: [
    "doctor appointment primary care physician see",
    "which doctor should I see doctor appointment medical issue",
    "which doctor do I see, doctor appointment, physician name",
    "which doctor do I see",
    "doctor appointment",
  ],
  salary: [
    "salary income make earn job pay",
    "How much do I make? salary income pay earnings compensation",
    "How much do I make? salary income pay earnings",
    "how much do I make salary income",
    "paycheck pay per hour wage",
  ],
  wake: [
    "wake up morning get up alarm",
    "When do I get up in the morning? usual wake-up time",
    "when do I get up in the morning wake up time",
    "When do I get up in the morning?",
    "wake up time alarm morning",
  ],
  live: ["home address", "my home address", "What's my home address? where I live"],
  anniversary: ["wedding anniversary", "our wedding anniversary date", "When's our wedding anniversary?"],
};

/** The one-content-word questions, asked of the world with their messages added. */
async function askQuestions(
  rig: Awaited<ReturnType<typeof buildRig>>,
  embed: Embedder,
  limit: number,
  textOf: ReadonlyMap<string, string>,
  problems: string[],
): Promise<Row[]> {
  const asked = questionMessages(rig.messages.at(-1) as Said);
  const memory = new FakeMemory({ messages: [...rig.messages, ...asked.messages], notes: rig.notes, embed, spent: () => undefined });
  const questionText = new Map([...textOf, ...asked.messages.map((message): [string, string] => [`chat:${message.seq}`, message.text])]);
  const rows: Row[] = [];
  for (const each of QUESTIONS) {
    problems.push(...checkQuestion(each));
    const item: Item = { id: `question-${each.word}`, gold: asked.gold.get(each.question) as RegExp };
    rows.push(await ask(memory, item, "question", each.question, limit, questionText));
    for (const typed of TYPED[each.word] ?? []) {
      rows.push(await ask(memory, item, "typed", typed, limit, questionText));
    }
    for (const typed of HELD_OUT[each.word] ?? []) {
      rows.push(await ask(memory, item, "heldout", typed, limit, questionText));
    }
  }
  return rows;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { cache: { type: "string" }, out: { type: "string" }, arm: { type: "string", default: "run" }, limit: { type: "string", default: "6" } },
  });
  if (values.cache === undefined) {
    process.stderr.write("--cache <file> is required.\n");
    return 2;
  }
  const key = process.env.OPENROUTER_API_KEY;
  const kept = cached(resolve(values.cache), key === undefined || key === "" ? undefined : { baseUrl: "https://openrouter.ai/api/v1", key });
  const rig = await buildRig({ embed: kept.embed, spent: () => undefined });
  const limit = Number(values.limit);
  const textOf = new Map<string, string>();
  for (const message of rig.messages) {
    textOf.set(`chat:${message.seq}`, message.text);
  }
  for (const note of rig.notes) {
    textOf.set(`note:${note.id}`, note.text);
  }
  const problems = ITEMS.flatMap((item) => checkItem(item, textOf));
  const rows: Row[] = [];
  for (const item of ITEMS) {
    for (const kind of ["short", "long"] as const) {
      for (const query of item[kind] ?? []) {
        rows.push(await ask(rig.memory, item, kind, query, limit, textOf));
      }
    }
  }
  const extra = scaleMessages(rig.messages.at(-1) as Said);
  const scaled = new FakeMemory({ messages: [...rig.messages, ...extra], notes: rig.notes, embed: kept.embed, spent: () => undefined });
  const scaleText = new Map([...textOf, ...extra.map((message): [string, string] => [`chat:${message.seq}`, message.text])]);
  for (const query of SCALE_QUERIES) {
    rows.push(await ask(scaled, SCALE_ITEM, "scale", query, limit, scaleText));
  }
  rows.push(...(await askQuestions(rig, kept.embed, limit, textOf, problems)));
  kept.save();
  const lines = summarize(rows, `arm: ${values.arm}, limit ${limit} notes and ${limit} chats, ${rows.length} queries, ${kept.sent()} texts embedded this run`);
  for (const problem of problems) {
    lines.push(`PROBLEM ${problem}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  if (values.out !== undefined) {
    writeFileSync(resolve(values.out), JSON.stringify({ arm: values.arm, rows }, null, 1));
  }
  return 0;
}

process.exitCode = await main();
