/**
 * The sidebar's glyph, one drawing for every button that shows or hides it (the title row's, the sidebar's own, the website's ▯ beside a page): a window with
 * its sidebar ruled off at the start. `currentColor` unless a colour is given; the rule moves to the right in a right-to-left layout.
 */
import type { CSSProperties } from "react";

export function SidebarGlyph({ size = 20, color, rtl = false, style }: { size?: number; color?: string; rtl?: boolean; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden fill="none" style={{ ...(color ? { color } : null), ...style }}>
      <rect x="3.75" y="5" width="16.5" height="14" rx="3" stroke="currentColor" strokeWidth={1.7} />
      <path d={rtl ? "M14.5 5v14" : "M9.5 5v14"} stroke="currentColor" strokeWidth={1.7} />
    </svg>
  );
}
