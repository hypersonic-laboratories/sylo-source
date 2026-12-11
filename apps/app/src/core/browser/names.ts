/**
 * What your Sylo's browser and computer in the cloud are called, wherever a screen names them: the Computers tab's cards, the chat card, a task's
 * detail and the words a screen reader hears. One place, so "Sylo’s Browser" is never written two ways.
 */

import { t } from "@lingui/core/macro";
import type { RunPlace } from "@sylo/protocol/client/frames";

/** "Dex’s Browser": the name is the agent's, and a place is a proper name, so both words are capitalised. */
export function browserName(name: string): string {
  return t`${name}’s Browser`;
}

/** "Dex’s Computer": your Sylo's computer in the cloud. */
export function computerName(name: string): string {
  return t`${name}’s Computer`;
}

/**
 * A person's own Chrome as a sentence names it: "Chrome on Mac" by the computer's name, or "your Chrome" while that name is not known (an offline
 * host is listed without one). Where it leads a line, a screen capitalises it (core/devices/words.ts `chromeName`).
 */
export function chromeNamed(label: string | undefined): string {
  return label === undefined || label.trim() === "" ? t`your Chrome` : t`Chrome on ${label}`;
}

/**
 * The browser a task is in, as its run said it (`place`, client protocol rule 766) or, from a server that names only the host, as its `hostId` implies:
 * the person's own Chrome for a host, undefined while the run has not said. Never the cloud by the absence of a host.
 */
export function placeOfTask(task: { readonly place?: RunPlace | undefined; readonly hostId?: string | undefined }): RunPlace | undefined {
  return task.place ?? (task.hostId === undefined ? undefined : "chrome");
}

/**
 * The one place a screen words where a browser task runs: the person's own Chrome by its computer ("Chrome on Mac", "your Chrome" while it is not named),
 * Sylo's own browser ("Dex’s Browser") only for a run whose place is `cloud`, and the neutral "the browser" while the place is not known, so a card, a title, a
 * tile or a screen reader never names Sylo's own browser for a run not known to be in it (rule 766). `lead` capitalises it where it leads a line or a title.
 */
export function placeNamed(place: RunPlace | undefined, name: string, label?: string | undefined, lead = false): string {
  let words = t`the browser`;
  if (place === "chrome") {
    words = chromeNamed(label);
  } else if (place === "cloud") {
    words = browserName(name);
  }
  return lead ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : words;
}
