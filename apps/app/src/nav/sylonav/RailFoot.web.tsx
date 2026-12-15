/**
 * The rail's foot (Rail.web.tsx): the two things a wide window keeps in sight under the apps, over your Sylo's face.
 *
 *   │ ⬇  │   the desktop app's update, only while it has one for the person to act on (core/desktop/update.ts): Restart, Move or Download in one press
 *   │ ◔  │   this week's Sparks, a ring filled as far as the week is used; a press opens Plan & Sparks
 *   │ ◉  │   your Sylo's face (the rail draws it)
 *
 * The update says what the window's line over the page says (features/update/DesktopUpdateFrame.tsx), from the same store, so a press here and there is one
 * press. ✕ on that line hides the line only: the button stays while the update waits, as the sidebar's dot did. The ring reads the plan store the plan card
 * reads (features/settings/SparksMeter.tsx) and keeps it fresh while it is drawn; until your Sylo has said, it is the empty track and says it is asking.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { BANNER_ACTION, bannerFor, gettingNewest, updateWaiting } from "@/core/desktop/update";
import { usePinned } from "@/core/server/use-pinned";
import { face, typeScale, useFloatColors, useReducedMotion, useTheme } from "@/design";
import { PLAN_CARD_TARGET, planCardLabel } from "@/features/settings/plan-card";
import { amount, planName, refillLine, sparksLeft, usedPercent, usePlan } from "@/features/settings/sparks";
import { useLiveSparks } from "@/features/settings/sparks-live";
import { clockNow } from "@/features/things/time";
import { pressUpdate, useUpdateView } from "@/features/update/use-app-update";
import { injectCSS } from "@/fx/injectCSS.web";
import { DESKTOP } from "@/nav/desktop";
import { useAgentName } from "@/state/onboarding";
import { playFoot, SPARKS_PLAY } from "./foot-play.web";

// the app has no types for react-dom (the side panel reads its portal the same way, ui/side-panel/SidePanel.web.tsx)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

/** The ring: its box, its radius and its stroke (a 44 place holds it with the air an app's glyph has). */
const RING = { box: 28, r: 11, stroke: 3 } as const;
const AROUND = 2 * Math.PI * RING.r;

/** The update's button, or nothing while the app has none to act on (a phone and a browser tab never have one). */
export function RailUpdate() {
  const { status, busy, failed, nothing } = useUpdateView();
  // the line over the window can be hidden with ✕; the button stands for as long as the version waits, so it never reads ✕
  const banner = bannerFor(status, undefined, failed, nothing);
  const waits = updateWaiting(status) || status?.state === "move";
  if (!DESKTOP || (!waits && busy === undefined)) return null;
  const action = banner?.action;
  const text = busy === "restart" ? gettingNewest() : (banner?.text ?? gettingNewest());
  return (
    <button
      type="button"
      className="sr-update"
      aria-label={action !== undefined && busy === undefined ? `${text}. ${BANNER_ACTION[action]}` : text}
      aria-busy={busy !== undefined}
      disabled={busy !== undefined || action === undefined}
      data-tip={text}
      onClick={() => {
        if (action !== undefined) void pressUpdate(action);
      }}
      data-testid="rail-update"
    >
      <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden fill="none">
        <path d="M12 4.5v10.5m0 0 4.25-4.25M12 15l-4.25-4.25M5.5 19.5h13" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/**
 * This week's Sparks as a ring. A press opens a small card beside the rail with the week at a glance (the plan, how much is used and left, the meter, when it
 * refills) and the way to Plan & Sparks; Escape, a press elsewhere or a second press on the ring puts it away. A plan with no limit (your own keys) has no week to
 * fill: no ring.
 *
 *   ┌───────────────────────────────┐
 *   │ Free plan        This week    │
 *   │ 28%  used                     │
 *   │ ▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱ │
 *   │ 180 of 250 Sparks left        │
 *   │ Your weekly Sparks refill …   │
 *   │ View details               ›  │
 *   └───────────────────────────────┘
 */
export function RailSparks() {
  useLiveSparks();
  const pinned = usePinned();
  const { colors, light } = useTheme();
  // the card floats over the page: on the sky its own solid ground and words (a FloatScope's), never the page's see-through surface
  const floating = useFloatColors();
  const reduced = useReducedMotion();
  const name = useAgentName();
  const plan = usePlan();
  const [open, setOpen] = useState(false);
  const ring = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => injectCSS("rail-sparks", CARD_CSS), []);
  // a press anywhere else, or Escape, puts the card away (Escape hands the focus back to the ring)
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (card.current?.contains(target) || ring.current?.contains(target)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      ring.current?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  // keyboard reach: the card is portalled to the end of the page, so focus goes into it as it opens (its View details), and back to the ring when it
  // closes with focus left nowhere (the card took it away with it)
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      // the card is drawn in this commit; focus it on the next frame, once it is on the page
      const id = requestAnimationFrame(() => card.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(id);
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      if (document.activeElement === null || document.activeElement === document.body) ring.current?.focus({ preventScroll: true });
    }
  }, [open]);
  if (plan?.sparks.limit === null) return null;
  const pct = plan === undefined ? 0 : usedPercent(plan);
  const label = planCardLabel(plan, clockNow(), t`Asking ${name} for your plan…`, pinned);
  const stops = light.signature.colors;
  const at = light.signature.locations;
  const c = RING.box / 2;
  // the card stands beside the rail, its foot level with the ring's
  const rect = open ? ring.current?.getBoundingClientRect() : undefined;
  const place = rect ? { left: rect.right + 18, bottom: Math.max(12, window.innerHeight - rect.bottom - 8) } : undefined;
  const gradient = `linear-gradient(90deg, ${stops.map((color, i) => `${color} ${Math.round((at[i] ?? i / Math.max(1, stops.length - 1)) * 100)}%`).join(", ")})`;
  const left = plan === undefined ? null : sparksLeft(plan);
  const style = {
    ...place,
    "--sc-bg": floating.bg.surface,
    "--sc-line": floating.border.subtle,
    "--sc-ink": floating.text.primary,
    "--sc-fg": floating.text.secondary,
    "--sc-off": floating.text.tertiary,
    "--sc-track": floating.bg.sunken,
    "--sc-on": floating.bg.muted,
    "--sc-accent": floating.accent.text,
    "--sc-focus": floating.accent.border,
    "--sc-fill": gradient,
    "--sc-font": face("400").fontFamily,
    "--sc-pct": `${Math.max(pct, pct > 0 ? 3 : 0)}%`,
  } as CSSProperties;
  return (
    <>
      <button
        ref={ring}
        type="button"
        className="sr-sparks"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-tip={open ? undefined : plan === undefined ? label : t`${pct}% of this week’s Sparks used`}
        onClick={() => setOpen((v) => !v)}
        onPointerEnter={(e) => playFoot(e.currentTarget, SPARKS_PLAY, reduced, e.pointerType)}
        data-testid="rail-sparks"
      >
        <svg viewBox={`0 0 ${RING.box} ${RING.box}`} width={RING.box} height={RING.box} aria-hidden>
          <defs>
            <linearGradient id="sr-sparks-ink" x1="0" y1="0" x2="1" y2="1">
              {stops.map((color, i) => (
                <stop key={color + String(i)} offset={at[i] ?? i / Math.max(1, stops.length - 1)} stopColor={color} />
              ))}
            </linearGradient>
          </defs>
          {/* the track is the rail's quiet ink, faint, so the week's fill reads on the light rail and the dark one alike */}
          <circle cx={c} cy={c} r={RING.r} fill="none" stroke={colors.text.tertiary} strokeOpacity={0.35} strokeWidth={RING.stroke} />
          {pct > 0 ? (
            // the week's fill, in a group of its own that the hover turns once round the ring's centre
            <g className="sr-arc" style={{ transformOrigin: `${c}px ${c}px` }}>
              <circle
                cx={c}
                cy={c}
                r={RING.r}
                fill="none"
                stroke="url(#sr-sparks-ink)"
                strokeWidth={RING.stroke}
                strokeLinecap="round"
                strokeDasharray={`${(AROUND * pct) / 100} ${AROUND}`}
                transform={`rotate(-90 ${c} ${c})`}
              />
            </g>
          ) : null}
        </svg>
      </button>
      {open && place
        ? createPortal(
            <div ref={card} className="sc-card" role="dialog" aria-label={t`This week’s Sparks`} style={style} data-testid="rail-sparks-card">
              {plan === undefined ? (
                <div className="sc-asking">{label}</div>
              ) : (
                <>
                  <div className="sc-top">
                    {pinned ? null : <span className="sc-plan">{t`${planName(plan.tier)} plan`}</span>}
                    <span className="sc-week">{t`This week`}</span>
                  </div>
                  <div className="sc-big">
                    <span className="sc-pct">{`${pct}%`}</span>
                    <span className="sc-used">{t`used`}</span>
                  </div>
                  <div
                    className="sc-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                    aria-label={t`This week’s Sparks used`}
                  >
                    <div className="sc-fill" />
                  </div>
                  {left !== null && plan.sparks.limit !== null ? (
                    <div className="sc-left">{t`${amount(left)} of ${amount(plan.sparks.limit)} Sparks left`}</div>
                  ) : null}
                  <div className="sc-refill">{refillLine(plan, clockNow())}</div>
                </>
              )}
              <button
                type="button"
                className="sc-more"
                onClick={() => {
                  setOpen(false);
                  router.push(PLAN_CARD_TARGET as Href);
                }}
                data-testid="rail-sparks-details"
              >
                <span>{t`View details`}</span>
                <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden fill="none">
                  <path d="m9.5 6 6 6-6 6" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** The card beside the rail: the app's surface, a hairline and a soft lift, rising into place (a fade alone under Reduce Motion). */
const CARD_CSS = `
.sc-card { position: fixed; z-index: 1000; width: 280px; box-sizing: border-box; padding: 16px 16px 8px; border-radius: 16px; background: var(--sc-bg);
  border: 1px solid var(--sc-line); box-shadow: 0 12px 32px rgba(0,0,0,.28), 0 2px 6px rgba(0,0,0,.12); color: var(--sc-ink); font-family: var(--sc-font);
  transform-origin: left bottom; animation: sc-in 160ms cubic-bezier(.2,.8,.2,1); }
@keyframes sc-in { from { opacity: 0; transform: translateX(-6px) scale(.97); } to { opacity: 1; transform: none; } }
:root[data-reduce-motion] .sc-card { animation: sc-fade 120ms linear; }
@keyframes sc-fade { from { opacity: 0; } to { opacity: 1; } }
.sc-top { display: flex; justify-content: space-between; align-items: baseline; font-size: ${typeScale.footnote.fontSize}px; }
.sc-plan { font-weight: 600; }
.sc-week { color: var(--sc-off); font-size: ${typeScale.caption.fontSize}px; }
.sc-big { display: flex; align-items: baseline; gap: 6px; margin: 10px 0 10px; }
.sc-pct { font-size: ${typeScale["title.large"].fontSize}px; font-weight: 650; letter-spacing: -.02em; font-variant-numeric: tabular-nums; line-height: 1; }
.sc-used { color: var(--sc-fg); font-size: ${typeScale.footnote.fontSize}px; }
.sc-track { position: relative; height: 8px; border-radius: 4px; background: var(--sc-track); overflow: hidden; }
.sc-fill { position: absolute; inset: 0; background: var(--sc-fill); clip-path: inset(0 calc(100% - var(--sc-pct)) 0 0 round 4px); }
.sc-left { margin-top: 10px; font-size: ${typeScale.footnote.fontSize}px; color: var(--sc-ink); font-variant-numeric: tabular-nums; }
.sc-refill { margin-top: 4px; font-size: ${typeScale.caption.fontSize}px; line-height: 1.4; color: var(--sc-fg); }
.sc-asking { font-size: ${typeScale.footnote.fontSize}px; color: var(--sc-fg); padding-bottom: 8px; }
.sc-more { display: flex; align-items: center; justify-content: space-between; width: calc(100% + 16px); margin: 12px -8px 0; padding: 9px 8px; border: 0;
  border-top: 1px solid var(--sc-line); border-radius: 0 0 10px 10px; background: transparent; color: var(--sc-accent); font-family: var(--sc-font); font-size: ${typeScale.footnote.fontSize}px;
  font-weight: 600; cursor: pointer; outline: none; }
@media (hover: hover) and (pointer: fine) { .sc-more:hover { background: var(--sc-on); } }
.sc-more:focus-visible { box-shadow: 0 0 0 2px var(--sc-focus); }
@media (forced-colors: active) { .sc-card { border-color: CanvasText; } .sc-fill { background: Highlight; } }
`;
