/**
 * What the main chat's header says, for the headers that show your Sylo away from Chat: every tab's top on a phone (nav/TabHeader.tsx) is Chat's
 * header, bust and name pill, and its pill says the words Chat's says in the same moment. The main chat works them out (its turn, its tasks:
 * app/(app)/chat/index.tsx) and tells them here; a side chat says nothing here. Until Chat has drawn once, the pill is the name alone, at rest.
 *
 *   tellMainHeader({ status, taskOf, working });            // the main chat, as its own header's words change
 *   const { status, taskOf, working } = useMainHeaderLine(); // a tab's header
 */
import { create } from "zustand";

export type MainHeaderLine = {
  /** The status line's words ("" at rest: the name alone, ./name-pill.ts). */
  readonly status: string;
  /** Which task a line names, for the tap that opens it (./use-doing.ts). */
  readonly taskOf: ReadonlyMap<string, string>;
  /** A turn is at work: the pill's words shimmer (Chat's ledger, which takes the shimmer on Chat, is never on a tab). */
  readonly working: boolean;
};

const NO_TASKS: ReadonlyMap<string, string> = new Map();

export const useMainHeaderLine = create<MainHeaderLine>(() => ({ status: "", taskOf: NO_TASKS, working: false }));

/** The main chat's header has new words: every tab's header takes them (nothing is told again when nothing changed). */
export function tellMainHeader(next: MainHeaderLine): void {
  const was = useMainHeaderLine.getState();
  if (was.status === next.status && was.taskOf === next.taskOf && was.working === next.working) return;
  useMainHeaderLine.setState(next);
}
