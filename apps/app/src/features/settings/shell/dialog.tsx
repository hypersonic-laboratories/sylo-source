/**
 * A short interruption inside Settings (Log out, Soul, Report an issue): the app's one detail panel (@/ui/DetailSheet) on every platform, a
 * bottom sheet on a phone-width window and a card on a wide one, the page blurred and dimmed under it. The route is a transparent modal
 * (`dialogOptions`).
 *
 *   <Stack.Screen name="logout" options={dialogOptions(colors.bg.canvas)} />
 *   <SettingsDialog label="Log out?" leaving={leaving} onDismiss={keep}>…</SettingsDialog>
 *
 * In, the backdrop fades and the sheet rises (the card rises 8 pt from .96, a fade only under Reduce Motion); out, one fade (150 ms,
 * `leaving`), then the caller closes its route. Escape and a click on the backdrop dismiss it (the safe answer, never the only way: the sheet
 * has its own).
 */
import { createContext, type ReactNode, use } from "react";

import { useTheme } from "@/design";
import { DetailSheet, detailOptions } from "@/ui";

/** A stack's options for a dialog route: a transparent modal, so the page stays in view under the sheet it draws (the canvas is no longer used). */
export function dialogOptions(_canvas: string) {
  return detailOptions;
}

/**
 * Inside a raised card (the web's dialog): a "sunken" fill would match the card in dark (both
 * #1C1C20), so wells and chips there take the next step up. `useWellFill()` answers for a component.
 */
const RaisedContext = createContext(false);
export function useWellFill(): string {
  const raised = use(RaisedContext);
  const { colors, isDark } = useTheme();
  return raised && isDark ? colors.bg.muted : colors.bg.sunken;
}

export function SettingsDialog({
  label,
  leaving,
  onDismiss,
  maxWidth = 480,
  scroll = true,
  glide,
  header,
  headerInBar,
  aside,
  docks = false,
  children,
}: {
  label: string;
  leaving: boolean;
  onDismiss: () => void;
  maxWidth?: number;
  /** False when the content brings its own scroll and a fixed foot (the report: Submit stays in view). */
  scroll?: boolean;
  /** The card follows its content's height smoothly when it changes. */
  glide?: boolean;
  /** Pinned above the scrolling body, so a field's keyboard never takes it off the sheet (Soul's Cancel, title and Save; Feed instructions' title). */
  header?: ReactNode;
  /** The wide card puts the header on the close's own row, level with it, instead of a row of its own under an empty bar (a dialog of pages: its progress line or title). */
  headerInBar?: boolean;
  /** The wide card's own act beside its close (a task's "..."). */
  aside?: ReactNode;
  /** A detail beside the page, not a question: the right side panel on a wide web window (@/ui/side-panel). */
  docks?: boolean;
  children: ReactNode;
}) {
  return (
    <DetailSheet
      label={label}
      leaving={leaving}
      onDismiss={onDismiss}
      header={header}
      headerInBar={headerInBar}
      aside={aside}
      scroll={scroll}
      maxWidth={maxWidth}
      glide={glide}
      docks={docks}
    >
      <RaisedContext value>{children}</RaisedContext>
    </DetailSheet>
  );
}

/** The sheet's and the card's inner padding: the dialog's words sit 28 in. */
export const DIALOG_PAD = 28;
