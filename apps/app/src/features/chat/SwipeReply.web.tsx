/** The web has no swipe to reply (./SwipeReply.tsx): the long press, right click and ⋯ open the menu, where Reply is. */
import type { ReactNode } from "react";

export const REPLY_AT = 56;
export const REPLY_MAX = 80;

export type SwipeReply = { id: string; mark: ReactNode };

export const SwipeReplyGroup = ({ children }: { children: ReactNode }) => <>{children}</>;
/** The web has no swipe group: a table scrolls on its own there (./ui/UiTable.tsx). */
export const useInSwipeGroup = (): boolean => false;
export const useSwipeReply = (_: { id: string; enabled: boolean; onReply: () => void }): SwipeReply | null => null;
export const SwipeBox = ({ children }: { swipe: SwipeReply | null; part?: "bubble" | "quote"; children: ReactNode }) => <>{children}</>;
export function swipeTravel(finger: number): number {
  if (finger <= 0) return 0;
  if (finger <= REPLY_AT) return finger;
  return REPLY_AT + (REPLY_MAX - REPLY_AT) * (1 - Math.exp(-(finger - REPLY_AT) / 40));
}
