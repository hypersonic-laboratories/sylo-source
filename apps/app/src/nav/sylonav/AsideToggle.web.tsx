/**
 * The page's ☰ while the chats panel is over the page (web, a window narrower than the desktop sidebar's breakpoint: nav/sylonav/desk.ts).
 *
 * The panel lies over the page, so the ☰ at the page's top left (Main chat's header, a tab's header row: nav/TabHeader.tsx) is under it and cannot be
 * reached while it is open. A phone moves the whole app aside and ☰ stays in sight at the card's edge; here the same button stands in the strip the
 * panel leaves, above its scrim, level with the page's own (the top, never down by the bar: the bar holds apps only), and puts the panel away. It is
 * the panel's, so it exists exactly as long as the panel does: rendered inside the panel's dialog (so it is in the screen reader's and the keyboard's
 * reach while the page behind is held), at the strip's edge.
 */

import { t } from "@lingui/core/macro";
import { type CSSProperties, useState } from "react";
import { useWindowDimensions } from "react-native";
import { nav, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { FRAME } from "@/nav/frame-geometry";
import { fitsAside } from "./layout";
import { useNavTier } from "./material";
import { navVars } from "./navVars.web";

/** `start`: where the strip begins, the panel's width. */
export function AsideToggle({ start, onClose }: { start: number; onClose: () => void }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const tier = useNavTier();
  const { width } = useWindowDimensions();
  const [dir] = useState<"ltr" | "rtl">(() => (document.documentElement.dir === "rtl" ? "rtl" : "ltr"));
  if (!fitsAside(width, start)) return null;
  // placed against the dialog (the panel), which spans the page's height: its far edge is where the strip begins
  const style = {
    ...navVars(colors, isDark),
    insetInlineStart: start,
    width: nav.circle + 2 * nav.side,
    justifyContent: "flex-start",
    // level with a tab's header row: the circle's middle on the row's
    top: FRAME.titleTop + (FRAME.titleRow - nav.circle) / 2,
  } as CSSProperties;
  return (
    <div className="sn-dock" data-mode="aside" dir={dir} data-tier={tier} style={style}>
      <div className="sn-row" style={{ width: nav.circle }}>
        <button type="button" className="sn-menu sn-glass" aria-label={t`Sidebar`} aria-expanded data-tip={t`Sidebar`} data-tip-side="bottom" onClick={onClose}>
          <svg viewBox="0 0 24 24" width={nav.icon} height={nav.icon} aria-hidden fill="none">
            <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
