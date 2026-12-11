// The device's keyboard as the takeover hears it (stage-geometry.ts's `KeyboardWords`), from the keyboard library's events, which both phones give.
import { KeyboardEvents } from "react-native-keyboard-controller";

import type { KeyboardWords } from "./stage-geometry";

/**
 * The keyboard as the library says it on both phones: up when it *starts* to come (the stage begins to shrink with it, and the height it had must be kept
 * from before), down when it has gone (the stage grows back to the height it is kept at).
 */
export const KEYBOARD_EVENTS: KeyboardWords = {
  onShow: (listener) => {
    const sub = KeyboardEvents.addListener("keyboardWillShow", listener);
    return () => sub.remove();
  },
  onHide: (listener) => {
    const sub = KeyboardEvents.addListener("keyboardDidHide", listener);
    return () => sub.remove();
  },
};
