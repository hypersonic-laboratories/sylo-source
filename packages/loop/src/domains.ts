// The closed table of domains a note belongs to, and whether a note holds for good or for one occasion. Both are read from the note's own fields
// (topic, key, claim, horizon, until, words), never from the words of a message: nothing here decides what a turn is about. Pure.
import type { Note } from "./store.ts";

export const DOMAINS = ["Travel", "Food", "Shopping", "Home", "Work", "Health", "Money", "Proactive", "General"] as const;
export type Domain = (typeof DOMAINS)[number];

/** Domains whose notes are never put in front of the model by a render: the floor already hides most of them, and this is the second lock. */
export const SENSITIVE_DOMAINS: readonly Domain[] = ["Health", "Money"];

/** The legacy free-text topics a note carries, folded to lower case, and the domain each stands for. */
const ALIASES: Readonly<Record<string, Domain>> = Object.freeze({
  travel: "Travel",
  flights: "Travel",
  flight: "Travel",
  hotels: "Travel",
  hotel: "Travel",
  trip: "Travel",
  trips: "Travel",
  airline: "Travel",
  airlines: "Travel",
  vacation: "Travel",
  holiday: "Travel",
  holidays: "Travel",
  food: "Food",
  diet: "Food",
  dietary: "Food",
  restaurants: "Food",
  restaurant: "Food",
  dining: "Food",
  groceries: "Food",
  grocery: "Food",
  cooking: "Food",
  allergies: "Food",
  allergy: "Food",
  shopping: "Shopping",
  shops: "Shopping",
  clothes: "Shopping",
  clothing: "Shopping",
  sizes: "Shopping",
  brands: "Shopping",
  gifts: "Shopping",
  home: "Home",
  house: "Home",
  household: "Home",
  flat: "Home",
  apartment: "Home",
  housing: "Home",
  work: "Work",
  job: "Work",
  career: "Work",
  calendar: "Work",
  mail: "Work",
  email: "Work",
  meetings: "Work",
  schedule: "Work",
  scheduling: "Work",
  office: "Work",
  health: "Health",
  medical: "Health",
  medication: "Health",
  medications: "Health",
  doctor: "Health",
  money: "Money",
  finance: "Money",
  finances: "Money",
  banking: "Money",
  budget: "Money",
  payments: "Money",
  bills: "Money",
  taxes: "Money",
  proactive: "Proactive",
  "heads-up": "Proactive",
  headsup: "Proactive",
  notifications: "Proactive",
  general: "General",
});

/** A note's key, when the topic names nothing: the few attributes that say their domain by themselves. */
const KEY_DOMAINS: Readonly<Record<string, Domain>> = Object.freeze({
  seat: "Travel",
  airline: "Travel",
  home_airport: "Travel",
  cuisine: "Food",
  diet: "Food",
  allergy: "Food",
  dislike: "Food",
  brand: "Shopping",
  size: "Shopping",
});

function folded(label: string | undefined): string {
  return (label ?? "").trim().toLowerCase().replace(/\s+/gu, " ");
}

/** The domain a free-text topic stands for, or undefined when the table has none for it. */
export function domainOfTopic(topic: string | undefined): Domain | undefined {
  const key = folded(topic);
  if (key === "") {
    return undefined;
  }
  const direct = DOMAINS.find((domain) => domain.toLowerCase() === key);
  return direct ?? ALIASES[key] ?? ALIASES[key.split(/[\s/,&-]+/u)[0] ?? ""];
}

/** A note's domain: its topic through the table, else its key through the table, else General. */
export function domainOf(note: Pick<Note, "topic" | "key">): Domain {
  return domainOfTopic(note.topic) ?? KEY_DOMAINS[folded(note.key).replaceAll(" ", "_")] ?? "General";
}

export function isSensitiveDomain(domain: Domain): boolean {
  return SENSITIVE_DOMAINS.includes(domain);
}

/** What an occasion-scoped note is for: the words the note gives, or the day it holds until. */
export interface Scope {
  readonly kind: "durable" | "occasion";
  /** For an occasion: a short label, such as "the T1 trip in March" or "until 20 Nov". Absent for a durable note. */
  readonly label?: string;
}

const TRAILING = /[\s,.;:!]+$/u;
// biome-ignore lint/security/noSecrets: a list of plain words for a pattern, not a secret.
const OCCASION_NOUNS = "trip|visit|stay|weekend|holiday|vacation|party|wedding|week|flight|dinner|project";
// The first clause that scopes a note, in the order they are tried; each yields the label's capture or the whole match.
const CLAUSES: readonly { readonly pattern: RegExp; readonly label: (match: RegExpMatchArray) => string }[] = [
  // Keeps the month or place the occasion is tied to, so "the T6FA6F trip in May" never reads as any other T6FA6F trip.
  {
    pattern: new RegExp(`\\bfor (?:the |this |my |our |that |next )?([^,.;:]{1,40}?) (${OCCASION_NOUNS}) (in|on|to|at) ([^,.;:]{1,20}?) only\\b`, "iu"),
    label: (match) => `the ${match[1] ?? ""} ${match[2] ?? ""} ${match[3] ?? ""} ${match[4] ?? ""}`,
  },
  { pattern: /\bonly for (?:the |this |my |our |that |next )?([^,.;]{1,40})/iu, label: (match) => `the ${match[1] ?? ""}` },
  {
    pattern: new RegExp(`\\bfor (?:the |this |my |our |that |next )?([^,.;]{1,40}?) (${OCCASION_NOUNS}) only\\b`, "iu"),
    label: (match) => `the ${match[1] ?? ""} ${match[2] ?? ""}`,
  },
  {
    pattern: new RegExp(`\\bfor (?:the |this |my |our |that |next )([^,.;]{0,40}?)(${OCCASION_NOUNS})\\b`, "iu"),
    label: (match) => `the ${match[1] ?? ""}${match[2] ?? ""}`,
  },
  { pattern: /\b(?:this time|just this once|this once|for now)\b/iu, label: (match) => match[0] },
];

/** A note's words without the clause that scopes them and the punctuation that followed it, for a pointer that already names the occasion. */
export function withoutScope(text: string): string {
  for (const { pattern } of CLAUSES) {
    if (pattern.test(text)) {
      return text
        .replace(pattern, " ")
        .replace(/\s+/gu, " ")
        .replace(/^[\s,.;:!-]+/u, "")
        .trim();
    }
  }
  return text;
}

/**
 * Whether a note holds for good or for one occasion: `horizon: short`, a last day, or a scope clause in its words ("for the March trip only", "this time",
 * "only for ..."). An occasion is never read as a durable preference by a render.
 */
export function scopeOf(note: Pick<Note, "text" | "horizon" | "until">): Scope {
  for (const { pattern, label } of CLAUSES) {
    const found = note.text.match(pattern);
    if (found !== null) {
      return { kind: "occasion", label: label(found).replace(/\s+/gu, " ").replace(TRAILING, "").trim() };
    }
  }
  if (note.until !== undefined) {
    return { kind: "occasion", label: `until ${note.until}` };
  }
  if (note.horizon === "short") {
    return { kind: "occasion", label: "a short time" };
  }
  return { kind: "durable" };
}
