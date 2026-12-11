import type { ReactNode } from "react";

/**
 * A screen that covers the whole desktop window (the file viewer, a call, a document, an email draft) clears the Mac window's traffic lights and lets the
 * window be dragged by its top: ./WindowTop.web.tsx. A phone, a tablet and the browser draw no such row, so the screen is passed through as it is.
 */
export function WindowTop({ children }: { children: ReactNode }) {
  return children;
}
