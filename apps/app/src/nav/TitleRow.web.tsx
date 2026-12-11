/**
 * The desktop window's title row on a Mac (./title-row.ts). The window is one chrome surface (the row and the rail, the same colour, no line between them) around a body
 * with a rounded corner that holds the sidebar and the page:
 *
 *   ( ● ● ● )  ‹  ›  ▯        Fix the sync bug ⌄ …                         ⋯    the row: the lights, Back, Forward and the sidebar's button for every app,
 *   ┌────┐╭────────────────────────────────────────────────────────────┐        and the page's own toolbar where it has one (Code, `InTitleRow`)
 *   │rail││ sidebar │ page                                             │
 *   └────┘╰────────────────────────────────────────────────────────────┘
 *
 * The row's empty parts drag the window. The rail, the sidebar, the page and the side panels read the row's height from the document (`--title-row`), and the
 * window's chrome is told by `data-title-row` on it, so their CSS lays out with the row from its first frame.
 */
import { type CSSProperties, type ReactNode, useLayoutEffect } from "react";
import { useTheme } from "@/design";
import { frameFilter } from "@/design/backdrop/panels";
import { useSideChatsUnread } from "@/features/sidechats/store";
import { PageSteps } from "./PageSteps";
import { STEP } from "./page-steps";
import { desk } from "./sylonav/desk";
import { TITLE_ROW_H, useStepsLeft, useTitleRow } from "./title-row";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as ui/side-panel/SidePanel.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

/** Where Back, Forward and the sidebar's button start: just past the rail, where the lights end. */
export const STEPS_LEFT = desk.rail + 4;

/** The body's rounded corner. */
export const BODY_RADIUS = 12;

export function TitleRow(_props: { start: number; end: number; ownedByPage: boolean }) {
  const on = useTitleRow();
  // full screen hides the lights: the buttons take their place at the window's edge
  const left = useStepsLeft();
  // the row is one surface with the rail: its ground, see-through as the rail's is over a person's picture (design/backdrop/panels.ts)
  const { frame } = useTheme();
  const dot = useSideChatsUnread();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--title-row", on ? `${TITLE_ROW_H}px` : "0px");
    root.style.setProperty("--chrome", frame);
    if (on) root.dataset.titleRow = "";
    else delete root.dataset.titleRow;
  }, [on, frame]);
  if (!on) return null;
  // the row across the window past the rail, the chrome's colour, and its empty parts drag the window. Over the rail it is clear: the rail runs up
  // to the window's top in the same colour, and the lights stand on it; two see-through layers there drew the rail's top darker, a step at the row's foot
  const strip: CSSProperties = {
    position: "absolute",
    top: 0,
    left: desk.rail,
    right: 0,
    height: TITLE_ROW_H,
    zIndex: 44,
    background: frame,
    backdropFilter: frameFilter(frame),
    // the Mac app's web view on macOS before Safari 18 knows only the prefixed name (the rail and the sidebar set both)
    WebkitBackdropFilter: frameFilter(frame),
  };
  // the row's part over the rail's top: it drags the window, and draws nothing
  const overRail: CSSProperties = { position: "absolute", top: 0, left: 0, width: desk.rail, height: TITLE_ROW_H, zIndex: 44 };
  // over the window, above every page's toolbar drawn in the row (InTitleRow, also over the window): drawn inside the app's own layer, a toolbar portalled over
  // it took their clicks for its drag region while the sidebar was away (its page then starts at the rail, under these buttons)
  const steps: CSSProperties = { position: "fixed", top: (TITLE_ROW_H - STEP.size) / 2, left, zIndex: 47, transition: "left 200ms ease" };
  return (
    <>
      <div style={strip} data-tauri-drag-region="" aria-hidden data-testid="title-row" />
      <div style={overRail} data-tauri-drag-region="" aria-hidden />
      {createPortal(
        <div style={steps} data-testid="title-row-steps">
          <PageSteps dot={dot} />
        </div>,
        document.body,
      )}
    </>
  );
}

/** A page's few buttons at the title row's end (Chat's Background tasks), over the chrome. */
export function TitleRowEnd({ children }: { children: ReactNode }) {
  const style: CSSProperties = { position: "absolute", top: 0, right: 12, height: TITLE_ROW_H, zIndex: 45, display: "flex", alignItems: "center", gap: 4 };
  return createPortal(
    <div style={style} data-testid="title-row-end">
      {children}
    </div>,
    document.body,
  );
}

/**
 * A page's toolbar in the title row (Code's): drawn in the row from `left` to `right` (window coordinates, the page's own edges), over the chrome, its empty parts
 * dragging the window as the row's do.
 */
export function InTitleRow({ left, right, children }: { left: number; right: number; children: ReactNode }) {
  const style: CSSProperties = { position: "absolute", top: 0, left, right, height: TITLE_ROW_H, zIndex: 45, display: "flex" };
  return createPortal(
    <div style={style} data-tauri-drag-region="" data-testid="title-row-toolbar">
      {children}
    </div>,
    document.body,
  );
}
