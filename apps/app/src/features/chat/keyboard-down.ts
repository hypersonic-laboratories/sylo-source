import { Platform } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

import { KEYBOARD_DOWN_MS, lowerKeyboard } from "./lower-keyboard";

/** The keyboard put away, with the app still in front, before the system takes the screen (see ./lower-keyboard.ts). */
export function keyboardDown(): Promise<void> {
  return Platform.OS === "android" ? lowerKeyboard(KeyboardController, KEYBOARD_DOWN_MS) : Promise.resolve();
}
