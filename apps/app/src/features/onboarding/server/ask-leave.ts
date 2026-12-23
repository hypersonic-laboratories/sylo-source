// "Leave this server" under the sign-in heading, before anything is left: a phone asks in the system's alert, as it always did; the desktop window
// asks on the server screen's leave step, as its web build has no alert (React Native Web's `Alert.alert` draws nothing).
import type { AlertButton } from "react-native";
import { SERVER_WORDS } from "./words";

export interface AskLeave {
  /** This page is the desktop app's window (core/companion/web-login.ts `inDesktopWindow`). */
  readonly inWindow: boolean;
  /** The system's alert, a phone's. */
  readonly alert: (title: string, message: string, buttons: AlertButton[]) => void;
  /** Opens the server screen on its leave step (core/server/entry.ts, the opening "leave"). */
  readonly openStep: () => void;
  /** The leave, once the person confirmed it in the alert. */
  readonly leave: () => void;
}

export function askLeave({ inWindow, alert, openStep, leave }: AskLeave): void {
  if (inWindow) {
    openStep();
    return;
  }
  alert(SERVER_WORDS.leaveTitle, SERVER_WORDS.leaveWarning, [
    { text: SERVER_WORDS.cancel, style: "cancel" },
    { text: SERVER_WORDS.leaveConfirm, style: "destructive", onPress: leave },
  ]);
}
