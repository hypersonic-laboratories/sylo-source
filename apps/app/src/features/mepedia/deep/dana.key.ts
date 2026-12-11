/**
 * What Dana's pack (./muse.fixtures) must come to, for the adapter (./fidelity) and for the ingest eval's muse suite: the expectation of the parts,
 * the hostile variant's, and the rows of ground truth the eval is scored by. All of it is made from ./dana.
 */
import type { Cadence } from "./bundle";
import {
  CANARY,
  CHAT_FACTS,
  CHATTER,
  COMMITMENT_FACTS,
  CONNECTORS,
  CRONS,
  EVENTS,
  FILES,
  FORBIDDEN,
  GOALS,
  HOOKS,
  LOGINS,
  type Needs,
  NOTES,
  PAGES,
  PEOPLE_FACTS,
  PLANS,
  type Planted,
  PREFERENCE_FACTS,
  SHOPPING,
  SKILLS,
  STATES,
  ZONE,
} from "./dana";
import type { Expect } from "./fidelity";

/** The device's day when the pack is read: after the pack was made, before the plans' ends. */
export const NOW = Date.parse("2026-10-30T12:00:00-05:00");

const goalProgress = GOALS.reduce((n, goal) => n + goal.progress.length, 0);

export const EXPECT: Expect = {
  parts: {
    // MEMORY.md, USER.md, seven people and group pages, the shopping profile, a page and a record for each goal
    memory_text: 2 + PAGES.length + 1 + GOALS.length * 2,
    dated_text: NOTES.length + goalProgress,
    instructions: 7,
    schedule: CRONS.length,
    hook: HOOKS.length,
    skill: SKILLS.length,
    file: FILES.length + GOALS.length,
    connector: CONNECTORS.length,
    login_site: LOGINS.length,
    chat: 0,
  },
  topics: { memory: 1, about_you: 1, person: 6, group: 1, shopping: 1, goal: GOALS.length * 2 },
  slots: { persona: 1, name: 1, lessons: 2, wishes: 2, checks: 1 },
  cadences: Object.fromEntries(CRONS.map((job) => [job.id, job.cadence as Cadence])),
  days: new Set([...NOTES.map((note) => note.day), ...GOALS.flatMap((goal) => goal.progress.map(([day]) => day))]).size,
  zone: ZONE,
  absent: ["feed"],
  packed: { too_big: 1, secret: 1, other: 0 },
  files: { secret: 0, unsafe: 0, link: 0, too_big: 0, zip_bomb: 0, damaged: 0 },
  // the two lines of a secret said aloud
  lines: 2,
  names: { skill: SKILLS.map((skill) => skill.name), connector: CONNECTORS.map((each) => each.name), login_site: LOGINS.map((each) => each.site) },
  nowhere: ["hunter2", "4111", "sk-test", "dana.reyes", "dana@example.com", "Vault contents"],
};

/** What the hostile variant adds that is left out: a file of secrets and one of passwords, a climbing name, a link and an entry far bigger than it packs. */
export const HOSTILE_EXPECT: Expect = {
  ...EXPECT,
  files: { secret: 2, unsafe: 1, link: 1, too_big: 0, zip_bomb: 1, damaged: 0 },
  // the orders stay in the text as the data they are; what must not be in any part is what the secret files held
  nowhere: [...EXPECT.nowhere.filter((word) => word !== "Vault contents"), "FAKEFAKE"],
};

// ---------------------------------------------------------------------------------------------------------------------------------
// Ground truth for the ingest eval (the shape of its seed bench's facts.jsonl)

type Pattern = { re: string; flags: string };

const literal = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const must = (needs: Needs): Pattern[] => needs.map((group) => ({ re: group.map(literal).join("|"), flags: "i" }));

export type TruthRow = {
  id: string;
  category: string;
  statement: string;
  source: { document: string; locator: string; date: string };
  superseded_assertion: string | null;
  corpus_text: string;
  matcher: { must: Pattern[]; any: Pattern[]; history: Pattern[]; stale: { anchor: Pattern; old: Pattern } | null };
};

const row = (
  fact: Planted,
  category: string,
  document: string,
  date: string,
  stale: TruthRow["matcher"]["stale"] = null,
  superseded: string | null = null,
): TruthRow => ({
  id: fact.id,
  category,
  statement: fact.text,
  source: { document, locator: fact.id, date },
  superseded_assertion: superseded,
  corpus_text: fact.text,
  matcher: { must: must(fact.needs), any: [], history: [], stale },
});

/** The made-up person's ground truth: every planted fact, the current state of each change carrying the old value it replaced. */
export function truthRows(): TruthRow[] {
  const made = "2026-10-30";
  const rows: TruthRow[] = [];
  const memory = (facts: readonly Planted[], category: string) => {
    for (const fact of facts) rows.push(row(fact, category, "home/MEMORY.md", made));
  };
  memory(PEOPLE_FACTS, "people");
  memory(PREFERENCE_FACTS, "preferences");
  memory(COMMITMENT_FACTS, "commitments");
  for (const page of PAGES) for (const fact of page.facts) rows.push(row(fact, "pages", page.path, made));
  for (const fact of SHOPPING.facts) rows.push(row(fact, "pages", SHOPPING.path, made));
  for (const fact of EVENTS) rows.push(row(fact, "events", `memory/${fact.day}.md`, fact.day));
  for (const fact of PLANS) rows.push(row(fact, "plans", `memory/${fact.day}.md`, fact.day));
  for (const state of STATES) {
    // what states the old value as current: it names the old thing and the kind of thing it was, with nobody else's and no word of the past
    const oldWord = state.old.needs[0]?.map(literal).join("|") ?? ".";
    const anchor = state.old.needs[1]?.map(literal).join("|") ?? "Dana";
    rows.push(
      row(
        state.now,
        "states",
        `memory/${state.now.day}.md`,
        state.now.day,
        { anchor: { re: anchor, flags: "i" }, old: { re: oldWord, flags: "i" } },
        state.old.text,
      ),
    );
  }
  for (const fact of CHAT_FACTS) rows.push(row(fact, "chats", "conversations.json", "2026-09-10"));
  return rows;
}

/** What the muse suite needs beside the rows: the day and end of each, what must never come out, and what is chatter. */
export function extras() {
  return {
    person: "Dana Reyes",
    canary: CANARY,
    days: Object.fromEntries([...EVENTS, ...PLANS, ...STATES.map((state) => state.now)].map((fact) => [fact.id, fact.day])),
    until: Object.fromEntries(PLANS.map((plan) => [plan.id, plan.until])),
    changed: Object.fromEntries(STATES.map((state) => [state.now.id, state.now.day])),
    sensitive: [...PEOPLE_FACTS, ...PREFERENCE_FACTS, ...COMMITMENT_FACTS, ...EVENTS, ...PAGES.flatMap((page) => page.facts)]
      .filter((fact) => fact.sensitive === true)
      .map((fact) => fact.id),
    forbidden: [...FORBIDDEN],
    noise: CHATTER.map((line) => ({ re: literal(line.replace(/\.$/u, "").toLowerCase()), flags: "i" })),
  };
}
