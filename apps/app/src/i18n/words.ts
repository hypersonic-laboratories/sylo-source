/** Words every translated screen shares. */
import { t } from "@lingui/core/macro";

/** What the being is called mid-sentence before the person has named it ("Asking your Sylo for your plan…"). */
export function unnamedSylo(): string {
  return t`your Sylo`;
}

/**
 * The name to show for a name the person has (or has not) given: the stored default "Sylo" is the product's name, and Korean writes that 사일로. A name the person
 * typed is shown exactly as given.
 */
export function shownName(name: string): string {
  return name === "Sylo" ? t`Sylo` : name;
}

/** The stored name before the person has given one: an identity value, never shown as is (`spokenName` is what a screen draws). */
export const UNNAMED = "your Sylo";

/** A stored name (the stored default, the product's "Sylo" or one the person typed) as a screen says it in the person's language. */
export function spokenName(name: string): string {
  return name === UNNAMED ? unnamedSylo() : shownName(name);
}
