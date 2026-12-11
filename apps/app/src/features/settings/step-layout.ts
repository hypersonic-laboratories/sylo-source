// A Settings stepper's − and + (StepperRow in ./controls.tsx), as numbers, so a test can hold them to the floor without drawing them.
import { HIT_TARGET } from "../../ui/hit-area";

/** The stepper's drawn disc (pt). */
export const STEP_DISC = 32;
/** How far the press box reaches past the disc on each side. */
export const STEP_REACH = (HIT_TARGET - STEP_DISC) / 2;
/** A stepper's − and + press boxes: the laid-out box is the target, HIT_TARGET each way (the web ignores `hitSlop`), the disc drawn in it. */
export const STEP_BUTTON = { width: HIT_TARGET, height: HIT_TARGET, alignItems: "center", justifyContent: "center" } as const;
