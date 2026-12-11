import { t } from "@lingui/core/macro";

/**
 * Which section Your Sylo shows: the one asked for when this build has it (release.ts), else the first it has.
 *
 *   const section = sectionShown(useSyloPanel((s) => s.section), SECTIONS.map((s) => s.id));
 *
 * - Why: the web's panel keeps its section between opens and starts on the Journal. A build without the Journal would open on a section
 *   it doesn't have, and show none of the ones it does (with one section there is no row of glyphs to pick another from).
 * - The sections were once six; their old ids still arrive from links, other screens and saved state, and land on the section that took
 *   their place (`sectionAlias`). Routines left Your Sylo for Tasks, so `routines` names none now and lands on the first.
 */
export type SectionId = "journal" | "achievements" | "computer" | "customize";

/** The tabs in the order the pill shows them, with the name each is spoken by (the pill has no words). */
export const TABS: readonly { id: SectionId; label: string }[] = [
  {
    id: "journal",
    get label() {
      return t`Journal`;
    },
  },
  {
    id: "achievements",
    get label() {
      return t`Achievements`;
    },
  },
  {
    id: "computer",
    get label() {
      return t`Computers`;
    },
  },
  {
    id: "customize",
    get label() {
      return t`Customize`;
    },
  },
];

/** The ids the sections had before the five: asked for by name, they land on the section that holds what they were. */
export type LegacySectionId = "stickers" | "browser" | "approvals" | "ways";

const ALIASES: Record<LegacySectionId, SectionId> = { stickers: "achievements", browser: "computer", approvals: "journal", ways: "journal" };

/** A section id as written anywhere (a link, a param, an older caller) to the id this build uses; undefined when it names none. */
export function sectionAlias(id: string | null | undefined): SectionId | undefined {
  if (!id) return undefined;
  if (Object.hasOwn(ALIASES, id)) return ALIASES[id as LegacySectionId];
  return id === "journal" || id === "achievements" || id === "computer" || id === "customize" ? id : undefined;
}

export function sectionShown<Id extends string>(asked: Id, has: readonly Id[]): Id {
  return has.includes(asked) ? asked : (has[0] ?? asked);
}
