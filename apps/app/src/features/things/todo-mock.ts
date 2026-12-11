/**
 * The sample-data build's to-do list: what your Sylo would have seeded for a fresh account, from facts the way it works them out. Nothing is
 * written as done here; a starter is done only because its fact is true. Never reachable from a signed-in build (./todo-store.ts).
 */
import { STARTERS, type Starter, type StarterFact, type StarterSource } from "./starter-catalog";
import { deriveParents, type TodoItem, type TodoList } from "./todos";

/** What is true of the sample person, by fact; `connected` and its namespace are told apart. */
export type MockFacts = {
  readonly named: boolean;
  readonly hatched: boolean;
  readonly keptWords: boolean;
  readonly autonomy: boolean;
  readonly mail: boolean;
  readonly calendar: boolean;
  readonly imported: boolean;
  readonly image: boolean;
  readonly feed: boolean;
  readonly card: boolean;
  readonly routine: boolean;
};

/** A new sample account: it has been named and hatched in onboarding, and nothing else is true yet. */
export const FRESH_FACTS: MockFacts = {
  named: true,
  hatched: true,
  keptWords: false,
  autonomy: false,
  mail: false,
  calendar: false,
  imported: false,
  image: false,
  feed: false,
  card: false,
  routine: false,
};

/** The fact a starter waits for, as the sample facts hold it. */
function holds(facts: MockFacts, fact: StarterFact, namespace?: "mail" | "calendar"): boolean {
  switch (fact) {
    case "connected":
      return namespace === "calendar" ? facts.calendar : facts.mail;
    case "imported":
      return facts.imported;
    case "image_made":
      return facts.image;
    case "feed_brief_set":
      return facts.feed;
    case "card_added":
      return facts.card;
    case "routine_signed":
      return facts.routine;
    case "profile_named":
      return facts.named;
    case "profile_look":
      return facts.hatched;
    case "claimed":
      return facts.keptWords;
    case "autonomy_set":
      return facts.autonomy;
  }
}

/** The sample Sylo's features: images and the feed are not there yet; the wallet is where the build has one (`wallet`). */
export function mockHas(source: StarterSource, wallet: boolean): boolean {
  switch (source) {
    case "always":
    case "providers:mail":
      return true;
    case "providers:calendar":
    case "images":
    case "feed":
      return false;
    case "wallet":
      return wallet;
  }
}

/** A to-do's id: `t-` and ten base32 characters, as your Sylo makes them (stable here, so a link to one holds). */
function mockId(starter: Starter): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let n = starter.priority * 7919 + starter.id.length * 104729;
  let out = "";
  for (let i = 0; i < 10; i++) {
    n = (n * 1103515245 + 12345) % 2147483648;
    out += alphabet[n % 32];
  }
  return `t-${out}`;
}

/**
 * The list a fresh sample account gets. `all` offers every starter as well (a dev state, to see the ones that wait for a feature).
 * A starter whose fact is already true is written done, and the parents that follow from their children.
 */
export function seedTodos(facts: MockFacts, now: number, wallet: boolean, all = false): TodoList {
  const offered = STARTERS.filter((starter) => all || mockHas(starter.source, wallet)).map((starter) => starter.id);
  const written = STARTERS.filter((starter) => starter.soon || offered.includes(starter.id));
  const ids = new Map(written.map((starter) => [starter.id, mockId(starter)]));
  const items: TodoItem[] = written.map((starter, i) => {
    const done = starter.completedBy !== undefined && holds(facts, starter.completedBy.fact, starter.completedBy.namespace);
    const id = ids.get(starter.id) ?? mockId(starter);
    const parent = starter.parent === undefined ? undefined : ids.get(starter.parent);
    return {
      id,
      starter: starter.id,
      ...(parent === undefined ? null : { parent }),
      addedAt: now - (written.length - i) * 1000,
      ...(done ? { state: "done" as const, doneAt: now, by: "already" as const } : { state: "todo" as const }),
    };
  });
  const order = items.filter((item) => item.parent === undefined && item.state === "todo").map((item) => `t:${item.id}`);
  return { items: deriveParents(items, offered, now) as TodoItem[], order, offered };
}
