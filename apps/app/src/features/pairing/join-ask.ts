/**
 * The desktop app's sheet for a device asking to join (backend API spec, rules 154 to 156): which ask is up, in memory. The session's watch
 * (core/pairing/join-notice.ts `JoinAskWatch`) puts an ask here when it hears one; the sheet over the conversation (JoinAskSheet.tsx) shows
 * while one is, and takes it away when the person is done with it. A phone has no sheet: its notification's tap opens Add a device.
 */
import { t } from "@lingui/core/macro";
import type { DesktopNotice } from "../../core/desktop/hands-commands";
import { ASKED } from "./pair-words";

export interface JoinAskState {
  /** The ask on show, by its time; none while no sheet is up. */
  readonly at: number | undefined;
}

const listeners = new Set<() => void>();
let state: JoinAskState = { at: undefined };
/** Whether the person has begun with the sheet that is up (typed a code, or moved past typing): a sheet they are in the middle of is theirs to close. */
let engaged = false;

function set(next: JoinAskState): void {
  state = next;
  for (const listener of listeners) listener();
}

export const joinAsk = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: (): JoinAskState => state,
  /** An ask was heard: its sheet goes up, unless one is up already (a second ask in the same minutes is for the same person at the same screen). */
  heard(at: number): void {
    if (state.at === undefined) set({ at });
  },
  /** The person is done with the sheet: Not mine, Done, or closed. */
  done(): void {
    engaged = false;
    if (state.at !== undefined) set({ at: undefined });
  },
  /** The sheet that is up says whether the person has begun with it. */
  engage(began: boolean): void {
    engaged = began;
  },
  /**
   * The backend no longer holds the ask (the device it was for was approved, here or elsewhere, or the ask aged out): a sheet nobody has begun
   * with goes away on its own, so no one is offered to approve a device that is already in.
   */
  cleared(): void {
    if (state.at !== undefined && !engaged) this.done();
  },
};

export interface HeardDeps {
  /** Where a code would go now (core/pairing/open-approvers.ts): an approving screen already open or busy is the person's, and no sheet opens over it. */
  readonly place: () => "busy" | "none" | "screen";
  /** Whether the person is looking at the window now. */
  readonly looking: () => boolean;
  /** Hands a system notification to the app. */
  readonly show: (notice: DesktopNotice) => void;
  /** The name the person gave their Sylo, which titles the app's notifications. */
  readonly name?: string | undefined;
}

/**
 * An ask the desktop app's watch heard: its sheet goes up over the conversation, and while the person isn't looking at the window the system
 * tells them too. The notification is of kind `card` ("Your Sylo needs you" where previews are off), whose click opens the conversation, where
 * the sheet is up. Nothing opens over an approving screen already open: the person is approving there.
 */
export function heardOnDesktop(at: number, deps: HeardDeps): void {
  if (deps.place() !== "none") return;
  joinAsk.heard(at);
  if (!deps.looking()) deps.show({ kind: "card", title: deps.name ?? t`Your Sylo`, body: ASKED.notice, chat: "main" });
}
