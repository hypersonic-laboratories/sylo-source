/**
 * The room a phone's tab header takes at the top of the page: Chat's header (./TabHeader.tsx draws it), so from the safe area's top to the header's foot,
 * the bust, the name pill and the room its open status line hangs into, exactly as the transcript leaves it on Chat (features/chat/top-edge.ts
 * `headerFoot`). The page's title stands under it (./TabTitle.tsx), the fade reaches past it (./tab-edge.ts), a pull's spinner settles under it
 * (./TabHeader.tsx `useTabPullOffset`), and Mepedia's folded strip and an app's page start under it.
 *
 * Worked out from the avatar's size (Settings → Appearance) before anything is drawn, so a page's first frame already has its room; the header then
 * tells its measured foot (`tellTabHead`: larger text makes the pill taller), and the room follows that.
 */
import { Dimensions, Platform, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { create } from "zustand";

import { TOP_PAD_NATIVE, TOP_PAD_WEB } from "@/features/chat/top-edge";
import { useLook } from "@/state/look";

import { tabHeadRoom } from "./tab-edge";
import { useWideShell } from "./use-wide";

/** ChatHeader's room above the bust (features/chat/ChatHeader.tsx `TOP_PAD`). */
const TOP_PAD = Platform.OS === "web" ? TOP_PAD_WEB : TOP_PAD_NATIVE;

/** The room the tab header measured (0 until one has been drawn): every tab's header is the same, so one number serves them all. */
const useMeasured = create<{ room: number }>(() => ({ room: 0 }));

/** A tab's header measured its foot `foot` points from the window's top, under a safe area `safeTop` tall. */
export function tellTabHead(foot: number, safeTop: number): void {
  const room = Math.ceil(foot - safeTop);
  if (room > 0 && room !== useMeasured.getState().room) useMeasured.setState({ room });
}

/** The header's room under the safe area's top on this window: 0 beside a rail, which has the face and the sidebar's button and no header row. */
export function useTabHeadRoom(): number {
  const rail = useWideShell();
  const size = useLook((s) => s.avatarSize);
  // the avatar scales with the screen's height, as Chat's does (a phone's whole screen; a browser's window)
  const { height } = useWindowDimensions();
  const measured = useMeasured((s) => s.room);
  if (rail) return 0;
  return measured > 0 ? measured : tabHeadRoom(size, Platform.OS === "web" ? height : Dimensions.get("screen").height, TOP_PAD);
}

/** The header's foot from the window's top on a phone (where the page's own content may start). */
export function useTabHeadFoot(): number {
  const insets = useSafeAreaInsets();
  return insets.top + useTabHeadRoom();
}
