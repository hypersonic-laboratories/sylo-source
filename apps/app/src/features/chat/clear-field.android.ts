import { Commands } from "react-native/Libraries/Components/TextInput/AndroidTextInputNativeComponent";
import type { TextInputInstance } from "@/ui/rn-refs";

/** The highest event count: Android's field applies a command only when its count is >= the field's own (ReactEditText.canUpdateWithEventCount). */
export const NEWEST_EVENT_COUNT = 2147483647;

/**
 * Empties the phone's field. React Native's `clear()` carries the event count of the last render that heard the field, so a key typed after that
 * render (JS busy streaming a reply, or a finger still down) makes the field drop the clear as stale: the draft is empty, the field holds the words.
 * A clear is the person's send: it is never stale, so it carries the newest count.
 */
export function clearField(node: TextInputInstance): void {
  Commands.setTextAndSelection(node as never, NEWEST_EVENT_COUNT, "", 0, 0);
}
