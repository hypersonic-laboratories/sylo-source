/**
 * The composer's aim: the background run your next message goes to, in place of starting a new turn (client protocol, rule 30). Set from a
 * thing's page (Things → Reply to it), shown over the composer as "Replying to: <title>" with a way to drop it, and used for one send.
 *
 *   useRunAim((s) => s.aim)        // the composer's marker
 *   aimLive(run)                   // features/chat/live-chat.ts sets it, for a run still going in the chat on screen
 *   takeAim(thread, going)         // the send: the aim, once, if it still holds; it is gone either way
 *
 * It never outlives what it points at:
 * - one send uses it, and it is gone whether or not that send could use it;
 * - when its run ends it is dropped, and `ended` keeps the run's title so the composer can say so, until the next send, a switch of chats
 *   or its own ×;
 * - switching chats drops it (a message written in one chat is never aimed at a run through another), and so does signing out;
 * - typing never touches it: it is no part of the draft.
 */
import { create } from "zustand";

export type RunAim = {
  readonly runId: string;
  readonly title: string;
  /** The chat the run belongs to, where the message is written: a side chat's thread, or null for the main chat. */
  readonly thread: string | null;
};

type AimState = {
  aim: RunAim | null;
  /** The run the composer was aimed at ended before anything was sent: its title, for the word that says so. */
  ended: { readonly title: string } | null;
};

const NONE: AimState = { aim: null, ended: null };

export const useRunAim = create<AimState>()(() => NONE);

/** Aims the next message at `aim`'s run. */
export function setAim(aim: RunAim): void {
  useRunAim.setState({ aim, ended: null });
}

/** Lets the aim go, and the word about one that ended: the person dropped it, the chat on screen changed, or the session ended. */
export function dropAim(): void {
  const { aim, ended } = useRunAim.getState();
  if (aim !== null || ended !== null) useRunAim.setState(NONE);
}

/** The runs still going are `going`: an aim at any other run is dropped, with its title kept to say it ended. */
export function keepAimAmong(going: ReadonlySet<string>): void {
  const { aim } = useRunAim.getState();
  if (aim !== null && !going.has(aim.runId)) useRunAim.setState({ aim: null, ended: { title: aim.title } });
}

/**
 * The aim for the message being sent from `thread`, and no longer: it is cleared whatever is returned. Null when there is none, when it
 * was set in another chat, or when its run is not among `going` any more: that message goes as a plain one.
 */
export function takeAim(thread: string | null, going: ReadonlySet<string>): RunAim | null {
  const { aim } = useRunAim.getState();
  dropAim();
  if (aim === null || aim.thread !== thread || !going.has(aim.runId)) return null;
  return aim;
}
