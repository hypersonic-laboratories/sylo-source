import type { ReactNode } from "react";

import type { PanelKind } from "./stack";

export type SidePanelProps = {
  /** Its accessible name. */
  label: string;
  kind: PanelKind;
  /** Escape, and a panel another one swapped out, close through this. */
  onDismiss: () => void;
  /**
   * What it does instead of `onDismiss` when Your Sylo's page opens on its edge (closeSidePanels): it only has to leave. The live browser opened from
   * a task's sheet returns to that sheet on close, which would dock and shut Your Sylo again.
   */
  onGiveWay?: () => void;
  /** True while the caller fades it out before it closes. */
  leaving?: boolean;
  /** Fills the page, the chat waiting under it (the reader's Expand). */
  expanded?: boolean;
  /** `sheet`: the panel's own surface; `none`: the content paints it all (the live browser). */
  surface?: "sheet" | "none";
  /** Escape closes it (not the live browser: there Escape belongs to the page the person is driving). */
  closesOnEscape?: boolean;
  /** Moves the keyboard into it as it opens (a detail, a file); the live browser leaves the focus where it was. */
  takeFocus?: boolean;
  /** Takes the front from no panel: it goes in under an open one, and closes when that one does (a closed browser's view). */
  quiet?: boolean;
  /** Reaches the window's top in the Mac window, its head in the title row beside the page's toolbar (a coding session's panel), rather than under the row. */
  reachesTitleRow?: boolean;
  /** The width it opens at while the person has dragged none (a coding session's side panel opens tight); unset: the usual 480. */
  opensAt?: number;
  children: ReactNode;
};

/** The right side panel is the wide web's (./SidePanel.web.tsx): nothing else docks a panel beside a page. */
export function SidePanel(_: SidePanelProps) {
  return null;
}
