/** The session's side panel is a wide window's (./PanelDock.web.tsx): a phone opens a file or a page as a screen of its own. */
import type { Host, Session } from "./model";
import type { CodeTask } from "./source";

export function PanelDock(_props: { session: Session; tasks: readonly CodeTask[]; host: Host | undefined }) {
  return null;
}

export function useSidePanelOpen(_sessionKey: string): boolean {
  return false;
}

export function toggleSidePanel(_session: Session | undefined): void {}
