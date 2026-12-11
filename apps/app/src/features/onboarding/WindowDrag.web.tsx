/**
 * The top of the desktop app's window during the walk, on a Mac: the window's title bar is an overlay (apps/desktop tauri.conf.json) and the walk draws no
 * title row of its own (the app's is nav/TitleRow.web.tsx), so nothing dragged the window from the first step to Chat. This draws the row's height across
 * the window as a drag region, clear (the lights stand on the step's own canvas), leaving out the slot where a step's Back sits (StepTop's StepBack:
 * just past the lights, centred in the row), so Back still takes its click. Nothing anywhere else (a phone, a browser, Windows and Linux, full screen).
 *
 *   <WindowDrag />   // screens/(onboarding)/_layout.tsx, over the stack
 */
import type { CSSProperties } from "react";

import { TITLE_ROW_H, useMacLights, useStepsLeft } from "@/nav/title-row";
import { BACK_SIZE } from "./StepTop";

/** Room kept clear on each side of Back's slot (pt). */
const AROUND_BACK = 4;

export function WindowDrag() {
  const lights = useMacLights();
  const left = useStepsLeft();
  if (!lights) return null;
  const strip: CSSProperties = { position: "fixed", top: 0, height: TITLE_ROW_H, zIndex: 44 };
  return (
    <>
      <div style={{ ...strip, left: 0, width: left - AROUND_BACK }} data-tauri-drag-region="" aria-hidden data-testid="walk-drag-lights" />
      <div style={{ ...strip, left: left + BACK_SIZE + AROUND_BACK, right: 0 }} data-tauri-drag-region="" aria-hidden data-testid="walk-drag" />
    </>
  );
}
