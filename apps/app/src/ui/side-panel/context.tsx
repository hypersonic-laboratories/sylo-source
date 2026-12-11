/**
 * Two facts about where a panel's request comes from, which the tree knows and a store cannot:
 *
 * - `ScreenOnShow`: a tab left behind stays mounted (nav/TabScreens.tsx), only invisible and inert. A panel in it is `away` (./stack.ts): it takes
 *   no room from the page of the tab you are on, and no Escape.
 * - `NoDocking`: a page that is itself on the right edge (Your Sylo's) opens its details as the card they are on a narrower window, not as a
 *   second panel on the same edge.
 */
import { createContext, type ReactNode, use } from "react";

const OnShow = createContext(true);
const Docking = createContext(true);

/** Wraps a screen: `shown` is whether it is the one on show. */
export function ScreenOnShow({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <OnShow value={shown}>{children}</OnShow>;
}
export function useScreenOnShow(): boolean {
  return use(OnShow);
}

/** Wraps a page on the right edge: what opens inside it does not dock. */
export function NoDocking({ children }: { children: ReactNode }) {
  return <Docking value={false}>{children}</Docking>;
}
export function useDocking(): boolean {
  return use(Docking);
}
