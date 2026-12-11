/** The docked reader is the desktop and web's (./ReaderDock.web.tsx): a phone or tablet app opens a document over the chat, full screen. */
import type { ReactNode } from "react";

export function ReaderFrame({ children }: { children: ReactNode }) {
  return children;
}

/** The width the docked reader takes from the chat's page: none here. */
export function useDockWidth(): number {
  return 0;
}
