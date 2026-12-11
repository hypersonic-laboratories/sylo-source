// The two changes of a kept fact that a model may name by id (rule 472 and rule 457): correcting its words (`update`) and archiving it behind the fact
// that replaces it (`supersede`). The sweep's writer and an import's both make them here, so a change reads the same whoever asked for it.

import { statesOwn } from "@sylo/loop/details-move";
import type { KeptFact } from "@sylo/loop/extract";
import { archiveKindOf, type ClaimType, type Note, type NoteChange, type NoteMergeKind, type NoteTrait } from "@sylo/loop/store";
import { type Detail, type DetailInput, detailProblem } from "@sylo/protocol/client/details";

/** What of a change's fact the edit holds: its words and the members the store keeps beside them. */
export type ChangedFact = Pick<KeptFact, "text" | "about" | "key" | "value" | "sensitive" | "importance" | "confidence">;

/** What a change tells of where its words come from: the day they were said, the kind of claim, the last day they hold, and whether they are the person's own. */
export interface ChangeTags {
  readonly day?: string;
  readonly claim?: ClaimType;
  /** Lab: a preference's trait, as the checks kept it. */
  readonly trait?: NoteTrait;
  readonly until?: string;
  readonly said?: true;
}

/** The edit that gives `note` the words of `fact`: its importance, the typed pair, and the subjects the new words no longer name taken off (the checks allow no other change of them). */
export function correction(note: Note, fact: ChangedFact, tags: ChangeTags): NoteChange {
  const { until: named, ...rest } = tags;
  return {
    text: fact.text,
    importance: fact.importance,
    // The store only raises it: a plain saying of what was a guess makes it a stated fact.
    confidence: fact.confidence,
    ...rest,
    // A correction moves the last day of a fact that has one, and never gives a lasting fact an end.
    ...(note.until === undefined || named === undefined ? {} : { until: named }),
    ...((fact.about?.length ?? 0) < (note.about?.length ?? 0) ? { about: fact.about } : {}),
    ...(fact.key === undefined || fact.value === undefined ? {} : { key: fact.key, value: fact.value }),
    ...(fact.sensitive && note.unmarked !== true ? { sensitive: true } : {}),
    // The model judged the corrected words: the store reads only its backstop of secrets on them, not the wide list.
    judged: true as const,
  };
}

/**
 * The edit that archives a fact behind the one that took its place, dated by the day that one was said: history, never removed. `how` is why it took its
 * place (`NoteMergeKind`): `newer` when it says the fact is no longer so, `same` when it says the very same thing, `changed` when another import's fact
 * changed it (the fact is kept exactly as it was, so no `until`). Removing the fact that took the place brings a `same` or `changed` copy back current and never a `newer` one.
 */
export function replacement(replacedBy: number, day: string | undefined, how: NoteMergeKind): NoteChange {
  return { faded: true, replacedBy, merged: how, ...(day === undefined || how === "changed" ? {} : { until: day }) };
}

/** The edit that archives `was` behind `added`, the fact an import kept in its place: `newer`, or `changed` when `added` is another import's than `was`'s (`archiveKindOf`). */
export function archivedBehind(was: Note, added: Note, day: string | undefined): NoteChange {
  return replacement(added.id, day, archiveKindOf(was, added, "newer"));
}

/** Whether `source` wrote `note`: the writer of a fact is the first source it cites. */
export function wroteFact(note: Pick<Note, "sources">, source: string): boolean {
  return note.sources?.[0]?.source === source;
}

/**
 * What an import (`source`) does to a kept fact it names, the one rule every import write path follows (the sweep's writer under the import policy, a paste's reader):
 * an import changes the words of the facts it wrote and no other's. `edit`: as the sweep does (the import wrote the fact, or the change is the sweep's own).
 * `replace`: the import keeps its own fact, citing only itself, and archives the other behind it (`archivedBehind`). `cite`: the import only adds its citation
 * to the fact (a second saying), writing none of its words, confidence or marks.
 */
export function importMove(op: "update" | "supersede" | "corroborate", note: Pick<Note, "sources">, source: string): "edit" | "replace" | "cite" {
  if (op === "supersede") {
    return "replace";
  }
  if (wroteFact(note, source)) {
    return "edit";
  }
  return op === "update" ? "replace" : "cite";
}

/**
 * Whether a note is one a model's change may reach: kept by the server, as the call was shown it, not archived, not the person's own words, and not one
 * whose weight the person set (a pin). An import's change also leaves alone a fact the sweep took from the person's own chat (`said`): a pasted export is
 * older and weaker evidence than what the person said to Sylo.
 */
export function changeable(note: Note | undefined, shownVersion: number | undefined, by: "sweep" | "import" = "sweep"): note is Note {
  return (
    note !== undefined &&
    note.faded !== true &&
    note.by !== "you" &&
    note.importanceBy !== "you" &&
    note.sensitive !== true &&
    (by === "sweep" || note.said !== true) &&
    (shownVersion === undefined || note.version === shownVersion)
  );
}

/**
 * The typed keys that are the person's own identity: their birthday and their name, as the page and the details know them. A fact about the person
 * themselves (no subject) typed so is a detail and never a note (client protocol, rule 832): the person has one place for them, Personal Info.
 */
const OWN_DETAIL_KEYS: Readonly<Record<string, { readonly type: "birthday" | "name"; readonly label?: string }>> = Object.freeze({
  birthday: Object.freeze({ type: "birthday" as const }),
  name: Object.freeze({ type: "name" as const }),
  legal_name: Object.freeze({ type: "name" as const, label: "Legal name" }),
});

/**
 * The detail a fact states, when it is the person's own birthday or name: typed `birthday`, `name` or `legal_name`, about no subject, a value that is
 * one, and words (the fact's text and its quote) that say it of the person and no one else (`statesOwn`, against `others`, the names of the people
 * and pets noted). `types` narrows what is taken: an import keeps a birthday only, as a pasted name is as likely a contact's.
 */
export function ownDetail(
  fact: { readonly about?: readonly unknown[]; readonly key?: string; readonly value?: string; readonly text: string; readonly quote?: string },
  others: readonly string[],
  types: readonly ("birthday" | "name")[] = ["birthday", "name"],
): DetailInput | undefined {
  const kind = fact.key !== undefined && Object.hasOwn(OWN_DETAIL_KEYS, fact.key) ? OWN_DETAIL_KEYS[fact.key] : undefined;
  const value = fact.value?.trim();
  if (
    kind === undefined ||
    !types.includes(kind.type) ||
    value === undefined ||
    (fact.about?.length ?? 0) > 0 ||
    detailProblem(kind.type, value) !== undefined
  ) {
    return undefined;
  }
  if (![fact.text, fact.quote].every((said) => said === undefined || statesOwn(kind.type, value, said, others))) {
    return undefined;
  }
  return { type: kind.type, value, ...(kind.label === undefined ? {} : { label: kind.label }) };
}

/**
 * Whether a fact about the person themselves (no subject) states the birthday Personal Info holds for them already: a note of it would be a second copy on their page. The
 * typed route (`ownDetail`) catches a fact that is typed so; this is for one that is not, whatever words it is in, because the date it states is the one held. A name has no
 * such reading: a note that holds the person's full name may say anything else of them.
 */
export function restatesHeld(
  fact: { readonly about?: readonly unknown[]; readonly text: string; readonly quote?: string },
  held: readonly Detail[],
  others: readonly string[],
): boolean {
  if ((fact.about?.length ?? 0) > 0) {
    return false;
  }
  return held.some(
    (detail) =>
      detail.type === "birthday" &&
      detail.for === undefined &&
      [fact.text, fact.quote].every((said) => said === undefined || statesOwn("birthday", detail.value, said, others)),
  );
}

/** The names of the people and pets the notes are about: the ones a fact about the person must not name. */
export function othersIn(notes: Iterable<{ readonly about?: readonly { readonly kind: string; readonly name: string }[] }>): string[] {
  const names = new Set<string>();
  for (const note of notes) {
    for (const subject of note.about ?? []) {
      if (subject.kind === "person" || subject.kind === "pet") {
        names.add(subject.name);
      }
    }
  }
  return [...names];
}
