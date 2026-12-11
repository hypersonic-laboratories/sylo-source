import { Platform } from "react-native";

import { announce } from "@/design";

/** Said to a screen reader, after whatever it is reading. The web says nothing of its own: its focus moves tell. */
export function say(message: string): void {
  if (Platform.OS === "web") return;
  announce(message);
}
