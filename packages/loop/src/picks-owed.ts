// A task that follows a travel skill ends on a list the person can tap (the client protocol, rules 937 and 938): the flights as one `Fares`
// block, the stays as one `Stays` block. A task whose answer asks them to pick, with no such block on screen, leaves them nothing to tap, so
// its end is checked once, by structure and not by words: the block is there, or it is asked for again. Never a word of the person's or of a
// page is read here.
import { findUiBlocks, normalizeUiText, validateUiBlock } from "@sylo/protocol/client/ui";

/** The component of the list a skill ends on, by the skill's id. */
const LISTS: ReadonlyMap<string, "Fares" | "Stays"> = new Map([
  ["book-a-flight", "Fares"],
  ["book-a-hotel", "Stays"],
]);

export type PicksComponent = "Fares" | "Stays";

/** The list the skill `id` ends on, or undefined for a skill that ends on none (and for no skill). */
export function listOwedBy(id: string | undefined): PicksComponent | undefined {
  return id === undefined ? undefined : LISTS.get(id);
}

/** Whether `text`, as it is committed (a block repaired, rule 271), holds a block that a client draws with a `component` in it. */
export function holdsPicks(text: string, component: PicksComponent): boolean {
  return findUiBlocks(normalizeUiText(text)).some((span) => {
    if (span.open) {
      return false;
    }
    const reading = validateUiBlock(span.body);
    return reading.kind === "ui" && reading.root.children.some((child) => child.type === component);
  });
}

/** The note for one more call when a travel task's answer holds no list: write it, or write the answer again without asking them to pick. */
export function listOwedNote(component: PicksComponent): string {
  const [what, one] = component === "Fares" ? ["flights", "fare"] : ["stays", "stay"];
  return `Your answer has no ${component} block in it, so nothing shows for them to tap. If you found ${what} to offer, write them now as one ${component} block under one short line, on one line a ${one}, as the skill says. If you found none, write your answer again without asking them to tap or pick anything.`;
}

/** Whether `text`, as it is committed, holds a `Fares` or a `Stays` block. */
export function holdsAnyPicks(text: string): boolean {
  return holdsPicks(text, "Fares") || holdsPicks(text, "Stays");
}
