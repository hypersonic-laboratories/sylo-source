/**
 * Manage apps: which apps sit in the tab bar and which in the sidebar. A sheet on the phone, a dialog on the web (the app's one detail panel), opened
 * from the pencil in the sidebar's Apps header.
 *
 *   ( ◉  ◌  ◌  ◌  ◌ )                          the tab bar as it will look, live (a phone's; beside the rail there is no bar to preview)
 *   TAB BAR                Main chat stays first
 *   ┌ Main chat             Always first 🔒 ┐
 *   │ Remote                         ⋯  ≡   │   a phone's bar holds five, the rail what its height holds; the rest are in one of the other two groups
 *   └──────────────────────────────────────┘
 *   SIDEBAR                One tap away          Notes · Library …
 *   NOT SHOWN              Hidden from both
 *   Hub                                  Get apps    only while the Hub has a route (./hub.ts)
 *
 * An app is in exactly one group. Its handle drags it to another place of its own group or into another group; a full tab bar (or rail) gives the app
 * under the drop to the sidebar (below the divider) and says so under the preview, in the words of the surface (nav/surface.ts). The ⋯ menu does the same without dragging (Move to tab bar, Move to sidebar,
 * Hide), and Edit opens Main chat with "Edit this app: ". Pure parts: nav/apps.ts (the rules), ./layout.ts (where things sit, where a drop lands).
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useDevSeed } from "@/apps/registry";
import { announce, haptic, ms, radius, tween, useReducedMotion, useTheme } from "@/design";
import { CLOSE_MS } from "@/features/chat/hold-motion";
import { itemHref } from "@/features/installed/model";
import { SettingsDialog, useWellFill } from "@/features/settings/shell/dialog";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/updates";
import { type AppId, GROUPS, type Group, type MenuKey, type Placement, place, samePlacement } from "@/nav/apps";
import { HubMark } from "@/nav/sylonav/AppGlyph";
import { useApps } from "@/nav/use-apps";
import { useDock } from "@/nav/use-dock";
import { useSurface } from "@/nav/use-surface";
import { useSession } from "@/session/session";
import { Button, PressableScale, Text, useSheetClose } from "@/ui";
import { AppMenu, type MenuApp } from "./AppMenu";
import { movedHint } from "./hint";
import { HUB_HREF } from "./hub";
import { appLabel } from "./label";
import { type Drop, dropAt, type Frame, HEAD_H, layoutOf, ROW_H } from "./layout";
import { type DragHandlers, ManageRow } from "./ManageRow";
import { TabBarPreview } from "./TabBarPreview";
import { UninstallSheet } from "./UninstallSheet";
import { useRemoveApp } from "./use-remove-app";

const emptyWord = (group: Group): string => (group === "tabbar" ? "" : t`Drop an app here`);
const waiting = (): string => t`Your apps are still loading. Try again in a moment.`;
const notRemoved = (): string => t`Couldn't remove it. Try again in a moment.`;
const INSTALLED_HREF = "/settings/installed" as Href;
const HINT_MS = 4500;
const SETTLE_MS = 180;

export function ManageApps() {
  useLanguageUpdates();
  const hubHref = HUB_HREF;
  useDevSeed(useLocalSearchParams<{ seed?: string }>().seed);
  // `apps` are the installed apps (the build's tabs and each page app the person added: Remote), never the build's fixed tab list: anything installed moves
  const { placement, apps, set: setPlacement, ready } = useApps();
  const { surface, words } = useSurface();
  const { room } = useDock();
  const layout = useMemo(() => layoutOf(placement), [placement]);
  const reducedMotion = useReducedMotion();
  const [lifted, setLifted] = useState<{ id: AppId; drop: Drop } | null>(null);
  const [menu, setMenu] = useState<{ app: MenuApp; from: RowFrame } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [asked, setAsked] = useState<{ id: string; label: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const chat = useSession((s) => s.chat) as unknown as { appSecrets(app: string): { items: readonly unknown[] } | undefined } | undefined;

  useEffect(() => {
    if (!hint) return;
    announce(hint, { shownIn: "live-region" });
    const timer = setTimeout(() => setHint(null), HINT_MS);
    return () => clearTimeout(timer);
  }, [hint]);

  // the app's one way out of a sheet (ui/useSheetClose): once only (a second press while it fades popped the page under it too), the dialog fades on
  // every platform, and what comes next (a push) waits for the back to land rather than reading the stack from before it
  const { leaving, close } = useSheetClose("/chat" as Href);

  const commit = useCallback(
    (next: Placement, displaced: AppId | null) => {
      if (samePlacement(next, placement)) return;
      // before your Sylo's record has come in, a change is not taken: the rows settle back and the line under the preview says why
      if (!setPlacement(next)) {
        if (!ready) setHint(waiting());
        return;
      }
      haptic("commit");
      const line = movedHint(displaced === null ? null : appLabel(displaced), surface);
      if (line !== null) setHint(line);
    },
    [placement, setPlacement, ready, surface],
  );

  const centre = (id: AppId, dy: number) => (layout.row[id] ?? 0) + ROW_H / 2 + dy;
  const drag = useMemo<DragHandlers>(
    () => ({
      onLift: (id) => setLifted({ id, drop: dropAt(apps, placement, layout, id, centre(id, 0)) }),
      onDrag: (id, dy) => {
        const drop = dropAt(apps, placement, layout, id, centre(id, dy));
        // the screen redraws only when the place under the finger changes
        setLifted((now) => (now && now.drop.group === drop.group && now.drop.at === drop.at && now.drop.displaced === drop.displaced ? now : { id, drop }));
      },
      onDrop: (id, dy, cancelled) => {
        setLifted(null);
        if (cancelled) return;
        const drop = dropAt(apps, placement, layout, id, centre(id, dy));
        commit(drop.placement, drop.displaced);
      },
    }),
    [apps, placement, layout, commit],
  );

  const move = useCallback(
    (id: AppId, key: MenuKey) => {
      const to: Partial<Record<MenuKey, Group>> = { toTabbar: "tabbar", toSidebar: "sidebar", toHidden: "hidden" };
      const group = to[key];
      const now = GROUPS.find((g) => placement[g].includes(id));
      if (group) {
        const done = place(apps, placement, id, group);
        commit(done.placement, done.displaced);
      } else if ((key === "moveUp" || key === "moveDown") && now) {
        const at = placement[now].indexOf(id);
        commit(place(apps, placement, id, now, key === "moveUp" ? at - 1 : at + 1).placement, null);
      } else if (key === "edit") close(() => openInChat(t`Edit this app: `));
      else if (key === "details") close(() => router.push(`/apps/${id}?view=details` as Href));
      else if (key === "keys") close(() => router.push(`/apps/${id}?view=details&keys=1` as Href));
      else if (key === "uninstall") setAsked({ id, label: appLabel(id) });
    },
    [apps, placement, commit, close],
  );

  // an installed app's own page, or the page of one that comes with Sylo; the dialog leaves first
  const open = useCallback((id: AppId) => close(() => router.push(itemHref({ kind: "app", id, origin: id.startsWith("a-") ? "pod" : "builtin" }))), [close]);

  // The confirmed removal: a pod app is taken out by the bundles store and then out of the record; an addable app (Remote) only out of the record.
  const remove = useRemoveApp();
  const uninstall = useCallback(async () => {
    if (asked === null) return;
    setRemoving(true);
    const result = await remove(asked.id);
    setRemoving(false);
    setAsked(null);
    if (result === "done") haptic("commit");
    else setHint(result === "failed" ? notRemoved() : waiting());
  }, [asked, remove]);

  // the menu shrinks away before a move is made, so its exit is seen and the rows do not jump as it goes
  const pick = useCallback(
    (key: MenuKey, id: AppId) => {
      setTimeout(() => move(id, key), reducedMotion ? 0 : ms(CLOSE_MS));
    },
    [move, reducedMotion],
  );

  const openMenu = useCallback(
    (id: AppId, from: RowFrame) => {
      const group = GROUPS.find((g) => placement[g].includes(id));
      const keys = chat?.appSecrets(id.replace(/^a-/u, ""))?.items.length;
      if (group) {
        setMenu({
          app: {
            id,
            label: appLabel(id),
            group,
            index: placement[group].indexOf(id),
            count: placement[group].length,
            ...(keys === undefined || keys === 0 ? {} : { keys: true }),
          },
          from,
        });
      }
    },
    [placement, chat],
  );

  const overlay = lifted?.drop ?? null;
  const labels = placement.tabbar.map(appLabel).join(", ");
  return (
    <SettingsDialog label={t`Manage apps`} leaving={leaving} onDismiss={() => close()} header={<Header onDone={() => close()} />}>
      <TabBarPreview ids={placement.tabbar} labels={labels} surface={surface} hint={hint ?? (ready ? null : waiting())} />
      <View style={{ height: layout.height }} testID="manage-list">
        {GROUPS.map((g) => (
          <Section
            key={g}
            group={g}
            card={layout.card[g]}
            title={words.group[g].title}
            caption={g === "tabbar" ? words.dockCaption(room) : words.group[g].caption}
            target={overlay?.group === g}
            empty={placement[g].every((id) => id === lifted?.id)}
          />
        ))}
        {GROUPS.flatMap((g) =>
          placement[g].map((id, i) => (
            <ManageRow
              key={id}
              id={id}
              label={appLabel(id)}
              group={g}
              y={layout.row[id] ?? 0}
              index={i}
              count={placement[g].length}
              dim={overlay?.displaced === id}
              drag={drag}
              onMenu={openMenu}
              onPick={move}
              onOpen={open}
            />
          )),
        )}
        {overlay?.line != null ? <Insertion y={overlay.line} /> : null}
      </View>
      <View style={styles.more}>
        {hubHref ? <GetApps onPress={() => close(() => router.push(hubHref))} /> : null}
        <InstalledLink onPress={() => close(() => router.push(INSTALLED_HREF))} />
      </View>
      <UninstallSheet app={asked} busy={removing} onConfirm={uninstall} onCancel={() => setAsked(null)} />
      <AppMenu app={menu?.app ?? null} words={words} from={menu?.from ?? null} onPick={(key, app) => pick(key, app.id)} onClose={() => setMenu(null)} />
    </SettingsDialog>
  );
}

function Header({ onDone }: { onDone: () => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.header}>
      <Text variant="title.1" accessibilityRole="header" style={styles.title}>
        {t`Manage apps`}
      </Text>
      <Button label={t`Done`} variant="secondary" size="card" block={false} onPress={onDone} testID="manage-done" />
    </View>
  );
}

/** One group: its heading and caption, and the card the rows sit on. A drag over it lights its edge; an empty one says where to drop. */
function Section({
  group,
  card,
  title,
  caption,
  target,
  empty,
}: {
  group: Group;
  card: Frame;
  title: string;
  caption: string;
  target: boolean;
  empty: boolean;
}) {
  const { colors } = useTheme();
  const well = useWellFill();
  const reduced = useReducedMotion();
  const top = useSharedValue(card.top);
  const height = useSharedValue(card.height);
  useLayoutEffect(() => {
    top.set(withTiming(card.top, tween(reduced ? 1 : SETTLE_MS)));
    height.set(withTiming(card.height, tween(reduced ? 1 : SETTLE_MS)));
  }, [card.top, card.height, top, height, reduced]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: top.get() }], height: height.get() }));
  const headStyle = useAnimatedStyle(() => ({ transform: [{ translateY: top.get() - HEAD_H }] }));
  return (
    <>
      <Animated.View testID={`manage-head-${group}`} style={[styles.head, headStyle]} pointerEvents="none">
        <Text variant="footnote" accessibilityRole="header" style={[styles.headText, styles.headTitle, { color: colors.text.tertiary }]}>
          {title}
        </Text>
        <Text variant="footnote" numberOfLines={2} style={[styles.headCaption, { color: colors.text.tertiary }]}>
          {caption}
        </Text>
      </Animated.View>
      <Animated.View
        testID={`manage-card-${group}`}
        pointerEvents="none"
        style={[styles.card, style, { backgroundColor: well, boxShadow: target ? `inset 0 0 0 2px ${colors.accent.solid}` : "none" }]}
      >
        {empty ? (
          <View style={[styles.empty, { borderColor: colors.border.strong }]}>
            <Text variant="subheadline" style={{ color: colors.text.tertiary }}>
              {emptyWord(group)}
            </Text>
          </View>
        ) : null}
      </Animated.View>
    </>
  );
}

/** Where the dragged row will land inside its group. */
function Insertion({ y }: { y: number }) {
  const { colors } = useTheme();
  return <View pointerEvents="none" testID="manage-insertion" style={[styles.line, { top: y - 1.5, backgroundColor: colors.accent.solid }]} />;
}

/** "Hub", with "Get apps" beside it: the Hub's way in, last in the list. Drawn only while the Hub has a route (./hub.ts). */
function GetApps({ onPress }: { onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const well = useWellFill();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t`Hub, get apps`}
      testID="manage-get-apps"
      style={[styles.get, { backgroundColor: well }]}
    >
      <HubMark selected={false} size={22} color={colors.accent.text} />
      <View style={styles.getLabel}>
        <Text variant="body" style={{ color: colors.accent.text }}>
          {t`Hub`}
        </Text>
      </View>
      <Text variant="subheadline" style={{ color: colors.text.tertiary }}>
        {t`Get apps`}
      </Text>
      <SymbolView
        name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
        size={14}
        weight="semibold"
        tintColor={colors.text.tertiary}
      />
    </PressableScale>
  );
}

/** "Apps, skills & souls": the page in Settings that lists everything installed, with where each came from and what it may do. */
function InstalledLink({ onPress }: { onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const well = useWellFill();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t`Apps, skills and souls`}
      testID="manage-installed"
      style={[styles.get, { backgroundColor: well }]}
    >
      <SymbolView name={{ ios: "square.stack.3d.up", android: "inventory_2", web: "inventory_2" }} size={22} tintColor={colors.text.secondary} />
      <Text variant="body" style={[styles.getLabel, { color: colors.text.primary }]}>
        {t`Apps, skills & souls`}
      </Text>
      <SymbolView
        name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
        size={14}
        weight="semibold"
        tintColor={colors.text.tertiary}
      />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  more: { gap: 10, marginTop: 20 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  title: { flexShrink: 1 },
  head: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    height: HEAD_H,
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    paddingBottom: 6,
    paddingHorizontal: 4,
  },
  // long words (Spanish, Korean) wrap inside the heading's two lines and never run into each other
  headTitle: { flexShrink: 1 },
  headCaption: { flexShrink: 1, textAlign: "right", marginStart: 12 },
  headText: { fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase" },
  card: { position: "absolute", top: 0, start: 0, end: 0, borderRadius: 14, borderCurve: "continuous" },
  empty: { flex: 1, margin: 6, borderRadius: 10, borderWidth: 1, borderStyle: "dashed", alignItems: "center", justifyContent: "center" },
  line: { position: "absolute", start: 12, end: 12, height: 3, borderRadius: radius.full },
  get: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: ROW_H, paddingHorizontal: 14, borderRadius: 14, borderCurve: "continuous" },
  getLabel: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 },
});
