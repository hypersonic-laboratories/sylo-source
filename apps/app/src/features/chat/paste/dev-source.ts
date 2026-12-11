/**
 * Dev states for a paste that goes to your Sylo as a source (the sample-data build only): a pretend server that answers the parts and tells the
 * reading as your Sylo does, so the bubble and the Import screen run the code a signed-in person's do. Each state stops where it names.
 *
 *   pasting      three parts, two held, then nothing more       reading      the source is made; two of four chunks read
 *   found        the reading done with 14 facts                  nothing      done, and nothing in it was about you
 *   cut          5 facts, then it ran out of room                failed       the reading failed before it read a chunk
 *   busy         turned away: another is being read              off          turned away: Remember is off
 *   large        more than 1 MB: turned away here
 *
 * Chat: `/chat?paste=source-<name>`; the Import screen: `/mepedia/import?sample=1&source=<name>`. A real chat always wins: with one, nothing here runs.
 */
import type { ListedSource } from "@sylo/protocol/client/frames";

import { MOCK } from "@/api";

import { importDesk, importReadings, pasteDev } from "./paste-link";

export const SOURCE_DEV_STATES = ["pasting", "reading", "found", "nothing", "cut", "failed", "busy", "off", "large"] as const;
export type SourceDevState = (typeof SOURCE_DEV_STATES)[number];

const SOURCE = "dev-import-source-0001";
const SKIPPED = { not_about_you: 0, instruction: 0, question: 0, chatter: 0 };

const frame = (
  extraction: Partial<NonNullable<ListedSource["extraction"]>> & Pick<NonNullable<ListedSource["extraction"]>, "state" | "done">,
  status?: ListedSource["status"],
): ListedSource =>
  ({
    source: SOURCE,
    kind: "import",
    at: Date.now(),
    version: 1,
    state: "kept",
    facts: extraction.facts ?? 0,
    hasBody: true,
    extraction: { chunks: 4, facts: 0, same: 0, leftOut: 0, dropped: 0, skipped: SKIPPED, ...extraction },
    ...(status === undefined ? {} : { status }),
  }) as ListedSource;

/** What the pretend server says of how each made-up import stands (the status the edge would write): a stand-in for the server's words, sample-data build only. */
const READING = { phase: "reading", title: "Importing from ChatGPT", line: "Reading…" } as const;
const ENDED = {
  found: { phase: "brought", title: "Imported from ChatGPT", line: "14 new facts", counts: { facts: 14, again: 0 } },
  nothing: {
    phase: "not_about_you",
    title: "Imported from ChatGPT",
    line: "Nothing here was about you",
    counts: { facts: 0, again: 0 },
  },
  cut: { phase: "stopped", title: "Imported part of it", line: "Read part of it: this import used up its allowance" },
  failed: { phase: "failed", title: "Import didn’t finish", line: "Couldn’t read it" },
} as const;

/** Whether `name` is one of the states. */
export const isSourceState = (name: string | undefined): name is SourceDevState => SOURCE_DEV_STATES.some((each) => each === name);

/** Makes the desk take pastes as sources, answered by the pretend server for `state`. Once per page; never with a real chat. */
export function standInSource(state: string | undefined): void {
  if (!__DEV__ || !MOCK || pasteDev.imports !== undefined || !isSourceState(state)) return;
  const later = (ms: number, run: () => void) => void setTimeout(run, ms);
  pasteDev.imports = (importId) => {
    const part = (received: number, source?: string) =>
      importDesk.hear({ outcome: "done", import: importId, part: received, received, ...(source === undefined ? {} : { source }) });
    switch (state) {
      case "pasting":
        later(300, () => part(1));
        later(900, () => part(2));
        return true;
      case "busy":
      case "off":
        later(400, () => importDesk.hear({ outcome: "refused", code: state === "busy" ? "busy" : "unavailable", import: importId, part: 1 }));
        return true;
      case "large":
        return true;
      default:
        later(300, () => part(1, SOURCE));
        later(450, () => importReadings.hear({ kind: "source", source: frame({ state: "reading", done: 0 }, READING) }));
        if (state === "reading") later(1200, () => importReadings.hear({ kind: "source", source: frame({ state: "reading", done: 2 }, READING) }));
        if (state === "found") later(1200, () => importReadings.hear({ kind: "source", source: frame({ state: "done", done: 4, facts: 14 }, ENDED.found) }));
        if (state === "nothing") later(1200, () => importReadings.hear({ kind: "source", source: frame({ state: "done", done: 4 }, ENDED.nothing) }));
        if (state === "cut")
          later(1200, () => importReadings.hear({ kind: "source", source: frame({ state: "stopped", done: 2, facts: 5, cut: "spend" }, ENDED.cut) }));
        if (state === "failed")
          later(1200, () => importReadings.hear({ kind: "source", source: frame({ state: "stopped", done: 0, cut: "failed" }, ENDED.failed) }));
        return true;
    }
  };
}

/** A reply written as a paragraph, as another AI app answers the export prompt: nothing in it is list-shaped. */
export const SOURCE_DEV_PROSE = [
  "Here is what I know about you from our conversations.",
  "You live in Lisbon, in the Alfama neighbourhood, and you work as a product designer at a small studio that makes tools for independent bookshops.",
  "You are married to Mira, who is a nurse, and you have a daughter named Maya who is seven and loves drawing.",
  "You prefer concise answers with the recommendation first, and you usually want the reasoning only if you ask for it.",
  "You take your coffee black and your tea with milk, you play the cello on Wednesday evenings, and you are allergic to penicillin.",
  "You usually work from home on Fridays, dislike long phone calls and prefer email.",
  "You are planning a trip to Porto in March and you drive an old green Volvo estate.",
  "You have a dog called Pepper, and you like the aisle seat on long flights.",
].join(" ");

/** What a dev state pastes: a dump of facts (three parts long for `pasting`, over 1 MB for `large`). */
export function sourceDevText(state: SourceDevState, facts: string): string {
  if (state === "pasting") return Array.from({ length: 90 }, () => facts).join("\n");
  if (state === "large") return Array.from({ length: 2_000 }, () => facts).join("\n");
  return facts;
}
