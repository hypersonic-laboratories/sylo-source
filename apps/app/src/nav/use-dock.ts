/** This window's dock (nav/dock-room.ts): read from the window's surface and height. */
import { useMemo, useSyncExternalStore } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { useSession } from "@/session/session";

import { TAB_BAR_MAX } from "./apps";
import { ANDROID_BAR, type Dock, dockOf } from "./dock-room";
import { useSurface } from "./use-surface";

const noStore = () => () => {};
/** How many apps this device's tab bar holds: Android's six, an iPhone's and the web's five. */
const BAR = Platform.OS === "android" ? ANDROID_BAR : TAB_BAR_MAX;

export function useDock(): Dock {
  const { surface } = useSurface();
  const { height } = useWindowDimensions();
  const store = useSession((s) => s.chat);
  // whether the server keeps more than five docked apps (client protocol 1.232): an older one refuses a list that docks a sixth
  const docksMany = useSyncExternalStore(store?.subscribe ?? noStore, () => store?.docksMany !== false);
  const { room, draws } = dockOf(surface, height, docksMany, BAR);
  return useMemo(() => ({ room, draws }), [room, draws]);
}
