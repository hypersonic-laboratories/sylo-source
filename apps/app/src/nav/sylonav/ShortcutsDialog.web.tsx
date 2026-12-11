/**
 * Keyboard shortcuts: a small dialog over the app listing the web's
 * shortcuts, the ones that exist and nothing more (nav/shortcuts.ts is the one list). Opened from the
 * sidebar's ≡ menu or with ⌘/.
 *
 *   Keyboard shortcuts                               ✕
 *   Tabs
 *   Chat                                        [⌘][1]
 *   …
 *   Anywhere
 *   Search                                      [⌘][K]
 *   Keyboard shortcuts                          [⌘][/]
 *   Settings                                    [⌘][,]
 *   Close what’s open                             [Esc]
 *   ─────────────────────────────────────────────────
 *   Use keyboard shortcuts                        (on)
 *
 * - A real modal: the platform's <dialog> (focus held inside, the page behind inert, Esc), a dimmed
 *   backdrop that closes it on a click, and focus back where it was when it closes.
 * - The switch is Look's own (Settings has the same one): off, every ⌘ shortcut stops and the keys
 *   here dim, so the list never promises what won't happen.
 * - Opens on `fast` (scale .96 → 1 and a fade), closes on `quick`; Reduce Motion: a fade only.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type CSSProperties, useLayoutEffect, useRef } from "react";
import { cssCurve, duration, elevation, radius, scale, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { DESKTOP } from "@/nav/desktop";
import { useLook } from "@/state/look";
import { keysOf, SHORTCUTS, useTabShortcuts } from "../shortcuts";
import { ICON, Icon } from "./icons.web";
import type { Layer } from "./layer.web";

const body = typeScale.subheadline;
const title = typeScale["title.3"];
const head = typeScale.footnote;
const font = body.fontFamily ?? "system-ui";

const CSS = `
.kd { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 16px; box-sizing: border-box;
  border: 0; background: transparent; display: grid; place-items: center; overflow: auto; color: var(--kd-fg); }
.kd::backdrop { background: var(--kd-scrim); animation: kd-fade ${duration.fast}ms ${cssCurve.out}; }
.kd[data-state="closing"]::backdrop { animation: kd-fade-out ${duration.quick}ms ${cssCurve.out} forwards; }
.kd-card { position: relative; width: min(420px, 100%); box-sizing: border-box; padding: 20px 24px 8px; border-radius: ${radius.card}px;
  background: var(--kd-bg); box-shadow: var(--kd-shadow); animation: kd-in ${duration.fast}ms ${cssCurve.out}; }
.kd[data-state="closing"] .kd-card { animation: kd-out ${duration.quick}ms ${cssCurve.out} forwards; }
.kd[data-rm="true"] .kd-card { animation-name: kd-fade; }
.kd[data-rm="true"][data-state="closing"] .kd-card { animation-name: kd-fade-out; }
:root[data-reduce-motion] .kd-card { animation-name: kd-fade; }
:root[data-reduce-motion] .kd[data-state="closing"] .kd-card { animation-name: kd-fade-out; }
@keyframes kd-in { from { opacity: 0; transform: scale(${scale.enterModal}); } to { opacity: 1; transform: none; } }
@keyframes kd-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: scale(${scale.enterTooltip}); } }
@keyframes kd-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes kd-fade-out { from { opacity: 1; } to { opacity: 0; } }

.kd-title { margin: 0 44px 12px 0; font: ${title.fontWeight} ${title.fontSize}px/${title.lineHeight}px ${font}; letter-spacing: ${title.letterSpacing ?? 0}px; }
.kd-x { position: absolute; top: 12px; inset-inline-end: 12px; width: 44px; height: 44px; border: 0; border-radius: 999px; padding: 0;
  display: grid; place-items: center; background: transparent; color: var(--kd-fg2); cursor: pointer; outline: none; }
.kd-x:focus-visible { box-shadow: 0 0 0 2px var(--kd-focus); }
@media (hover: hover) and (pointer: fine) { .kd-x:hover { background: var(--kd-hover); color: var(--kd-fg); } }
.kd-group { margin: 12px 0 2px; font: 600 ${head.fontSize}px/${head.lineHeight}px ${font}; color: var(--kd-fg2); }
.kd-list { list-style: none; margin: 0; padding: 0; }
.kd-row { display: flex; align-items: center; gap: 12px; min-height: 40px; font: ${body.fontWeight} ${body.fontSize}px/${body.lineHeight}px ${font}; }
.kd-row + .kd-row { border-top: 1px solid var(--kd-sep); }
.kd-name { flex: 1; min-width: 0; }
.kd-keys { display: flex; gap: 4px; transition: opacity ${duration.quick}ms ${cssCurve.out}; }
.kd[data-off="true"] .kd-keys { opacity: .45; }
.kd-key { min-width: 24px; height: 24px; padding: 0 6px; box-sizing: border-box; border-radius: ${radius.tag}px; display: inline-grid; place-items: center;
  font: 500 ${head.fontSize}px/1 ${font}; font-variant-numeric: tabular-nums; background: var(--kd-key); box-shadow: inset 0 0 0 1px var(--kd-sep); color: var(--kd-fg); }
.kd-foot { display: flex; align-items: center; gap: 12px; min-height: 52px; margin-top: 12px; border-top: 1px solid var(--kd-sep);
  font: ${body.fontWeight} ${body.fontSize}px/${body.lineHeight}px ${font}; }
.kd-switch { position: relative; flex: none; width: 51px; height: 31px; border: 0; padding: 0; border-radius: 999px; cursor: pointer; outline: none;
  background: var(--kd-off); transition: background-color ${duration.quick}ms ${cssCurve.out}; }
.kd-switch[aria-checked="true"] { background: var(--kd-on); }
.kd-switch::after { content: ''; position: absolute; top: 2px; inset-inline-start: 2px; width: 27px; height: 27px; border-radius: 999px; background: #fff;
  box-shadow: 0 2px 6px rgba(0,0,0,.2); transition: transform ${duration.fast}ms ${cssCurve.out}; }
.kd-switch[aria-checked="true"]::after { transform: translateX(calc(20px * var(--kd-dir, 1))); }
.kd-switch:focus-visible { box-shadow: 0 0 0 2px var(--kd-bg), 0 0 0 4px var(--kd-focus); }
.kd[dir="rtl"] { --kd-dir: -1; }
.kd[data-rm="true"] .kd-switch::after { transition: none; }
:root[data-reduce-motion] .kd-switch::after { transition: none; }
@media (forced-colors: active) { .kd-card { border: 1px solid CanvasText; } .kd-key { border: 1px solid CanvasText; } .kd-switch { border: 1px solid CanvasText; } }
`;

export function ShortcutsDialog({ layer, reduced, dir }: { layer: Layer; reduced: boolean; dir: "ltr" | "rtl" }) {
  useLanguageUpdates();
  const tabShortcuts = useTabShortcuts();
  const { colors, isDark } = useTheme();
  const on = useLook((s) => s.keyboardShortcuts);
  const ref = useRef<HTMLDialogElement>(null);

  // the platform's modal: shown once mounted (the page behind turns inert), closed before it goes
  // (so focus returns to whatever opened it)
  useLayoutEffect(() => {
    injectCSS("sylo-shortcuts", CSS);
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  }, []);

  const vars = {
    "--kd-fg": colors.text.primary,
    "--kd-fg2": colors.text.secondary,
    "--kd-bg": isDark ? colors.bg.surfaceRaised : colors.bg.surface,
    "--kd-shadow": isDark ? elevation.lift.dark : elevation.lift.light,
    "--kd-scrim": colors.bg.scrim,
    "--kd-sep": colors.separator,
    "--kd-key": colors.bg.sunken,
    "--kd-hover": colors.bg.sunken,
    "--kd-focus": colors.border.focus,
    "--kd-on": colors.accent.solid,
    "--kd-off": colors.bg.muted,
  } as CSSProperties;

  const row = (name: string, keys: string[]) => (
    <li key={name} className="kd-row">
      <span className="kd-name">{name}</span>
      <span className="kd-keys">
        {keys.map((k) => (
          <kbd key={k} className="kd-key">
            {k}
          </kbd>
        ))}
      </span>
    </li>
  );

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the click is only for the dimmed page around the card; Esc closes it through onCancel
    <dialog
      ref={ref}
      className="kd"
      dir={dir}
      style={vars}
      data-state={layer.state}
      data-rm={reduced}
      data-off={!on}
      aria-labelledby="kd-title"
      // Esc: our exit instead of the platform's cut
      onCancel={(e) => {
        e.preventDefault();
        layer.close();
      }}
      // a click on the dimmed page around the card closes it
      onClick={(e) => {
        if (e.target === e.currentTarget) layer.close();
      }}
    >
      <div className="kd-card">
        <h2 id="kd-title" className="kd-title">
          <Trans>Keyboard shortcuts</Trans>
        </h2>
        <button type="button" className="kd-x" aria-label={t`Close`} onClick={layer.close}>
          <Icon d={ICON.close} size={20} />
        </button>
        <div className="kd-group" aria-hidden>
          <Trans>Tabs</Trans>
        </div>
        <ul className="kd-list" aria-label={t`Tabs`}>
          {tabShortcuts.map((tab) => row(tab.label, keysOf(tab.key)))}
        </ul>
        <div className="kd-group" aria-hidden>
          <Trans>Anywhere</Trans>
        </div>
        <ul className="kd-list" aria-label={t`Anywhere`}>
          {row(t`Search in Chat and Sylo Code`, keysOf(SHORTCUTS.search.key))}
          {row(SHORTCUTS.shortcuts.label, keysOf(SHORTCUTS.shortcuts.key))}
          {row(SHORTCUTS.settings.label, keysOf(SHORTCUTS.settings.key))}
          {DESKTOP ? row(SHORTCUTS.sidebar.label, keysOf(SHORTCUTS.sidebar.key)) : null}
          {row(t`Close what’s open`, ["Esc"])}
        </ul>
        <div className="kd-foot">
          <span id="kd-use" className="kd-name">
            <Trans>Use keyboard shortcuts</Trans>
          </span>
          <button
            type="button"
            role="switch"
            className="kd-switch"
            aria-checked={on}
            aria-labelledby="kd-use"
            onClick={() => useLook.getState().set({ keyboardShortcuts: !on })}
          />
        </div>
      </div>
    </dialog>
  );
}
