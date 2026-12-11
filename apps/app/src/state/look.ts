/**
 * Look settings (Settings → Appearance): the person's own choices about the
 * interface, persisted (zustand + MMKV, localStorage on web). Read on every platform.
 *
 *   const reduce = useLook((s) => s.reduceTransparency);   // via useReduceTransparency(), not directly
 *   useLook.getState().set({ keyboardShortcuts: false });
 *
 * - `reduceTransparency`: the in-app twin of the system setting. Every SyloNav surface, the composer
 *   and every Glass go TONAL/solid. It exists because the system signal doesn't reach most people:
 *   Safari and Firefox have no prefers-reduced-transparency, and Android has no such setting.
 * - `motion`: the person's word on movement, `system` (follow the device's Reduce Motion), `reduce` or `full`. It wins over the system either way, and
 *   design/useReducedMotion.ts is the only place that reads it together with the system's flag (design/motion-choice.ts holds the rule).
 * - `keyboardShortcuts` (web): ⌘/Ctrl 1–5, the tabs in bar order (WCAG 2.1.4: shortcuts can be turned
 *   off; the single-key `/` for Search left with the Search tab).
 * - `chatTheme`: the colour of your bubbles, the send arrow and the small accents (design/chatTheme.ts); the theme lays it over
 *   the tokens, so read it through useTheme(), not here.
 * - `avatarSize`: how big your Sylo is at the top of Chat, or hidden (features/chat/avatar-size.ts); null until chosen, read it through
 *   avatarSize(). A size stored before null existed can't be told from a choice, so it stays.
 *
 * - `panelTint`, `panelClear` (a computer, over a picture of the person's own): how much of the picture's colour the surfaces take, and how much of
 *   the picture the rail and the sidebar let through, each 0 to 1 (design/backdrop/panels.ts holds the words on them to the page's contrast). Null
 *   until chosen: read them through `panelChoiceOf`, which gives the default.
 *
 * - `language`: `system` (the device's language) or one the app is written in (i18n/locales.ts); the choice wins either way and applies live.
 *
 * - `tabOrder`: the tabs' order from before Manage apps (the sidebar's Tabs list). Read once, to make the person's first record of apps (nav/use-apps.ts),
 *   then cleared; never written now. Where each app lives is the record's (src/apps/record.ts), not here.
 *
 * All of it is this device's own for now: the chat theme and the avatar size don't follow you to your other devices yet.
 *
 * Settings → Appearance (src/features/settings/AppearanceScreen.tsx) writes it; the Dev Lab (`/lab?section=nav`)
 * keeps the same two toggles beside the glass it tunes.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { ChatThemeChoice } from "@/design/chatTheme";
import { type MotionChoice, motionChoiceOf } from "@/design/motion-choice";
import type { AvatarSize } from "@/features/chat/avatar-size";
import { type LanguageChoice, languageChoiceOf } from "@/i18n/locales";
import type { TabId } from "@/nav/tab-table";

import { dropSeasonalOutfits } from "./look-migrate";
import { zustandStorage } from "./storage";

type Look = {
  reduceTransparency: boolean;
  motion: MotionChoice;
  keyboardShortcuts: boolean;
  chatTheme: ChatThemeChoice;
  avatarSize: AvatarSize | null;
  tabOrder: TabId[] | null;
  language: LanguageChoice;
  panelTint: number | null;
  panelClear: number | null;
};

export const useLook = create<Look & { set: (patch: Partial<Look>) => void }>()(
  persist(
    (set) => ({
      reduceTransparency: false,
      motion: "system",
      keyboardShortcuts: true,
      // why no version bump: persist merges what's stored over these, so a store from before them simply gains the defaults
      chatTheme: "blue",
      // null = never chosen: read it through avatarSize(), which gives today's default (so the default can change for those who never chose)
      avatarSize: null,
      tabOrder: null,
      language: "system",
      panelTint: null,
      panelClear: null,
      set: (patch) => set(patch),
    }),
    {
      name: "sylo.look",
      storage: zustandStorage,
      // no version bump for the outfits' going: a store from before it is read as it is (a bundle rolled back to an older one reads the same version, so it
      // never falls back to defaults), and merge leaves the old outfits switch out of the state
      version: 1,
      merge: (persisted, current) => {
        const kept = dropSeasonalOutfits(persisted);
        return { ...current, ...kept, motion: motionChoiceOf(kept.motion), language: languageChoiceOf(kept.language) };
      },
      partialize: ({ set: _set, ...rest }) => rest,
    },
  ),
);
