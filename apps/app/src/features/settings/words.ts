/**
 * Settings' shared words: the same thing called the same thing on every page and in both layouts.
 *
 * Every line is a function, not a constant: it reads the language when a screen draws it, so a change of language in Settings shows at once.
 */
import { plural, t } from "@lingui/core/macro";
import Constants from "expo-constants";
import { Platform } from "react-native";

import type { Background, ChatThemeId, MotionChoice, ThemePreference } from "@/design";
import type { SkyPeriod } from "@/design/sky";
import type { AvatarSize } from "@/features/chat/avatar-size";
import { LANGUAGE_NAMES, type LanguageChoice, type Locale } from "@/i18n/locales";
import type { Autonomy } from "@/state/onboarding";

export const VERSION = Constants.expoConfig?.version ?? "1.0.0";

/** The mode chosen, in words ("Match the phone"; a computer is a "device"). "sylo" is the old single choice's word for the sky. */
export function themeWord(preference: ThemePreference): string {
  if (preference === "light") return t`Light`;
  if (preference === "dark") return t`Dark`;
  if (preference === "sylo") return t`Sylo sky`;
  return Platform.OS === "web" ? t`Match your device` : t`Match the phone`;
}

/** The background chosen, in words. */
export function backgroundWord(background: Background): string {
  if (background === "photo") return t`Picture`;
  return background === "sky" ? t`Sylo sky` : t`None`;
}

/** Why a picture chosen as the background was not used. */
export function backgroundProblem(why: "unreadable" | "too-large" | "heic"): string {
  if (why === "heic") return t`This browser can't open HEIC pictures. Save it as a JPEG and try again.`;
  return why === "too-large" ? t`That picture is too large. Choose a smaller one.` : t`That picture couldn't be opened.`;
}

/** The motion chosen, in words: the device's own setting, or the person's. */
export function motionWord(choice: MotionChoice): string {
  if (choice === "reduce") return t`Reduced`;
  if (choice === "full") return t`Full`;
  return themeWord("system");
}

/** An avatar size's name (`AVATAR_SIZES` holds the English one the chat's own words compare against). */
export function avatarSizeWord(size: AvatarSize): string {
  switch (size) {
    case "small":
      return t`Small`;
    case "medium":
      return t`Medium`;
    case "large":
      return t`Large`;
    case "xlarge":
      return t`Extra large`;
    case "hidden":
      return t`Hidden`;
  }
}

/** A language choice: each language in its own name, so a person who cannot read the current one still finds theirs; only "system" is said in the current. */
export function languageWord(choice: LanguageChoice): string {
  return choice === "system" ? t`Match your device` : LANGUAGE_NAMES[choice];
}

/** A part of the day, as the Sylo sky reads it (design/sky.ts `periodAt`): the time-of-day slider says which one the sky shows. */
export function skyPeriodWord(period: SkyPeriod): string {
  switch (period) {
    case "earlyMorning":
      return t`Early morning`;
    case "morning":
      return t`Morning`;
    case "afternoon":
      return t`Afternoon`;
    case "evening":
      return t`Evening`;
    case "night":
      return t`Night`;
    case "lateNight":
      return t`Late night`;
  }
}

/** The highlight taken from the background picture, with the colour it gives now (`colour`: that colour's own word). */
export function pictureHighlightWord(colour: string): string {
  return t`From your picture: ${colour}`;
}

/** A highlight colour's name, in the current language (`CHAT_THEMES` holds the English one the code compares against). */
export function highlightWord(id: ChatThemeId): string {
  switch (id) {
    case "blue":
      return t`Blue`;
    case "graphite":
      return t`Graphite`;
    case "cocoa":
      return t`Cocoa`;
    case "purple":
      return t`Purple`;
    case "pink":
      return t`Pink`;
    case "coral":
      return t`Coral`;
    case "green":
      return t`Green`;
  }
}

/** The colour row's group label, for assistive tech. */
export function highlightLabel(): string {
  return t`Highlight colour`;
}

/** A language's name as a value in a row, said in the current language ("English", "한국어" on Korean screens). */
export function languageValueWord(locale: Locale): string {
  if (locale === "ko") return t`Korean`;
  if (locale === "es") return t`Spanish`;
  return t`English`;
}

/** An autonomy level's name (onboarding/autonomy/copy.ts holds the English one and its meaning). */
export function levelWord(level: Autonomy): string {
  switch (level) {
    case "conservative":
      return t`Conservative`;
    case "proactive":
      return t`Proactive`;
    case "transcendence":
      return t`Transcendence`;
  }
}

/** ⌘ on a Mac, Ctrl elsewhere (the web's shortcuts are ⌘/Ctrl + a digit, in bar order). */
const MOD = Platform.OS === "web" && typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

/** What each Look setting does, said the same on the Look page and in the web's General tab. */
export const LOOK_LINES = {
  /** `name`: what the person calls their Sylo (the agent is spoken of by its name; "Sylo" is the product). */
  avatar: (name: string) => t`How ${name} looks. Its name, memory and errands stay the same.`,
  /** Under the Avatar row: the picker is in Customize. */
  avatarRow: (name: string) => t`Pick how ${name} looks in Customize.`,
  /** Under the colour row, here and in Customize: what it colours. */
  highlight: () => t`Your messages, the send arrow and the small touches of colour.`,
  reduceTransparency: () => t`Makes the bar, the accessory and every glass surface solid.`,
  /** Under the Motion choice: what each does. The device's Reduce Motion calms the scenery only (design/motion-choice.ts); Sylo itself stops only on Reduced. */
  motion: (name: string) =>
    t`Your device's Reduce Motion softens the scenery, not ${name} or the signs that something is working. Reduced calms those too. Full keeps the scenery moving as well.`,
  /** `tabs`: how many tabs this build's bar has (nav/tabs.ts `TABS`): "⌘1 and ⌘2" for two, "⌘1 to ⌘5" for five. */
  keyboardShortcuts: (tabs: number) => {
    const keys = tabs === 2 ? t`${MOD}1 and ${MOD}2` : t`${MOD}1 to ${MOD}${tabs}`;
    return t`${keys} open the tabs.`;
  },
  language: () => t`The language Sylo's screens are written in. It applies at once, and only on this device.`,
};

/** "3 cards", "1 card", "None". */
export function cardCount(n: number): string {
  return n ? plural(n, { one: "# card", other: "# cards" }) : t`None`;
}

/** "3 logins", "1 login", "None". */
export function loginCount(n: number): string {
  return n ? plural(n, { one: "# login", other: "# logins" }) : t`None`;
}

/** "3 codes", "1 code", "None". */
export function codeCount(n: number): string {
  return n ? plural(n, { one: "# code", other: "# codes" }) : t`None`;
}
