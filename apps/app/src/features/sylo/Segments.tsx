/**
 * Segments: Your Sylo's sections as one row of glyphs in a pill, drawn by ui/IconSegments.
 *
 *   ( ▤ ) ( 🏆 ) ( ▭ ) ( 🧬 )     Journal · Achievements · Computer · Customize
 */
import { useLingui } from "@lingui/react";
import type { SymbolViewProps } from "expo-symbols";
import { useMemo } from "react";
import { Platform } from "react-native";

import { useStickers } from "@/features/stickers/source";
import { RELEASE } from "@/release";
import { type IconSegment, IconSegments } from "@/ui/IconSegments";

import { DnaGlyph } from "./DnaGlyph";
import { type SectionId, TABS } from "./section";

export type { SectionId } from "./section";

const ICONS: Record<SectionId, { icon: SymbolViewProps["name"]; helix?: true }> = {
  journal: { icon: { ios: "book.closed", android: "menu_book", web: "menu_book" } },
  achievements: { icon: { ios: "trophy", android: "trophy", web: "trophy" } },
  computer: { icon: { ios: "desktopcomputer", android: "desktop_windows", web: "desktop_windows" } },
  // SF Symbols has no helix and SymbolView loads only system symbols, so iOS draws it (DnaGlyph, `helix`); Android and the web use Material's `genetics`
  customize: { icon: { ios: "wand.and.sparkles", android: "genetics", web: "genetics" }, helix: true },
};

// the label stays a getter: it is read when a screen draws, in the language then chosen
const ALL_SECTIONS = TABS.map((tab) => ({
  id: tab.id,
  get label() {
    return tab.label;
  },
  ...ICONS[tab.id],
}));

/** Whether this build has a section, Journal aside, which every build has (release.ts); Achievements is the `stickers` flag, which the stickers screens read by that name. */
const FLAGS: Record<Exclude<SectionId, "journal">, boolean> = {
  achievements: RELEASE.yourSylo.stickers,
  computer: RELEASE.yourSylo.computer,
  customize: RELEASE.yourSylo.customize,
};

/** The sections this build has (release.ts), Journal first. */
export const SECTIONS = ALL_SECTIONS.filter((s) => s.id === "journal" || FLAGS[s.id]);
const WITHOUT_ACHIEVEMENTS = SECTIONS.filter((s) => s.id !== "achievements");

/**
 * The sections shown now: Achievements only once the book has reached this device (features/stickers/source: the first `stickers` frame, from
 * a Sylo that keeps a book), so a book that hasn't arrived never reads as nothing done together.
 */
export function useSections(): typeof SECTIONS {
  return useStickers().ready ? SECTIONS : WITHOUT_ACHIEVEMENTS;
}

export function Segments({
  value,
  onChange,
  walk = false,
}: {
  value: SectionId;
  onChange: (id: SectionId) => void;
  /** Dev: tap each section in turn, through the same press a finger makes (`/sylo?autoplay=sections`). */
  walk?: boolean;
}) {
  const sections = useSections();
  const { locale } = useLingui().i18n;
  const segments = useMemo<IconSegment<SectionId>[]>(
    () =>
      sections.map((s) => ({
        id: s.id,
        label: s.label,
        icon: s.icon,
        ...(Platform.OS === "ios" && s.helix ? { draw: (color: string) => <DnaGlyph size={21} color={color} /> } : null),
      })),
    [sections, locale],
  );
  return <IconSegments segments={segments} value={value} onChange={onChange} walk={walk} />;
}
