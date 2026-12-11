/**
 * The rail's menu, at its foot where your Sylo's face was: a button that opens a small menu
 * beside it, rising from its bottom.
 *
 *   ( = )  →  ┌ ☺ Your Sylo                 ┐
 *             │ ─────────────────────────── │
 *             │ ⌨ Keyboard shortcuts     ⌘/ │
 *             │ 🐞 Report an issue           │   opens with a screenshot of the app as it was (features/settings/report-capture.web.ts)
 *             │ ? Help                      │
 *             │ ─────────────────────────── │
 *             └ ⚙ Settings               ⌘, ┘
 *
 * Settings lives here for good on the web and the desktop window, so the sidebar's foot keeps Search alone (features/sidechats/SidebarBody.tsx).
 * Two lines, not three: the rail's ☰ at its top is the sidebar's. The chords show only while keyboard shortcuts are on (Look). Naked as the
 * foot's other buttons, and it moves on hover as every rail icon does (`playFoot`): its lines part and slide past each other.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useRef, useState } from "react";
import { nav, useReducedMotion, useTheme } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { takeShot } from "@/features/settings/support";
import { openYourSylo } from "@/features/sylo/open";
import { useLanguageUpdates } from "@/i18n/updates";
import { chord, SHORTCUTS } from "@/nav/shortcuts";
import { useLook } from "@/state/look";
import { BarMenu, type BarMenuItem } from "./BarMenu";
import { MENU_PLAY, playFoot } from "./foot-play.web";
import { askShortcuts } from "./shortcuts-ask";

type Frame = { x: number; y: number; width: number; height: number };

const ICON = {
  sylo: { ios: "face.smiling", android: "mood", web: "mood" },
  keys: { ios: "keyboard", android: "keyboard", web: "keyboard" },
  report: { ios: "ladybug", android: "bug_report", web: "bug_report" },
  help: { ios: "questionmark.circle", android: "help", web: "help" },
  settings: { ios: "gearshape", android: "settings", web: "settings" },
} as const satisfies Record<string, BarMenuItem["icon"]>;

/** The menu's rows: what each does, in the order they show. */
export function railMenuItems(o: { shortcuts: boolean; canvas: string }): BarMenuItem[] {
  return [
    { key: "sylo", label: t`Your Sylo`, icon: ICON.sylo, onPress: () => openYourSylo() },
    {
      key: "shortcuts",
      label: SHORTCUTS.shortcuts.label,
      icon: ICON.keys,
      shortcut: o.shortcuts ? chord(SHORTCUTS.shortcuts.key) : undefined,
      divider: true,
      onPress: askShortcuts,
    },
    {
      key: "report",
      label: t`Report an issue`,
      icon: ICON.report,
      onPress: () => {
        // the picture is of the page as it is now, never the dialog opening over it (report-capture leaves dialogs out)
        void takeShot(o.canvas);
        openSettingsPage("report");
      },
    },
    { key: "help", label: t`Help`, icon: ICON.help, onPress: () => openSettingsPage("help") },
    {
      key: "settings",
      label: SHORTCUTS.settings.label,
      icon: ICON.settings,
      shortcut: o.shortcuts ? chord(SHORTCUTS.settings.key) : undefined,
      divider: true,
      onPress: () => router.push("/settings" as Href),
    },
  ];
}

export function RailMenu() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<Frame | null>(null);
  const toggle = () => {
    if (at) return setAt(null);
    const r = button.current?.getBoundingClientRect();
    if (r) setAt({ x: r.left, y: r.top, width: r.width, height: r.height });
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="sr-more"
        aria-label={t`Menu`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-tip={t`Menu`}
        onClick={toggle}
        onPointerEnter={(e) => playFoot(e.currentTarget, MENU_PLAY, reduced, e.pointerType)}
      >
        <svg viewBox="0 0 24 24" width={nav.icon} height={nav.icon} aria-hidden fill="none" overflow="visible">
          <path className="rm-top" d="M6 9.25h12" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" />
          <path className="rm-bot" d="M6 14.75h12" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" />
        </svg>
      </button>
      {at ? (
        <BarMenu
          beside
          anchor={at}
          label={t`Menu`}
          items={railMenuItems({ shortcuts, canvas: colors.bg.canvas })}
          onClose={() => {
            setAt(null);
            button.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}
