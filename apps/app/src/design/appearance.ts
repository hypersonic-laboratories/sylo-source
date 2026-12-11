/**
 * The appearance a person chose, as two choices: a MODE (Light, Dark, or whatever the device is in) and a BACKGROUND (none, the Sylo sky, or a
 * picture: ./backdrop-store.ts has the picture, ./backdrop the rules it is treated by). They were one list of four ("system" | "light" | "dark" | "sylo"), in which the sky was a mode of its own; a
 * background is a different kind of thing from a mode, and a person's own picture has to work in Light and in Dark alike. Pure: no React, no storage,
 * so the split and the move from the old list are tested as they are (./appearance.test.ts). ./theme.tsx keeps and reads them.
 *
 * Nothing changes for anyone on one of the old four: "sylo" is the device's mode with the sky (the sky always read the device's dark mode for its
 * dimmer set of skies), and the other three are themselves with no background.
 */
import type { Look } from "./backdrop/derive";
import type { SkyTone } from "./sky";
import type { Scheme } from "./tokens";

export type Mode = "system" | "light" | "dark";
export type Background = "none" | "sky" | "photo";
export type Appearance = { mode: Mode; background: Background };

/** The old single choice, still what a few places ask by (`preference === "sylo"`: on the sky; `"system"`: follow the device). */
export type ThemePreference = "system" | "light" | "dark" | "sylo";

export const MODES: readonly Mode[] = ["system", "light", "dark"];
/** The backgrounds Settings offers as rows. A picture is chosen its own way (and, until that is built, only switched on by a developer). */
export const BACKGROUNDS: readonly Background[] = ["none", "sky"];
export const DEFAULT_APPEARANCE: Appearance = { mode: "system", background: "none" };

/**
 * What Settings' Mode control offers: Light, Dark, Auto, and the Sylo sky. The sky is a theme of its own, not a background
 * among the pictures. It brings its own background and its own light and dark by the hour, so while it is on there is no picture and no Light or
 * Dark to choose. Kept as the two choices underneath (the sky is `background: "sky"`), so nothing kept on a device changes shape.
 */
export type ModeChoice = Mode | "sky";
export const MODE_CHOICES: readonly ModeChoice[] = ["light", "dark", "system", "sky"];

/** What a background goes back to when the sky is left: none, or the person's picture. */
export type Underneath = Exclude<Background, "sky">;

/** The Mode control's choice for what is kept. */
export function modeChoiceOf({ mode, background }: Appearance): ModeChoice {
  return background === "sky" ? "sky" : mode;
}

/**
 * Choosing on the Mode control. `under` is what was behind the app before the sky was put on, kept so that leaving the sky brings it back.
 *
 * - Sky: the sky, over the device's own mode (the sky has always taken its dimmer set when the device is dark), and what was behind the app is
 *   remembered. Choosing it again changes nothing.
 * - Light, Dark or Auto: that mode. Off the sky, what was behind the app before it comes back; otherwise the background stays as it is.
 */
export function chooseMode(now: Appearance, under: Underneath, choice: ModeChoice): { appearance: Appearance; under: Underneath } {
  if (choice === "sky") {
    if (now.background === "sky") return { appearance: now, under };
    return { appearance: { mode: "system", background: "sky" }, under: now.background };
  }
  return { appearance: { mode: choice, background: now.background === "sky" ? under : now.background }, under };
}

/** What a background goes back to off the sky, as it was kept: none where nothing (or something else) was. */
export function readUnderneath(kept: unknown): Underneath {
  if (typeof kept !== "object" || kept === null) return "none";
  return Reflect.get(kept, "under") === "photo" ? "photo" : "none";
}

/** The two choices an old single one stands for. */
export function fromPreference(preference: ThemePreference): Appearance {
  return preference === "sylo" ? { mode: "system", background: "sky" } : { mode: preference, background: "none" };
}

/** The old single choice two choices read as: on a background it is "sylo" whatever the mode, since that is what its readers ask. */
export function toPreference({ mode, background }: Appearance): ThemePreference {
  return background === "none" ? mode : "sylo";
}

const isMode = (v: unknown): v is Mode => v === "system" || v === "light" || v === "dark";
const isBackground = (v: unknown): v is Background => v === "none" || v === "sky" || v === "photo";

/**
 * What was kept on the device, read as the two choices: the old shape (`{ preference }`), the new one, or anything else (nothing kept, something
 * damaged), which is the default. Reading what it gives back gives the same again.
 */
export function readAppearance(kept: unknown): Appearance {
  if (typeof kept !== "object" || kept === null) return DEFAULT_APPEARANCE;
  const mode: unknown = Reflect.get(kept, "mode");
  const background: unknown = Reflect.get(kept, "background");
  if (isMode(mode) && isBackground(background)) return { mode, background };
  const preference: unknown = Reflect.get(kept, "preference");
  if (preference === "sylo" || isMode(preference)) return fromPreference(preference);
  return { mode: isMode(mode) ? mode : DEFAULT_APPEARANCE.mode, background: isBackground(background) ? background : DEFAULT_APPEARANCE.background };
}

/**
 * The background that is drawn: the one chosen, but none where a picture was chosen and is not there (never loaded, lost, unreadable). An app with a
 * missing picture has no background; it is never blank.
 */
export function drawnBackground(chosen: Background, hasPhoto: boolean): Background {
  return chosen === "photo" && !hasPhoto ? "none" : chosen;
}

/** Whether the mode asks for dark, given the device's own (`systemDark`): what picks the sky's dimmer set, and the scheme where there is no background. */
export function wantsDark(mode: Mode, systemDark: boolean): boolean {
  return mode === "system" ? systemDark : mode === "dark";
}

/**
 * The look a picture is shown in: its dark one when the mode asks for dark; its light one otherwise, where it has one. A picture too dark to
 * lighten keeps its dark look in both modes (./backdrop/derive.ts `LIGHT_CAP`).
 */
export function lookOf(mode: Mode, systemDark: boolean, hasLight: boolean): Look {
  return wantsDark(mode, systemDark) || !hasLight ? "dark" : "light";
}

/**
 * The scheme everything is drawn in. With no background it is the mode's. On a background it is the one the words over it need, whatever the mode:
 * on the sky its `tone` (dark words on a bright day, white from dusk to dawn; the mode has already chosen which sky, `wantsDark`), on a picture its
 * `look` (`lookOf`).
 */
export function schemeOf({ mode, background }: Appearance, systemLight: boolean, tone: SkyTone | null, look: Look = "dark"): Scheme {
  if (background === "sky") return tone === "ink" ? "light" : "dark";
  if (background === "photo") return look;
  return mode === "system" ? (systemLight ? "light" : "dark") : mode;
}

/**
 * What the native window is told to be: the mode where it is forced and there is no background; on a picture with Light or Dark forced, the picture's
 * `look` (what the app is drawn in there: the keyboard, menus and alerts match it, and the look does not read the device, so nothing reads it back);
 * the device's own otherwise (see ./theme.tsx on why the sky and Auto never force it: what is drawn in the background's scheme takes it itself).
 */
export function nativeScheme({ mode, background }: Appearance, look: Look = "dark"): "light" | "dark" | "unspecified" {
  if (mode === "system" || background === "sky") return "unspecified";
  return background === "photo" ? look : mode;
}
