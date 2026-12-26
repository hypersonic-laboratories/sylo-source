/**
 * TabHeader: what stays at the top of a tab's page while the page scrolls under it. Every tab root draws it after its scroller.
 *
 *   <ScrollView>{<TabTitle />}…</ScrollView>
 *   <TabHeader progress={edge.progress} action={…} />
 *
 * - Every window: the header fade (./TabTitle.tsx `ScrollEdge`), which comes in as the page scrolls.
 * - A phone (no rail), over the fade, Chat's own header (features/chat/ChatHeader.tsx), the same on every tab as on Chat:
 *
 *     ☰            (bust)           ＋
 *                  [ Sylo ]
 *     the sidebar  your Sylo        the page's own buttons (./TabButtons.tsx)
 *
 *   The bust is the size Settings → Appearance gives Chat's, in the same glass circle where Liquid Glass draws, over the same name pill, whose
 *   status line says what Chat's says in the same moment (the main chat tells it: features/chat/header-line.ts). The face
 *   used to shrink and lose its pill on every tab but Chat. Hidden in Appearance, the pill alone stays in the row, as on Chat.
 *   The sidebar's button is at the top
 *   left of every tab, so the bottom bar never holds one: the bar is apps only. The page's title is content: it stands under the header's room and
 *   scrolls away under it (./tab-head.ts).
 * - A wide window has the face and the sidebar's button on its rail and the page's buttons at the end of its title's row, so only the fade is drawn.
 *
 * The header takes no touches between its pieces: the page under it scrolls from anywhere.
 */

import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import type { SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAsksElsewhere } from "@/features/chat/approval/source";
import { ChatHeader } from "@/features/chat/ChatHeader";
import { useMainHeaderLine } from "@/features/chat/header-line";
import { usePeopleUnread } from "@/features/people-chats/use-people-unread";
import { useSideChatsUnread } from "@/features/sidechats/store";
import { toggleSidebar } from "@/features/sidechats/toggle";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAgentName } from "@/state/onboarding";

import { TabButtons, type TabButtonsProps, tabButtonsShown } from "./TabButtons";
import { ScrollEdge } from "./TabTitle";
import { tellTabHead, useTabHeadRoom } from "./tab-head";
import { useWideShell } from "./use-wide";

export type TabHeaderProps = TabButtonsProps & {
  /** How far the page has scrolled under the top, 0 to 1 (./useScrollEdge.ts): the fade's. */
  progress?: SharedValue<number> | undefined;
  /** The fade's colour where the page is not the canvas. */
  color?: string | undefined;
  /** False while the page pins a strip of its own at the top (Mepedia's folded graph): the fade would lie over its words. The header stays, as the same header. */
  fade?: boolean | undefined;
};

export function TabHeader({ progress, color, fade = true, ...buttons }: TabHeaderProps) {
  const rail = useWideShell();
  const room = useTabHeadRoom();
  return (
    <>
      {fade ? <ScrollEdge progress={progress} color={color} room={rail ? undefined : room} /> : null}
      {rail ? null : <TabHeaderRow {...buttons} />}
    </>
  );
}

/**
 * Where a pull-to-refresh spinner settles on a tab's page: under the header that stays on a phone (Android's settles top-centre, under the bust and
 * its pill), and where the system puts it beside a rail.
 *
 *   <RefreshControl progressViewOffset={useTabPullOffset()} … />
 */
export function useTabPullOffset(): number | undefined {
  const rail = useWideShell();
  const insets = useSafeAreaInsets();
  const room = useTabHeadRoom();
  return rail ? undefined : insets.top + room;
}

/**
 * The header itself, for a page with no fade of its own to draw (an app's page that is not a scroller, the Hub's home). `trailing` stands at the end in
 * the page's buttons' place, for a page whose own control is not one of them (the Hub's search circle).
 */
export function TabHeaderRow({ trailing, ...buttons }: TabButtonsProps & { trailing?: ReactNode }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  // the main chat's words, so this pill and Chat's say the same thing at once
  const { status, taskOf, working } = useMainHeaderLine();
  const threadsUnread = useSideChatsUnread();
  const unread = usePeopleUnread() || threadsUnread;
  const asks = useAsksElsewhere();
  return (
    <ChatHeader
      name={name}
      status={status}
      taskOf={taskOf}
      // Chat's ledger takes the shimmer while its live line is on screen; a tab has no ledger, so a turn at work shimmers here
      shimmer={working}
      // the page's own fade is the tab's (ScrollEdge, as the page scrolls); the header draws none of its own
      veil={false}
      onMenu={toggleSidebar}
      menuDot={unread || asks}
      menuNeedsYou={asks}
      said={{ menu: { label: t`Sidebar`, hint: t`Your side chats, your apps and settings` } }}
      helpers={trailing ?? (tabButtonsShown(buttons) ? <TabButtons {...buttons} /> : undefined)}
      // the page's title stands under the header's real foot (larger text makes the pill taller): ./tab-head.ts
      onLayout={(e) => tellTabHead(e.nativeEvent.layout.height, insets.top)}
    />
  );
}
