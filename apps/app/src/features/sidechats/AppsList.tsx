/**
 * The sidebar's Apps on a phone: every app in one list, Main chat first, the bar's apps over a hairline and the others under it. A long press lifts a row
 * (features/things/Reorder.tsx, as a To Do's), and where it is dropped is where it lives: over the hairline it is on the bottom bar, under it only here.
 * The bar holds what this device's does (nav/dock-room.ts: five on an iPhone, six on Android); a full bar gives up the app whose place was taken.
 *
 *   APPS
 *   ◌ Main chat                          always first: it never lifts
 *   ◌ Ideas  ·  ◌ Feed  ·  ◌ Tasks …     the bottom bar's apps, in its order
 *   ─────
 *   ◌ Mepedia …                          the others; the one you are in is filled
 *   ◌ Hub                                only while the Hub has a route (features/apps/hub.ts)
 *   ＋ Create an app                     opens Chat with the start of a sentence; nothing is sent
 *   Reorder the tabs above with a long press …     until the person has done it once (./apps-hint.ts)
 *
 * - Main chat is an app here, with the marks its own row had (a reply waiting, an approval waiting) and its own press (the main conversation, never
 *   a side chat left open). A wide window's sidebar has no apps list (the rail holds them) and keeps Main chat's own row (./SidebarBody.tsx).
 * - Which apps are not shown at all is Manage apps' (the Hub's own page opens it): this list moves an app between the bar and the sidebar, and orders both.
 * - A screen reader moves a row with its own actions (Move up, Move down); crossing the hairline moves it on or off the bar.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { LayoutAnimationConfig } from "react-native-reanimated";
import { usePodOffered } from "@/apps/registry";
import { announce, useTheme } from "@/design";
import { buildingHref, useBuildingApps } from "@/features/apps/building";
import { HUB_HREF } from "@/features/apps/hub";
import { appLabel } from "@/features/apps/label";
import { Tile } from "@/features/hub/look";
import { openInChat } from "@/features/things/handoff";
import { moveKey } from "@/features/things/order";
import { DragRow, type Reorder, useReorder } from "@/features/things/Reorder";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useActiveLocale } from "@/i18n/updates";
import { type AppId, displacedHint, LOCKED, type Placement, place, samePlacement } from "@/nav/apps";
import { AppGlyph } from "@/nav/sylonav/AppGlyph";
import { appSpec } from "@/nav/tabs";
import { useApps } from "@/nav/use-apps";
import { useSurface } from "@/nav/use-surface";
import { Text } from "@/ui";
import { noteReordered, useAppsHint } from "./apps-hint";
import { dropOf, keysOf, movedKey, RULE } from "./apps-order";
import { ChatRow, openChat, SectionLabel } from "./parts";
import { useSidebarOpen } from "./toggle";

/** What Main chat's row shows, from the chats' own model (./rows.ts): it is the main conversation's row, not only an app's. */
export type MainChat = { selected: boolean; unread: boolean; needsYou: boolean; disabled: boolean };

/** Put the sidebar away and go to an app (the main chat for Chat). */
export function goTab(id: AppId, close: () => void) {
  if (id === "chat") return void openChat(null);
  close();
  router.navigate(appSpec(id).href);
}

export function AppsList({ tab, close, main }: { tab: AppId | null; close: () => void; main: MainChat }) {
  useLanguageUpdates();
  const locale = useActiveLocale();
  const hubHref = HUB_HREF;
  const hubShown = tab === "hub";
  const { colors } = useTheme();
  const { placement, apps, set, ready } = useApps();
  // What a drop and a press read at the time, not what the rows are made from: `set` and `ready` are made again at each step of a connection (the
  // record's sync) and `close` on every draw of the sidebar, and rows made from them were all 30 drawn again each time, with the sidebar shut.
  const now = useRef({ set, ready, close });
  now.current = { set, ready, close };
  // apps your Sylo makes: the row that asks for one is there only where one can be made (the build has them and this account's mode offers them)
  const makesApps = usePodOffered();
  // the apps your Sylo is making now (features/apps/building.ts): rows of their own, not in the order the person keeps
  const building = useBuildingApps();
  const { surface } = useSurface();
  // The hint stays while the sidebar is open: gone the moment the first drop lands, everything under it jumped up as the row settled. It goes the
  // next time the sidebar closes.
  const reordered = useAppsHint((s) => s.reordered);
  const open = useSidebarOpen();
  const [hintGone, setHintGone] = useState(reordered);
  if (reordered && !open && !hintGone) setHintGone(true);
  if (!reordered && hintGone) setHintGone(false);
  const hinted = !hintGone;
  // one list, in the order drawn: the bar's apps (Main chat leads them), the hairline, the sidebar's
  const keys = useMemo(() => keysOf(placement), [placement]);
  const lane = useRef<Reorder["lane"] | null>(null);
  // The rows are drawn again after every drop, moved or not: where the order that lands is not the one the lane showed (a full bar swaps an app out
  // where the lane made room, a drop over Main chat lands second, a drop the record refuses lands nowhere), rows drawn on would start from the
  // travel they had and fly to their places, or keep it for the next lift. A screen reader's move lifts nothing, and its row keeps the reader's
  // focus only while it stays the same row: nothing is drawn again there.
  const [drawn, setDrawn] = useState(0);
  /**
   * The move a drop asks for: whether the app now lives somewhere else (false onto its own place, or before your Sylo's record is in).
   * `lifted` is a drop's: the lane held a row. None of these lines is drawn anywhere, so each is spoken on every platform.
   */
  const send = useCallback(
    (next: readonly string[], lifted = true): boolean => {
      // the lane lets go as the rows are drawn again in the order that landed; the rows stand where the drop left them until then (Reorder.tsx)
      const redraw = () => {
        if (!lifted) return;
        lane.current?.from.set(-1);
        lane.current?.to.set(-1);
        setDrawn((n) => n + 1);
      };
      const settle = (why?: string) => {
        redraw();
        if (why !== undefined) announce(why);
        return false;
      };
      const key = movedKey(keys, next);
      if (key === null) return settle();
      const to = dropOf(next, key);
      const moved = place(apps, placement, key as AppId, to.group, to.at);
      // an app this window had no room to draw on its bar leads the sidebar here and stays docked for a wider window, until the person places it
      // themselves: this is them placing it
      const done: Placement = moved.placement.overflow?.includes(key as AppId)
        ? { ...moved.placement, overflow: moved.placement.overflow.filter((id) => id !== key) }
        : moved.placement;
      if (samePlacement(done, placement) && done.overflow?.length === placement.overflow?.length) return settle();
      if (!now.current.set(done)) return settle(now.current.ready ? undefined : t`Your apps are still loading. Try again in a moment.`);
      noteReordered();
      redraw();
      // a full bar gave an app up for this one: said, since it moved without being touched
      if (moved.displaced !== null) announce(displacedHint(appLabel(moved.displaced), surface));
      return true;
    },
    [keys, apps, placement, surface],
  );
  const reorder = useReorder(keys, send);
  lane.current = reorder.lane;
  // The app a screen reader just moved: where it is now is said once the placement that came back is drawn, since that is the one that is true
  // (a window with less room than the record can put an app somewhere other than where the move aimed).
  const stepped = useRef<AppId | null>(null);
  useEffect(() => {
    const id = stepped.current;
    if (id === null) return;
    stepped.current = null;
    const onBar = placement.tabbar.includes(id);
    const group = onBar ? placement.tabbar : placement.sidebar;
    const at = group.indexOf(id) + 1;
    if (at === 0) return;
    const label = appLabel(id);
    const of = group.length;
    announce(onBar ? t`${label}: on the bottom bar, place ${at} of ${of}` : t`${label}: in the sidebar only, place ${at} of ${of}`);
  }, [placement]);
  const { selected: mainSelected, unread: mainUnread, needsYou: mainNeedsYou, disabled: mainDisabled } = main;
  const separator = colors.separator;
  // The rows are one element, made again only when what they draw changed: the same element is not drawn again, whatever drew this list (the sidebar
  // around it, the record's sync at a connection's step). `locale` is here for the labels, which are read from plain functions.
  const rows = useMemo(() => {
    /** Move up and Move down for a screen reader: the same move a drop makes, and where the app is afterwards, said in the list's own terms. */
    const step = (index: number, by: -1 | 1) => {
      const to = index + by;
      // nothing moves above Main chat, or past the end
      if (to < 1 || to >= keys.length) return undefined;
      return () => {
        const id = keys[index] as AppId;
        if (send(moveKey(keys, index, to), false)) stepped.current = id;
      };
    };

    const row = (id: AppId, index: number) =>
      id === LOCKED ? (
        <ChatRow
          variant="row"
          label={appLabel(id)}
          icon={<AppGlyph id={id} selected={mainSelected} size={24} />}
          selected={mainSelected}
          unread={mainUnread}
          needsYou={mainNeedsYou}
          disabled={mainDisabled}
          testID="sidebar-main-chat"
          hint={t`Your main conversation`}
          onPress={() => openChat(null)}
        />
      ) : (
        <ChatRow
          variant="row"
          label={appLabel(id)}
          icon={<AppGlyph id={id} selected={tab === id} size={24} />}
          selected={tab === id}
          // Main chat keeps the first place: nothing moves above it
          moves={{ up: step(index, -1), down: step(index, 1) }}
          onPress={() => goTab(id, now.current.close)}
        />
      );
    return (
      <View key={drawn}>
        {keys.map((key, index) =>
          key === RULE ? (
            <DragRow key={key} reorder={reorder} index={index} id={key} enabled={false}>
              <View style={[styles.rule, { backgroundColor: separator }]} />
            </DragRow>
          ) : (
            <DragRow key={key} reorder={reorder} index={index} id={key} enabled={key !== LOCKED} float>
              {row(key as AppId, index)}
            </DragRow>
          ),
        )}
      </View>
    );
  }, [keys, reorder, send, tab, mainSelected, mainUnread, mainNeedsYou, mainDisabled, separator, drawn, locale]);
  return (
    <>
      <SectionLabel>{t`Apps`}</SectionLabel>
      {/* the list is simply there when the sidebar opens */}
      <LayoutAnimationConfig skipEntering skipExiting>
        <View collapsable={false} testID="sidebar-apps">
          {rows}
          {hubHref ? (
            <ChatRow
              variant="row"
              label={t`Hub`}
              accent
              selected={hubShown}
              icon={<AppGlyph id="hub" selected={hubShown} size={24} />}
              onPress={() => goTab("hub", close)}
            />
          ) : null}
          {/* an app your Sylo is making is here from the moment it is asked for, under the Hub and above Create an app; it never lifts (it is not an app of
              the person's until it is installed: features/apps/building.ts) */}
          {building.map((app) => (
            <ChatRow
              key={app.runId}
              variant="row"
              label={app.name}
              hint={t`Your Sylo is making it. Opens a page that says how it is going`}
              icon={
                <Tile size={24} kind="app">
                  <Text variant="caption" color="secondary">
                    {app.name.charAt(0).toUpperCase()}
                  </Text>
                </Tile>
              }
              trailing={
                <Text variant="footnote" color="tertiary">
                  {t`Building…`}
                </Text>
              }
              testID="sidebar-building-app"
              onPress={() => {
                close();
                router.navigate(buildingHref(app) as Href);
              }}
            />
          ))}
          {makesApps ? (
            <ChatRow
              variant="row"
              label={t`Create an app`}
              hint={t`Opens Chat with the start of a message. Nothing is sent.`}
              icon={<SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={22} tintColor={colors.text.secondary} />}
              testID="sidebar-create-app"
              onPress={() => {
                close();
                openInChat(t`I want to make an app that `);
              }}
            />
          ) : null}
          {hinted ? (
            <Text variant="footnote" style={[styles.hint, { color: colors.text.tertiary }]} testID="sidebar-apps-hint">
              <Trans>Reorder the tabs above with a long press and rearrange your bottom navigation.</Trans>
            </Text>
          ) : null}
        </View>
      </LayoutAnimationConfig>
    </>
  );
}

const styles = StyleSheet.create({
  // the hairline between the bar's apps and the others: a row of the list, with its own air, so an app can be dropped on either side of it
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 12, marginVertical: 6 },
  hint: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 8 },
});
