/**
 * Sessions of the person's own that Remote did not start, and what it says of them over the composer (./CodeComposer.tsx): a live one another program owns and
 * takes words for (a banner that offers to move it here), and an ended one (a note that sending resumes it here). Pure, so the rules are tested without a screen.
 */
import { t } from "@lingui/core/macro";
import type { Session } from "./model";

/** A session the person started themselves, in a program of their own: no run of Sylo's carries it. */
export const isOwn = (session: Pick<Session, "run" | "session">): boolean => session.run === undefined && session.session !== undefined;

/** A connection that can move a session another program of Sylo runs onto this computer. */
export interface Caps {
  readonly moves: boolean;
}

/** The one act offered for a live session of the person's own that another program of Sylo runs and can release: a move, which ends it there and carries on here. */
export function sessionAct(session: Pick<Session, "run" | "session" | "elsewhere" | "release">, caps: Caps): "move" | "none" {
  if (!isOwn(session) || session.elsewhere === undefined) return "none";
  return session.release === true && caps.moves ? "move" : "none";
}

/** A session of the person's own that ended: nothing writes it now, so words to it start it again here, as the same session. */
export function endedNoteShows(session: Pick<Session, "run" | "session" | "elsewhere" | "deliver" | "state">, live: boolean): boolean {
  return !live && isOwn(session) && session.state === "ended" && session.elsewhere === undefined && session.deliver === undefined;
}

export const endedNoteWords = (): string => t`This session has ended. Sending a message resumes it here.`;
