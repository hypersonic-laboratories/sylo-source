// Your Sylo's profile as a device changes it (the client protocol, rules 50 to 52, 234 to 237 and 615 to 617): the name and character the person set,
// its personality, and what they'd like to be called, set, taken away, or left as it was when the device said nothing of it (an older device's profile can't).
// Pure: the Durable Object keeps what this gives, and the prompts of its turns, tasks and routine runs read the person's settings from it.
import { defaultPersonality } from "@sylo/loop/personality";
import type { SyloProfile } from "@sylo/loop/store";
import type { PersonSettings } from "@sylo/loop/turns";
import type { ProfileFrame } from "@sylo/protocol/client/frames";
import type { CustomWord } from "@sylo/protocol/client/voice";

/** A device's profile, as it came, and when: `personName` absent leaves what is held, `null` takes it away. */
export interface ProfileChange {
  readonly name: string;
  readonly character: string;
  readonly personName?: string | null;
  /** The person's custom words, whole: absent leaves what is held, an empty list takes them all away (rule 538). */
  readonly words?: readonly CustomWord[];
  /** Your Sylo's personality: absent leaves what is held, `null` returns it to the default (rule 615). */
  readonly personality?: string | null;
  readonly at: number;
}

/** The change a device's `profile` makes, at `at`. */
export function changeOf(frame: ProfileFrame, at: number): ProfileChange {
  return {
    name: frame.name,
    character: frame.character,
    ...(frame.personName === undefined ? {} : { personName: frame.personName }),
    ...(frame.words === undefined ? {} : { words: frame.words }),
    ...(frame.personality === undefined ? {} : { personality: frame.personality }),
    at,
  };
}

/** The profile after `change`, from the one `held` (none before the first). */
export function profileAfter(held: SyloProfile | undefined, change: ProfileChange): SyloProfile {
  const personName = change.personName === undefined ? held?.personName : (change.personName ?? undefined);
  const words = change.words === undefined ? held?.words : change.words;
  // The default said again is no personality of the person's own: it stays the default, whatever the default later becomes (rule 616).
  const said = change.personality === defaultPersonality() ? null : change.personality;
  const personality = said === undefined ? held?.personality : (said ?? undefined);
  return {
    name: change.name,
    character: change.character,
    ...(personName === undefined ? {} : { personName }),
    ...(words === undefined || words.length === 0 ? {} : { words }),
    ...(personality === undefined ? {} : { personality }),
    // A device's profile never carries the details: they change only by `detail_op` and `sylo details` (rule 830), so a profile keeps them.
    ...(held?.details === undefined ? {} : { details: held.details }),
    ...(held?.people === undefined ? {} : { people: held.people }),
    ...(held?.gone === undefined ? {} : { gone: held.gone }),
    at: change.at,
  };
}

/** What sent a profile: one of the person's own devices, a browser logged in through one, such a browser marked a guest's, their own words in chat, or your Sylo's own work. */
export type ProfileSender = "device" | "browser" | "guest" | "chat" | "sylo";

/** Which parts of the profile a change moved, for the log: never the names themselves. */
export function changedParts(held: SyloProfile | undefined, kept: SyloProfile): { readonly named: boolean; readonly person: boolean; readonly look: boolean } {
  return { named: held?.name !== kept.name, person: held?.personName !== kept.personName, look: held?.character !== kept.character };
}

/** Your Sylo's name as readers take it: absent until it is named, never the empty string a profile made from a name said in chat carries. */
export function syloNameOf(profile: { readonly name: string } | undefined): string | undefined {
  return profile === undefined || profile.name === "" ? undefined : profile.name;
}

/** The creatures a person can choose for their Sylo (the app's picker), as the prompt says them. */
const LOOKS: Readonly<Record<string, string>> = Object.freeze({
  hedgehog: "a hedgehog",
  fox: "a fox",
  bunny: "a bunny",
  bear: "a bear",
  penguin: "a penguin",
  owl: "an owl",
});

/** The creature the person chose, in words ("a fox"): none for a bot, a look a newer app drew, or a profile without one. */
export function syloLookOf(profile: { readonly character?: string } | undefined): string | undefined {
  const id = profile?.character;
  return id === undefined || !Object.hasOwn(LOOKS, id) ? undefined : LOOKS[id];
}

/**
 * What the prompt carries of the person: what they'd like to be called, once they said, and the time zone a device reported (held in memory, or
 * read back from the sealed sticker book), which `sylo schedule` and `sylo time` are told to use so a reminder never waits on a question.
 * `near` is where they are, given only in the lab loop mode, so "near me" is never asked.
 */
export function personSettings(
  profile: SyloProfile | undefined,
  zone?: string,
  near?: PersonSettings["near"],
  language?: PersonSettings["language"],
): PersonSettings | undefined {
  const name = profile?.personName;
  if (name === undefined && zone === undefined && near === undefined && language === undefined) {
    return undefined;
  }
  return {
    ...(name === undefined ? {} : { name }),
    ...(zone === undefined ? {} : { timeZone: zone }),
    ...(near === undefined ? {} : { near }),
    ...(language === undefined ? {} : { language }),
  };
}

/** The language the person set their app to, as the prompt is told it: in the lab loop mode only (`keepsWork`); any other mode gives none and never reads it. */
export function languageForPrompt(keepsWork: boolean, read: () => string | undefined): PersonSettings["language"] {
  return keepsWork ? read() : undefined;
}

/**
 * Where the person is, as a turn's and a task's prompt is told: the place their Sylo holds, in the lab loop mode only. Any other mode gives none, and
 * never reads the place (`read` runs only in lab), so its prompt and what it touches are as they were. The place is a city or the person's own words
 * (never an address) and is only ever a line in the prompt.
 */
export function nearForPrompt(keepsWork: boolean, read: () => { readonly text: string; readonly by: "network" | "you" } | undefined): PersonSettings["near"] {
  const place = keepsWork ? read() : undefined;
  return place === undefined ? undefined : { text: place.text, by: place.by };
}
