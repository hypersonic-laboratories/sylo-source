/**
 * The "+" at the end of Side chats beside the rail (a wide window): it shows while a pointer is over the side chats (`data-side-chats` on their list,
 * SidebarBody.tsx) and starts a side chat, in place of the footer's compose button. Its words come up as a tooltip under a still pointer; a keyboard finds it
 * by Tab and sees it, and a touch screen with no hover always shows it. The tooltip is drawn over the window (react-native-web makes every view a stacking
 * layer of its own, so one drawn inside the row would sit under the row after it).
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as nav/TitleRow.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

/** How long a pointer rests on "+" before its words come up. */
const TIP_MS = 350;

const CSS = `
.sc-plus { position: relative; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--sc-fg); display: flex;
  align-items: center; justify-content: center; cursor: pointer; outline: none; opacity: 0; transition: opacity 120ms ease, background-color 120ms ease; }
.sc-plus:focus-visible { opacity: 1; }
@media (hover: hover) { [data-side-chats]:hover .sc-plus { opacity: 1; } .sc-plus:hover { background: var(--sc-on); } }
.sc-plus:focus-visible { box-shadow: 0 0 0 2px var(--sc-focus); }
@media (hover: none) { .sc-plus { opacity: 1; } }
.sc-tip { position: fixed; z-index: 1000; white-space: nowrap; padding: 5px 9px; border-radius: 7px; font: 500 ${typeScale.caption.fontSize}px/${typeScale.caption.lineHeight}px var(--sc-font); background: var(--sc-tip-bg);
  color: var(--sc-tip-fg); border: 1px solid var(--sc-line); box-shadow: 0 4px 14px rgba(0,0,0,.28); pointer-events: none; animation: sc-tip-in 120ms ease both; }
@keyframes sc-tip-in { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
:root[data-reduce-motion] .sc-plus { transition: none; }
:root[data-reduce-motion] .sc-tip { animation: none; }
`;

export function NewSideChatPlus({ onPress }: { onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("sc-plus", CSS), []);
  const words = t`Start new side chat`;
  const [tip, setTip] = useState<{ top: number; right: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTip = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setTip(null);
  };
  useEffect(() => hideTip, []);
  const showTip = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setTip({ top: r.bottom + 6, right: window.innerWidth - r.right });
  };
  const style = {
    "--sc-fg": colors.text.secondary,
    "--sc-on": colors.bg.muted,
    "--sc-focus": colors.accent.border,
    "--sc-tip-bg": colors.bg.surfaceRaised,
    "--sc-tip-fg": colors.text.primary,
    "--sc-line": colors.separator,
    "--sc-font": face("500").fontFamily,
  } as CSSProperties;
  return (
    <button
      type="button"
      className="sc-plus"
      style={style}
      aria-label={words}
      onClick={() => {
        hideTip();
        onPress();
      }}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        const el = e.currentTarget;
        hideTip();
        timer.current = setTimeout(() => showTip(el), TIP_MS);
      }}
      onPointerLeave={hideTip}
      onFocus={(e) => {
        if (e.currentTarget.matches(":focus-visible")) showTip(e.currentTarget);
      }}
      onBlur={hideTip}
      data-testid="sidebar-new-side-chat"
    >
      <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none">
        <path d="M12 5.5v13M5.5 12h13" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
      </svg>
      {tip
        ? createPortal(
            <span className="sc-tip" style={{ ...style, top: tip.top, right: tip.right }} aria-hidden>
              {words}
            </span>,
            document.body,
          )
        : null}
    </button>
  );
}
