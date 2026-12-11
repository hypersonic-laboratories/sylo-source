/**
 * Dev, in the sample-data build only: `/mepedia/sources/S0000000000000000000c1?world=live-saved`, an import of ChatGPT's memory read into fourteen
 * facts (one sensitive), to see "What I saved": the counts by kind and by subject, a tap that narrows the facts, and the hold that forgets the import.
 *
 * Nothing here runs outside the sample-data build, which no shipped app is (api/config.ts).
 */
import type { ListedSource } from "@sylo/protocol/client/frames";

import type { PretendNote } from "./pretend";

const DAY = 24 * 3_600_000;

export const SAVED_SOURCE = "S0000000000000000000c1";
const FROM = { source: SAVED_SOURCE };

/** The fourteen facts one import brought, newest first. */
export function savedNotes(): PretendNote[] {
  const make = (text: string, about?: PretendNote["about"], more: Partial<PretendNote> = {}): PretendNote => ({
    text,
    by: "import",
    from: "chatgpt",
    batch: "dev-saved-batch",
    ago: 2 * DAY,
    importance: 50,
    ...(about === undefined ? {} : { about }),
    sources: [FROM],
    ...more,
  });
  const mara = [{ kind: "person" as const, name: "Mara" }];
  const biscuit = [{ kind: "pet" as const, name: "Biscuit" }];
  const fernhill = [{ kind: "org" as const, name: "Fernhill Studio" }];
  const leeds = [{ kind: "place" as const, name: "Leeds" }];
  return [
    make("Works as a landscape architect at Fernhill Studio", fernhill),
    make("Fernhill Studio is in Leeds", [...fernhill, ...leeds]),
    make("Sister Mara plays the cello", mara),
    make("Mara lives in Denver", mara),
    make("Mara teaches secondary school chemistry", mara),
    make("Has a beagle named Biscuit", biscuit),
    make("Biscuit is afraid of thunder", biscuit),
    make("Runs the Leeds half marathon every autumn", leeds),
    make("Plans a trip to Lisbon in March", [{ kind: "event", name: "Lisbon trip" }]),
    make("Prefers paper books and keeps a shelf of unread ones", [{ kind: "interest", name: "Books" }]),
    make("Switched from coffee to green tea in January 2025"),
    make("Drives a green 2014 hatchback"),
    make("Likes to read before bed"),
    make("Has a penicillin allergy", undefined, { sensitive: true }),
  ];
}

/** The import, as a signed-in list holds it. */
export function savedListed(now: number): ListedSource[] {
  return [
    {
      source: SAVED_SOURCE,
      kind: "import",
      at: now - 2 * DAY,
      version: 1,
      state: "kept",
      facts: 14,
      from: "chatgpt",
      extraction: {
        state: "done",
        chunks: 2,
        done: 2,
        facts: 14,
        same: 0,
        leftOut: 0,
        dropped: 1,
        skipped: { not_about_you: 0, instruction: 1, question: 0, chatter: 2 },
      },
    },
  ] as ListedSource[];
}
