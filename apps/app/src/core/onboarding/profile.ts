// Who your Sylo is to the person: the character they picked and the name they gave it, and what they'd like to be called. Your Sylo holds
// them (the client protocol's `profile`, rules 50 to 52 and 234 to 237); this device keeps what it last heard, to show at once on the next
// visit, and a change made here until your Sylo shows it took it.
import { t } from "@lingui/core/macro";
import { HIDDEN } from "@sylo/protocol/client/frames";

import type { DeviceStore } from "../platform/device-store.ts";

export interface Character {
  readonly id: string;
  /** What the picker calls it. */
  readonly label: string;
  /** The name it suggests until the person gives one. */
  readonly suggestedName: string;
}

/** The characters to pick from: the hedgehog has its own clips, and the app draws every one of them as a plush creature (src/presence). */
export const CHARACTERS: readonly Character[] = [
  { id: "hedgehog", label: "Hedgehog", suggestedName: "Sylo" },
  { id: "fox", label: "Fox", suggestedName: "Maple" },
  { id: "bunny", label: "Bunny", suggestedName: "Pip" },
  { id: "bear", label: "Bear", suggestedName: "Otto" },
  { id: "penguin", label: "Penguin", suggestedName: "Kip" },
  { id: "owl", label: "Owl", suggestedName: "Rook" },
];

/** What the picker calls a character, in the language on screen (`label` is the English the character is stored with). */
export function characterLabel(id: string): string {
  switch (id) {
    case "hedgehog":
      return t`Hedgehog`;
    case "fox":
      return t`Fox`;
    case "bunny":
      return t`Bunny`;
    case "bear":
      return t`Bear`;
    case "penguin":
      return t`Penguin`;
    case "owl":
      return t`Owl`;
    default:
      return CHARACTERS.find((character) => character.id === id)?.label ?? id;
  }
}

export interface Profile {
  readonly character: string;
  readonly name: string;
  /**
   * What the person would like to be called. Held by your Sylo: the name, or absent when it holds none. Set here: the name, `null` to take
   * it away, or absent to leave whatever your Sylo holds (a change of its name or look alone, or a device that never heard one).
   */
  readonly personName?: string | null;
}

/** A profile as this device knows it: one your Sylo holds, or one set here that it hasn't shown yet, which goes to it on every connection. */
export interface KnownProfile extends Profile {
  readonly isHeld: boolean;
}

export const MAX_NAME_LENGTH = 24;
/** The most characters in what the person would like to be called (the client protocol, rule 234). */
export const MAX_PERSON_NAME_LENGTH = 40;
const PROFILE_KEY = "sylo.profile";
/** The client protocol's id: what a character is named by. */
const CHARACTER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type NameProblem = "empty" | "too_long" | "malformed";

/** Why a name can't be your Sylo's, if it can't: some letters, at most 24 characters, counted as the person sees them. */
export function nameProblem(text: string): NameProblem | undefined {
  const name = text.trim();
  if (name === "") {
    return "empty";
  }
  if (!name.isWellFormed() || /\p{Cc}/u.test(name)) {
    return "malformed";
  }
  return [...name].length > MAX_NAME_LENGTH ? "too_long" : undefined;
}

/** Why a name can't be what the person would like to be called, if it can't: some letters, at most 40 characters, as the person sees them. */
export function personNameProblem(text: string): NameProblem | undefined {
  // what your Sylo would refuse though it is no control character: a hidden format character or a line separator (rule 234)
  if (HIDDEN.test(text)) {
    return "malformed";
  }
  const problem = nameProblem(text);
  if (problem !== "too_long") {
    return problem;
  }
  return [...text.trim()].length > MAX_PERSON_NAME_LENGTH ? "too_long" : undefined;
}

/**
 * What the device knows once your Sylo says what it holds: that, unless a change made here hasn't reached it yet, which still waits. The same
 * object back when nothing changed, so a caller can tell. A change made here that said nothing of the person's name is taken whatever name
 * your Sylo holds; the profile then holds that.
 */
export function heard(known: KnownProfile | undefined, sylo: Profile): KnownProfile {
  const syloPerson = sylo.personName ?? undefined;
  const isSameLook = known !== undefined && known.name === sylo.name && known.character === sylo.character;
  const isSame = isSameLook && (known.personName ?? undefined) === syloPerson;
  const isTaken = isSameLook && (known.personName === undefined || isSame);
  if (known !== undefined && (known.isHeld ? isSame : !isTaken)) {
    return known;
  }
  return { character: sylo.character, name: sylo.name, ...(syloPerson === undefined ? {} : { personName: syloPerson }), isHeld: true };
}

/**
 * What your Sylo holds when it has no name or look for itself yet and only knows what to call the person (a name said in chat before the walk reached Make it yours): that name,
 * or undefined for any other profile. Such a profile is no profile of the Sylo's, so it never makes the walk's step "done".
 */
export function personOnly(sylo: Profile): string | undefined {
  const person = sylo.personName?.trim() ?? "";
  return sylo.name === "" && sylo.character === "" && person !== "" ? person : undefined;
}

/** A profile set on this device, which waits for your Sylo to show it. */
export function chosen(profile: Profile): KnownProfile {
  const personName = typeof profile.personName === "string" ? profile.personName.trim() : profile.personName;
  return { character: profile.character, name: profile.name.trim(), ...(personName === undefined ? {} : { personName }), isHeld: false };
}

/** The profile this device kept. One kept before your Sylo held profiles, with no `held`, was never sent: it waits, and goes on the next connection. */
export async function loadProfile(store: DeviceStore): Promise<KnownProfile | undefined> {
  const text = await store.get(PROFILE_KEY);
  const value = text === undefined ? undefined : parse(text);
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const character = Reflect.get(value, "character");
  const name = Reflect.get(value, "name");
  const isHeld = Reflect.get(value, "held") === true;
  // Kept before the person's name was: none said, so it leaves whatever your Sylo holds. A name that can't be one is dropped the same way.
  const kept = Reflect.get(value, "personName");
  const personName = kept === null || (typeof kept === "string" && personNameProblem(kept) === undefined) ? kept : undefined;
  // Your Sylo keeps whatever character id it's sent, so one held may be from a newer app; one set here may be any look the app offers
  // (its plush shape bots as well as these six), and dropping it would lose the person's choice before your Sylo has it.
  const isCharacter = typeof character === "string" && CHARACTER_ID.test(character);
  if (!isCharacter || typeof name !== "string" || nameProblem(name) !== undefined) {
    return undefined;
  }
  // A held profile holds a name or none; `null` is only ever a change made here.
  const person = isHeld && personName === null ? undefined : personName;
  return { character, name: name.trim(), ...(person === undefined ? {} : { personName: typeof person === "string" ? person.trim() : person }), isHeld };
}

export async function saveProfile(store: DeviceStore, profile: KnownProfile): Promise<void> {
  const { personName } = profile;
  const person = personName === undefined ? {} : { personName: typeof personName === "string" ? personName.trim() : personName };
  await store.set(PROFILE_KEY, JSON.stringify({ character: profile.character, name: profile.name.trim(), ...person, held: profile.isHeld }));
}

export async function forgetProfile(store: DeviceStore): Promise<void> {
  await store.delete(PROFILE_KEY);
}

// What a store held may be anything; a value that isn't JSON is no profile.
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
