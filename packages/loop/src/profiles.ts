// `sylo note profile` (lab): a whole domain, person or group read from the notes in memory, with no model and no search. The same render is what a guide's
// pre-load attaches. Pure: it reads the notes it is given and no store. A line is a live, renderable note (`renderable`), so nothing here says more than the
// general memory may.
import { estimateTokens, fitTokens } from "@sylo/protocol/tokens";
import { DOMAINS, type Domain, domainOf, domainOfTopic, isSensitiveDomain, scopeOf } from "./domains.ts";
import { carriesLead, readsAsInstruction } from "./extract.ts";
import { type GeneralNote, renderable } from "./general-memory.ts";
import { fromThePerson, keptByTheirTurn, shortDay, touchedAt } from "./lately.ts";
import { type Page, subjectKey } from "./store.ts";
import { personLines } from "./subject-index.ts";

/** The most lines one profile prints. */
export const PROFILE_LINES = 80;

export interface ProfileInput {
  readonly notes: readonly GeneralNote[];
  readonly pages?: readonly Pick<Page, "address" | "title" | "article" | "at">[];
  readonly leaveOut: readonly string[];
}

function flat(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
}

function dayLabel(note: GeneralNote): string {
  const day = note.day ?? new Date(touchedAt(note)).toISOString().slice(0, 10);
  return shortDay(day).replace(/^\w+ /u, "");
}

function observed(note: GeneralNote): boolean {
  return !fromThePerson(note) && !keptByTheirTurn(note);
}

/** `plain`: the row is the note's words alone (the command's read, which gives the model no date or mark to echo); else with who said it and when. */
function lineOf(note: GeneralNote, attribution?: string, plain = false): string {
  const words = flat(note.text);
  const quoted = readsAsInstruction(words) || carriesLead(words);
  const body = quoted ? `They said: "${words.slice(0, 120)}"` : words;
  const withWho = attribution === undefined ? body : `${body} (with ${attribution})`;
  return plain ? `- ${withWho}` : `- ${withWho} (${observed(note) ? "observed, " : ""}${dayLabel(note)})`;
}

function liveFor(input: ProfileInput, note: GeneralNote): boolean {
  return renderable(note, input.leaveOut, note.claim === "preference" ? "any" : "fact") && note.claim !== "event";
}

/** The note as it was before a newer one replaced it, so history can ask whether it was fit to show. */
function withoutReplacement(note: GeneralNote): GeneralNote {
  const { replacedBy: _replaced, faded: _faded, ...rest } = note;
  return rest;
}

function personOf(note: GeneralNote): string | undefined {
  return (note.about ?? []).find((subject) => subject.kind === "person" || subject.kind === "pet")?.name;
}

function capped(lines: readonly string[], more: string): string {
  if (lines.length <= PROFILE_LINES) {
    return lines.join("\n");
  }
  return [...lines.slice(0, PROFILE_LINES), `(${lines.length - PROFILE_LINES} more lines${more})`].join("\n");
}

/** Every live note of a domain, durable first, then each occasion apart ("Only for: <occasion>"); `history` adds what a newer note replaced. */
export function renderDomain(input: ProfileInput, domain: Domain, history: boolean, today: string, plain = false): string {
  if (isSensitiveDomain(domain)) {
    return `${domain} notes are never shown here.`;
  }
  const inDomain = input.notes.filter((note) => personOf(note) === undefined && domainOf(note) === domain);
  const live = inDomain.filter((note) => liveFor(input, note) && !(note.until !== undefined && note.until < today));
  const durable = live.filter((note) => scopeOf(note).kind === "durable").sort((a, b) => touchedAt(b) - touchedAt(a) || b.id - a.id);
  const occasions = new Map<string, GeneralNote[]>();
  for (const note of live.filter((each) => scopeOf(each).kind === "occasion")) {
    const label = scopeOf(note).label ?? "one occasion";
    occasions.set(label, [...(occasions.get(label) ?? []), note]);
  }
  const lines: string[] = durable.map((note) => lineOf(note, undefined, plain));
  for (const [label, notes] of occasions) {
    lines.push(`Only for: ${label}`, ...notes.map((note) => lineOf(note, undefined, plain)));
  }
  if (history) {
    const replaced = inDomain.filter(
      (note) => note.replacedBy !== undefined && note.claim !== "event" && renderable(withoutReplacement(note), input.leaveOut, "fact"),
    );
    lines.push(...replaced.map((note) => `- no longer current${plain ? "" : ` since ${dayLabel(note)}`}: ${flat(note.text)}`));
  }
  if (lines.length === 0) {
    return `Nothing kept for ${domain} yet.`;
  }
  return capped([`${domain} (live notes; "Only for" lines hold for that occasion alone)`, ...lines], "; sylo note search finds them");
}

/** The subject a target names: the full name, or a first name that only one subject starts with. */
function subjectNamed(input: ProfileInput, target: string): { readonly name: string; readonly kind: string } | undefined {
  const key = subjectKey(target);
  const all = new Map<string, { name: string; kind: string }>();
  for (const note of input.notes) {
    for (const subject of note.about ?? []) {
      all.set(subjectKey(subject.name), subject);
    }
  }
  const exact = all.get(key);
  if (exact !== undefined) {
    return exact;
  }
  const firsts = [...all.values()].filter((subject) => subject.name.toLowerCase().split(/\s+/u)[0] === key);
  return firsts.length === 1 ? firsts[0] : undefined;
}

/** A person's or a group's page: the page's first sentence when its citations are clean, then every live note about them. A group holds only notes about the group, never a member's. */
export function renderSubject(input: ProfileInput, target: string, history: boolean, plain = false): string | undefined {
  const subject = subjectNamed(input, target);
  if (subject === undefined) {
    return undefined;
  }
  const key = subjectKey(subject.name);
  const person = subject.kind === "person" || subject.kind === "pet";
  const about = input.notes.filter((note) => (note.about ?? []).some((each) => subjectKey(each.name) === key));
  const own = person ? about : about.filter((note) => personOf(note) === undefined);
  const live = own.filter((note) => liveFor(input, note)).sort((a, b) => touchedAt(b) - touchedAt(a) || b.id - a.id);
  const lead = person
    ? personLines(input.pages ?? [], input.notes, input.leaveOut, (cited) => renderable(cited as GeneralNote, input.leaveOut, "fact")).get(key)
    : undefined;
  const lines = live.map((note) => {
    const others = (note.about ?? []).filter((each) => subjectKey(each.name) !== key).map((each) => each.name);
    return lineOf(note, others.length > 0 ? others.join(", ") : undefined, plain);
  });
  if (history) {
    const replaced = own.filter(
      (note) => note.replacedBy !== undefined && note.claim !== "event" && renderable(withoutReplacement(note), input.leaveOut, "fact"),
    );
    lines.push(...replaced.map((note) => `- no longer current${plain ? "" : ` since ${dayLabel(note)}`}: ${flat(note.text)}`));
  }
  if (lead === undefined && lines.length === 0) {
    return `Nothing kept about ${subject.name} yet.`;
  }
  return capped(
    [`${subject.name} (${subject.kind}${person ? "" : "; only notes about the group itself"})`, ...(lead === undefined ? [] : [`Who: ${lead}`]), ...lines],
    "",
  );
}

/** What `sylo note profile <target>` prints: a domain, else a person or group, else what could be asked for. */
export function renderProfile(input: ProfileInput, target: string, history: boolean, today: string, plain = false): string {
  const domain = domainOfTopic(target);
  if (domain !== undefined) {
    return renderDomain(input, domain, history, today, plain);
  }
  return (
    renderSubject(input, target, history, plain) ??
    `Nothing kept as "${target}". Domains: ${DOMAINS.filter((each) => !isSensitiveDomain(each)).join(", ")}; or a person's or group's name from sylo note subjects.`
  );
}

/** The closing line of a pre-load: the profile is the person's own words, so the work names what it used and keeps an occasion to its occasion. */
export const PRELOAD_CLOSING = "Name each line you use; for an 'Only for <occasion>' line that matches this work, say it applies to that occasion only.";

/** The domains' profiles a guide pre-loads, in one block that stays within `maxTokens`; what does not fit is named for a read of its own. */
export function renderPreload(
  input: ProfileInput,
  domains: readonly Domain[],
  today: string,
  maxTokens: number,
): { readonly text: string; readonly tokens: number; readonly shown: readonly Domain[] } | undefined {
  const parts: string[] = [];
  const shown: Domain[] = [];
  const left: Domain[] = [];
  let room = maxTokens - estimateTokens(`${PRELOAD_CLOSING}\nWhat they have saved for this kind of work:`);
  for (const domain of domains) {
    const body = renderDomain(input, domain, false, today);
    if (body.startsWith("Nothing kept") || body.endsWith("never shown here.")) {
      continue;
    }
    if (room <= 40) {
      left.push(domain);
      continue;
    }
    const share = fitTokens(body, room).trimEnd();
    parts.push(share);
    shown.push(domain);
    room -= estimateTokens(`${share}\n`);
    if (share.length < body.length) {
      left.push(domain);
    }
  }
  if (parts.length === 0) {
    return undefined;
  }
  const also = left.length === 0 ? [] : [`Also: ${left.map((domain) => `sylo note profile ${domain.toLowerCase()}`).join(", ")}`];
  const text = ["What they have saved for this kind of work:", ...parts, ...also, PRELOAD_CLOSING].join("\n");
  return { text, tokens: estimateTokens(text), shown };
}
