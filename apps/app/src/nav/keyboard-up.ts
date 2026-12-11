/**
 * Whether a keyboard is up (a phone's): the bar steps aside while it is, and the composer rides the keyboard. The container's rule for any app: the bar hides
 * with the keyboard and returns when it goes; the way out is the system back or dismissing the keyboard. The web's is keyboard-up.web.ts.
 */
import { useEffect, useState } from "react";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => KeyboardController.isVisible());
  useEffect(() => {
    const subs = [
      KeyboardEvents.addListener("keyboardWillShow", () => setUp(true)),
      KeyboardEvents.addListener("keyboardDidShow", () => setUp(true)),
      KeyboardEvents.addListener("keyboardWillHide", () => setUp(false)),
      KeyboardEvents.addListener("keyboardDidHide", () => setUp(false)),
    ];
    setUp(KeyboardController.isVisible());
    return () => subs.forEach((sub) => sub.remove());
  }, []);
  return up;
}
