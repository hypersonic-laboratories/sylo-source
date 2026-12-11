/**
 * Mepedia's header actions, the same on every segment and on iOS, Android and web (nav/TabTitle): a + beside the face, and the
 * tab's settings button between them, in the place Tasks' + has.
 *
 *   Mepedia                                   ＋  ⚙  (face)
 *
 * - The + opens a small menu: "Add a fact" puts the start of a sentence in Chat's message box and sends nothing (as Tasks' + does), and
 *   "Import memories" opens the import screen, where this build can import. With nothing to import it is Tasks' + alone.
 * - The settings button opens Memory (what Sylo keeps, the facts' export, Forget everything: ./MemoryScreen), where the source has any of it.
 */
import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";

import { openInChat } from "@/features/things/handoff";
import type { TabAction, TabMenu, TabSettings } from "@/nav/TabAction";

import { RELEASE } from "@/release";

import { hasMemory, MEMORY_HREF } from "./memory-view";
import { ADD_MEMORY } from "./noted/add-memory";
import type { MepediaSource } from "./noted/source";
import { useMepediaSource } from "./noted/use-noted";

/** Read when the header is built (words are in the language of the moment, never of the import). */
export const addFact = (): TabAction => ({
  label: ADD_MEMORY.label,
  hint: t`Opens Chat with the start of a message. Nothing is sent.`,
  onPress: () => openInChat(ADD_MEMORY.draft),
});

export type MepediaHeader = { action?: TabAction; menu?: TabMenu; settings?: TabSettings };

export function headerOf(source: Pick<MepediaSource, "brings" | "keeping" | "noted" | "pages">, keeps: boolean = RELEASE.mepedia.keeping): MepediaHeader {
  const settings: TabSettings | undefined = hasMemory(source, keeps)
    ? {
        label: t`Memory settings`,
        hint: t`What is kept, exporting your facts, and forgetting them`,
        icon: { ios: "slider.horizontal.3", material: "tune" },
        onPress: () => router.push(MEMORY_HREF as Href),
      }
    : undefined;
  if (source.brings === undefined) return { action: addFact(), ...(settings ? { settings } : {}) };
  const menu: TabMenu = {
    label: t`Add`,
    hint: t`Add a fact, or import memories`,
    items: [
      { key: "fact", label: ADD_MEMORY.label, icon: { ios: "square.and.pencil", material: "edit_note" }, onPress: () => openInChat(ADD_MEMORY.draft) },
      {
        key: "import",
        label: t`Import memories`,
        icon: { ios: "square.and.arrow.down", material: "download" },
        onPress: () => router.push("/mepedia/import" as Href),
      },
    ],
  };
  return { menu, ...(settings ? { settings } : {}) };
}

/** The header for the source this build's Mepedia runs on. */
export function useMepediaHeader(): MepediaHeader {
  return headerOf(useMepediaSource());
}
