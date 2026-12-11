/**
 * Dev, in the sample-data build only: `/mepedia?world=live-facts`, your own page written, to see that a fact shows once: sentences that cite
 * facts (one cites two, so a press on it asks which), a fact no sentence cites and a sensitive one under "Also noted", and the messages the
 * facts came from, one of them deleted. The facts' sheets open from their sentences; From goes to Chat at the message.
 *
 * Nothing here runs outside the sample-data build, which no shipped app is (api/config.ts).
 */
import type { ListedSource } from "@sylo/protocol/client/frames";

import type { PretendNotes, PretendPage } from "../pages/pretend-pages";

import type { PretendNote } from "./pretend";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const SRC = {
  start: "S0000000000000000000b1",
  coffee: "S0000000000000000000b2",
  porto: "S0000000000000000000b3",
  aisle: "S0000000000000000000b4",
} as const;

/** The person's own notes, newest first: four a sentence cites, one it doesn't, a sensitive one, and two likes no sentence says. */
export function factsNotes(): PretendNote[] {
  return [
    { text: "Started their Sylo on Oct 19", ago: 2 * HOUR, importance: 20, sources: [{ source: SRC.start, quote: "I started my Sylo today" }] },
    {
      text: "Takes coffee black",
      by: "you",
      ago: 1 * DAY,
      importance: 85,
      sources: [{ source: SRC.coffee, quote: "I take my coffee black" }],
    },
    { text: "Lives in Porto", ago: 2 * DAY, importance: 50, sources: [{ source: SRC.porto, quote: "I moved to Porto last spring" }] },
    { text: "Prefers the aisle seat on flights", ago: 3 * DAY, importance: 50, sources: [{ source: SRC.aisle, quote: "always book me the aisle" }] },
    { text: "Takes the 7:40 tram to work", ago: 4 * DAY, importance: 20 },
    { text: "Has a penicillin allergy", ago: 5 * DAY, importance: 85, sensitive: true },
    // untyped, as a fact noted in chat is before the next sweep: Preferences reads them by how they open
    { text: "Loves spicy Thai food", ago: 6 * DAY, importance: 50 },
    { text: "Doesn’t like cilantro", ago: 7 * DAY, importance: 50 },
  ];
}

export function factsPages(): PretendPage[] {
  return [
    {
      subject: "you",
      by: "sylo",
      ago: 1 * HOUR,
      article: (notes: PretendNotes) => {
        const c = (i: number) => `[^n${notes.unfiled()[i]}]`;
        return [
          `They started their Sylo on Oct 19.${c(0)} They live in Porto and take their coffee black.${c(2)}${c(1)}`,
          "",
          "## Travel",
          "",
          `They prefer the aisle seat on flights.${c(3)}`,
        ].join("\n");
      },
    },
  ];
}

/** The messages the facts came from: the last of them deleted. */
export function factsListed(now: number): ListedSource[] {
  const at = (ago: number) => now - ago;
  return [
    { source: SRC.start, kind: "message", at: at(2 * HOUR), version: 1, state: "kept", facts: 1, anchor: { seq: 3 } },
    { source: SRC.coffee, kind: "message", at: at(1 * DAY), version: 1, state: "kept", facts: 1, anchor: { seq: 2 } },
    { source: SRC.porto, kind: "message", at: at(2 * DAY), version: 1, state: "kept", facts: 1, anchor: { seq: 1 } },
    { source: SRC.aisle, kind: "message", at: at(3 * DAY), version: 1, state: "deleted", deletedAt: at(1 * HOUR), facts: 1, anchor: { seq: 1 } },
  ] as ListedSource[];
}
