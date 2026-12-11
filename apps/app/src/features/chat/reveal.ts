/**
 * Bring a point of the transcript into view from inside a row (a card can't scroll the list it sits
 * in). The transcript provides it; outside one (a lab gallery) it's null and nothing moves.
 *
 *   const revealTop = use(RevealTopContext);
 *   viewRef.current?.measureInWindow((_x, y) => revealTop?.(y));   // y above the header: scroll up to it
 *
 * Up only, and only as far as the header's edge (+16 pt): it never pulls you down past where you are.
 */
import { createContext } from "react";
import { type ChatListHandle, pinHeld } from "./follow-pin";
import { mover } from "./send-probe";

export const RevealTopContext = createContext<((windowY: number) => void) | null>(null);

/**
 * Bring a span of the transcript (window y, top to bottom) into view from inside a row, when the row
 * grew by your own hand (a draft you opened to edit): its foot comes above the composer, but never so
 * far that its top goes under the header. Outside a transcript it's null and nothing moves.
 */
export const RevealRangeContext = createContext<((top: number, bottom: number) => void) | null>(null);

/**
 * Keep the transcript at its end for `forMs` while a row grows by itself (the room for a reaction's chip opening): what is under the growth
 * stays where it is and what is over it moves up, so nothing slides under the composer. `top` is where the top of the growth would then
 * stand in the window: under the header it would be hidden, so there the row grows downward as any row does. From inside a row; the chat
 * screen provides it, and outside one it's null and nothing moves.
 */
export const KeepEndContext = createContext<((forMs: number, top: number | undefined) => void) | null>(null);

/**
 * The chat screen's `KeepEndContext`. Only when `list` is at its end with no spare room under it (`spare`: the room it keeps so your latest
 * message can sit under the header): with room to spare the growth goes into that, and following it would only shake the list.
 */
export function keepAtEnd(list: ChatListHandle | null, spare: number, forMs: number): void {
  if (!list || spare > 0.5) return;
  // the list's own word and its numbers both: its word goes stale when rows change height without a scroll, and then nothing is followed
  const { isAtEnd, contentLength, scrollLength, scroll } = list.getState();
  if (!isAtEnd || contentLength - scrollLength - scroll > 1) return;
  const until = Date.now() + forMs;
  const follow = () => {
    // a finger has landed meanwhile: the list is yours (./follow-pin.ts)
    if (!pinHeld(list)) return;
    mover("keepAtEnd", "instant");
    list.scrollToEnd({ animated: false });
    if (Date.now() < until) requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}
