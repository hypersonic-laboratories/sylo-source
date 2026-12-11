/** What the bar's menu draws for each action: its words and its symbol (SF on iOS, Material elsewhere). Pure data, shared by both bars. */
import type { SymbolViewProps } from "expo-symbols";

import { type BarAction, barActionLabel } from "@/nav/dock";

import type { BarMenuItem } from "./BarMenu";

const ICON: Record<BarAction, SymbolViewProps["name"]> = {
  pin: { ios: "pin", android: "push_pin", web: "push_pin" },
  unpin: { ios: "pin.slash", android: "keep_off", web: "keep_off" },
  close: { ios: "xmark", android: "close", web: "close" },
};

export function barMenuItems(actions: readonly BarAction[], appLabel: string, run: (action: BarAction) => void): BarMenuItem[] {
  return actions.map((action) => ({ key: action, label: barActionLabel(action, appLabel), icon: ICON[action], onPress: () => run(action) }));
}
