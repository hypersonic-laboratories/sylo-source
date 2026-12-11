/**
 * What a task's preview is called to a screen reader, and where it says it runs: the person's own Chrome by its computer ("Chrome on Mac", "your Chrome" while the
 * computer is not named) for a task that runs there, and Sylo's own browser ("Dex’s Browser") only for one that runs in the cloud's. Pure, so one test reads them.
 */
// relative: the app's tests run this without the bundler's `@/` paths
import { t } from "@lingui/core/macro";
import type { RunPlace } from "@sylo/protocol/client/frames";
import { placeNamed, placeOfTask } from "../../core/browser/names";

/**
 * The place the task runs in: its own Chrome when its run says so (`place`, or a host, `hostId`, from a server that names only that), Sylo's own browser only when
 * its run says it is there, and "the browser" while it has not said. `label` is the computer's name this device holds for that host.
 */
export function previewPlace(name: string, hostId: string | undefined, label: string | undefined, place?: RunPlace): string {
  return placeNamed(placeOfTask({ place, hostId }), name, label);
}

/** "Chrome on Mac on the-internet.herokuapp.com": the place and, when known, the site. */
export function previewLabel(place: string, domain: string): string {
  return `${place}${domain ? ` on ${domain}` : ""}`;
}

/** What the last page's button says when it opens the last page full screen. */
export function openLastLabel(place: string, domain: string): string {
  const page = previewLabel(place, domain);
  return t`Open the last page of ${page}`;
}

/** What the Watch button says it does. */
export function watchHint(place: string): string {
  return t`Opens ${place} full screen`;
}
