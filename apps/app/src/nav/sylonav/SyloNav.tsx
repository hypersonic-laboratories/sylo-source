/**
 * SyloNav (Android, and iOS on an iPad or below 26): the app shell's one floating bar, in every app. Web: SyloNav.web.tsx (CSS). An iPhone on iOS 26+
 * draws UIKit's own tab bar instead (nav/NativeShell.ios.tsx, nav/native-tabs.ts).
 *
 *   [accessory pill ·································· ]   ← presence (only for Undo, Needs you, Working, News, Sealed, Offline; never on Chat)
 *   [ Chat · Ideas · Feed · Tasks · Drive  │  Remote ]  ← the docked apps, the slot's app. Apps only: no ☰ here
 *
 * DESIGN INTENT
 *  1. One bar for every app, and it holds apps only. The sidebar (side chats, the whole app list, Settings) opens from the top left of every page: Main
 *     chat's header, a tab's header row (nav/TabHeader.tsx), an app's own top. The docked apps are the record's (a long press in the sidebar's list, or
 *     Manage apps; the same on every device), then a divider and the app you opened last that is not docked. No x on the bar: a long press on an icon
 *     opens a small menu (nav/dock.ts): Unpin on a docked app, Pin and Close on the slot's. The same actions are the icon's accessibility actions.
 *     There is no shared top header: each app draws its own top.
 *  2. The bar steps aside while a keyboard is up (nav/keyboard-up.ts) and returns when it goes; the composer rides the keyboard.
 *  3. A press switches the app when the finger lifts (a long press is a menu, never a switch), the tinted lens (accent.subtle + its own rim, not a second
 *     glass layer) and the filled glyph change in the one commit, and nothing animates. The lens is the selected app's own background.
 *  4. Material by tier (material.ts): FROST blur of the live app content on Android 12+, GLASS (a lighter frost bent by the AGSL edge lens, sylo-glass) on
 *     13+, Liquid Glass on iOS 26+, TONAL below and under Reduce Transparency, High contrast, Battery Saver, Remove animations. Glyphs are Sylo's own
 *     (sylo-nav.ts), outline → solid; idle glyphs are text.primary (4.5:1 on any backdrop). Siblings, never nested glass.
 *  5. Accessibility: ONE tablist holding every app (TalkBack and VoiceOver count them), double-tap = `activate`, each "Chat, tab, selected" with the badge
 *     in words; ≥ 44 pt targets. RTL: the row mirrors with the layout direction.
 *
 * Composition: dock(abs, bottom) > column(maxRow) > AccessoryPill · row[ capsule(NavGlass > items[ Item > lens · AppGlyph · NavBadge ] · divider · Item) ]
 */

import { t } from "@lingui/core/macro";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { haptic, nav, navMaterial, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAccessoryShown } from "@/nav/accessory/store";
import { useBarYielded } from "@/nav/bar-yield";
import type { BarAction } from "@/nav/dock";
import { barActionLabel } from "@/nav/dock";
import { useKeyboardUp } from "@/nav/keyboard-up";
import { spokenTab } from "@/nav/tab-badge";
import type { AppId } from "@/nav/tabs";
import { Toast, toastOver } from "@/ui/Toast";
import { AccessoryPill } from "./AccessoryPill";
import { AppGlyph } from "./AppGlyph";
import { BarMenu } from "./BarMenu";
import { useNavBottom, useNavInset } from "./gesture-inset";
import { capsuleMax, DIVIDER_W } from "./layout";
import { type NavTier, useNavTier } from "./material";
import { barMenuItems } from "./menuItems";
import { NavGlass } from "./NavGlass";
import { NavBadge } from "./NavGlyph";
import { type BarEntry, useBar } from "./useBar";

const LENS_H = nav.bar - nav.pad * 2;
/** The long press that opens an icon's menu (ms): the system's, a touch past a tap. */
const HOLD = 350;

/** `start` and `end`: what the page leaves at its edges (the web's sidebar and side panels); a phone has none. */
export function SyloNav({ tab }: { tab: AppId | null; start?: number; end?: number }) {
  const bottom = useNavBottom();
  const inset = useNavInset();
  const tier = useNavTier();
  const keyboard = useKeyboardUp();
  const yielded = useBarYielded();
  const bar = useBar(tab);
  // not on Chat, and not while nothing is happening (the pill is for Undo, Needs you, Working, News, Sealed and Offline)
  const active = useAccessoryShown();
  const front = bar.entries.find((e) => e.selected);
  const accessory = active && front !== undefined && front.spec.accessory;
  // the keyboard has the screen: the bar is not drawn (it returns with the keyboard going)
  // an app with its own bottom navigation is on show (./../bar-yield.ts): no bar of ours over it
  if (keyboard || yielded) return null;
  const slot = bar.entries.length > bar.dockedCount;
  return (
    <>
      <View pointerEvents="box-none" style={[styles.dock, { bottom: bottom }]}>
        <View pointerEvents="box-none" style={styles.column}>
          <AccessoryPill tier={tier} visible={accessory} style={styles.accessory} />
          <View pointerEvents="box-none" style={[styles.row, { maxWidth: capsuleMax(bar.entries.length, slot) }]}>
            <Capsule tier={tier} bar={bar} />
          </View>
        </View>
      </View>
      {/* what a menu action did that the bar does not show (a full dock giving a place up), above the bar */}
      <Toast message={bar.note} onDone={bar.clearNote} bottom={toastOver(inset(accessory))} />
    </>
  );
}

// ───────────────────────────────────────── the capsule: the docked apps, a divider, the slot's app; the lens on the one in front

function Capsule({ tier, bar }: { tier: NavTier; bar: ReturnType<typeof useBar> }) {
  const { isDark, colors } = useTheme();
  const i = isDark ? 1 : 0;
  const [menu, setMenu] = useState<{ entry: BarEntry; frame: { x: number; y: number; width: number; height: number } } | null>(null);
  const lens = { backgroundColor: navMaterial.indicator[i], boxShadow: navMaterial.indicatorRim[i] };
  return (
    <View style={styles.capsuleHit}>
      <NavGlass tier={tier} radius={nav.bar / 2} style={styles.capsule}>
        <View style={styles.items} accessibilityRole="tablist">
          {bar.entries.map((entry, index) => (
            <View key={entry.id} style={[styles.slotFill, index === bar.dockedCount && styles.afterDivider]}>
              {index === bar.dockedCount ? <View pointerEvents="none" style={[styles.divider, { backgroundColor: colors.separator }]} /> : null}
              <Item
                entry={entry}
                lens={lens}
                onActivate={() => bar.go(entry.id)}
                onRun={(action) => bar.run(entry.id, action)}
                onMenu={(frame) => setMenu({ entry, frame })}
              />
            </View>
          ))}
        </View>
      </NavGlass>
      {menu ? (
        <BarMenu
          anchor={menu.frame}
          label={menu.entry.spec.a11yLabel}
          items={barMenuItems(menu.entry.actions, menu.entry.spec.label, (action) => bar.run(menu.entry.id, action))}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </View>
  );
}

function Item({
  entry,
  lens,
  onActivate,
  onRun,
  onMenu,
}: {
  entry: BarEntry;
  lens: { backgroundColor: string; boxShadow: string };
  onActivate: () => void;
  onRun: (action: BarAction) => void;
  onMenu: (frame: { x: number; y: number; width: number; height: number }) => void;
}) {
  useLanguageUpdates();
  const { spec, selected, actions, badge } = entry;
  const ref = useRef<View>(null);
  const spoken = spokenTab(spec.a11yLabel, spec.badge, badge);
  const menu = actions.length > 0;
  return (
    <Pressable
      ref={ref}
      style={styles.item}
      accessibilityRole="tab"
      accessibilityLabel={spoken}
      accessibilityHint={menu ? t`Press and hold for options` : undefined}
      accessibilityState={{ selected }}
      accessibilityActions={[{ name: "activate" }, ...actions.map((action) => ({ name: action, label: barActionLabel(action, spec.label) }))]}
      onAccessibilityAction={(e) => {
        const name = e.nativeEvent.actionName;
        if (name === "activate") onActivate();
        else if (actions.includes(name as BarAction)) onRun(name as BarAction);
      }}
      // the app switches when the finger lifts inside the icon (a slide off it cancels the press), never when it lands
      onPress={onActivate}
      delayLongPress={HOLD}
      onLongPress={
        menu
          ? () => {
              haptic("select");
              ref.current?.measureInWindow((x, y, width, height) => onMenu({ x, y, width, height }));
            }
          : undefined
      }
    >
      {/* the lens: the selected app's own background, drawn in the commit that selects it */}
      {selected ? <View pointerEvents="none" style={[styles.lens, lens]} /> : null}
      <View>
        <AppGlyph id={spec.id} selected={selected} instant />
        {badge !== null ? <NavBadge value={badge} /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", start: 0, end: 0, paddingHorizontal: nav.side, alignItems: "center" },
  column: { width: "100%", maxWidth: nav.maxRow },
  accessory: { marginBottom: nav.accessoryGap },
  // centred: the bar keeps to its apps' width (capsuleMax) in the middle of the row
  row: { flexDirection: "row", alignItems: "center", alignSelf: "center", width: "100%", gap: nav.gap },
  capsuleHit: { flex: 1, height: nav.bar },
  capsule: { flex: 1 },
  lens: { position: "absolute", top: nav.pad, start: 0, end: 0, height: LENS_H, borderRadius: LENS_H / 2, borderCurve: "continuous" },
  items: { flex: 1, flexDirection: "row", paddingHorizontal: nav.pad },
  slotFill: { flex: 1, flexDirection: "row" },
  afterDivider: { marginStart: DIVIDER_W },
  divider: { position: "absolute", start: -DIVIDER_W / 2 - 0.5, top: (nav.bar - 20) / 2, width: 1, height: 20 },
  item: { flex: 1, alignItems: "center", justifyContent: "center" },
});
