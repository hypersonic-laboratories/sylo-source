/** Back, Forward and the sidebar's button in a page's header (./page-steps.ts): a wide window's only, so a phone has none and keeps ≡. */
export function usePageSteps(): boolean {
  return false;
}

export function PageSteps(_props: { dot: boolean }) {
  return null;
}

/** The toolbar's glyphs, by name (drawn in ./PageSteps.web.tsx). */
export type ToolbarIcon = "tasks" | "files" | "browser" | "terminal" | "changes" | "more" | "background" | "options" | "side";

type Frame = { x: number; y: number; width: number; height: number };

/** The toolbar's title and buttons are a wide window's (./PageSteps.web.tsx): nothing on a phone, which never draws the toolbar. */
export function ToolbarTitle(_props: {
  name: string;
  line?: string;
  hint: string;
  onPress: (frame: Frame) => void;
  onRename?: (typed: string) => void;
  editSignal?: number;
}) {
  return null;
}

export function ToolbarButton(_props: {
  label: string;
  onPress: (frame: Frame) => void;
  expanded?: boolean;
  dot?: boolean;
  menu?: boolean;
  testID?: string;
  icon: ToolbarIcon;
  keys?: string;
}) {
  return null;
}

export interface ToolbarMenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon: ToolbarIcon;
  readonly shortcut?: string;
  readonly onPress: () => void;
}

export function ToolbarMenu(_props: { anchor: Frame; label: string; items: readonly ToolbarMenuItem[]; onClose: () => void }) {
  return null;
}
