/**
 * What the Importing view says when it has no import to draw: nothing going, one still being read, one that could not be read just now, or one that is gone.
 * "Isn't here anymore" is for an import that is (your Sylo said it is gone, or never had it); one that was only busy or locked is not gone and is asked once more.
 */
import { t } from "@lingui/core/macro";

import type { SourceStanding } from "../sources/source";
import { actWhy } from "../sources/view";

export type NothingInput = {
  /** The import asked for by name; none for "the one going now". */
  readonly source: string | undefined;
  /** Its reading is on its way (the list holds it, it is being read whole, or the list is not in yet). */
  readonly waiting: boolean;
  readonly standing: SourceStanding | undefined;
  /** What your Sylo is called (the words name it). */
  readonly name: string;
};

export function nothingWords({ source, waiting, standing, name }: NothingInput): string {
  if (waiting) return t`Reading…`;
  if (source === undefined) return t`Nothing is being imported.`;
  if (standing?.kind === "unread") {
    if (standing.why === "offline") return t`Not connected, so this import can’t be read right now.`;
    return actWhy(standing.why === "unavailable" ? "busy" : standing.why, name);
  }
  return t`This import isn’t here anymore.`;
}

/** Whether a read that came back is worth asking for once more when the person is back: busy or locked, which a moment or an unlock mends. */
export function worthAsking(standing: SourceStanding | undefined): boolean {
  return standing?.kind === "unread" && (standing.why === "busy" || standing.why === "locked");
}
