/**
 * Background tasks over the page, as the website's chats come up while the main chat stands beside a page (nav/chat-beside.ts): a panel from the rail's edge
 * over the chat column and the page, gone with a press anywhere else, Esc, its ✕ or a pick. Used there only while a third panel at the window's right would
 * crush the page between them (`tasksFlyout`); a window wide enough keeps the side panel.
 *
 *   ┌────┬──────────────────┬───────────────────────────┐
 *   │rail│ Background tasks │ (the page, dimmed: a      │
 *   │    │ RUNNING · 2      │  press here puts it away) │
 *   └────┴──────────────────┴───────────────────────────┘
 */
import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { type ReactNode, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeInLeft, FadeOut, FadeOutLeft } from "react-native-reanimated";
import { ease, FloatScope, ms, useReducedMotion, useTheme } from "@/design";
import type { ThingsSource } from "@/features/things/shape";
import type { Thing } from "@/features/things/types";
import { useLanguageUpdates } from "@/i18n/updates";
import { OVER_PAGE_W } from "@/nav/chat-beside";
import { desk } from "@/nav/sylonav/desk";
import { focusWhenReady } from "@/nav/sylonav/focus-ready";
import { holdInert } from "@/nav/sylonav/inert";
import { MAIN_ID } from "@/nav/sylonav/target";
import { TITLE_ROW_H, useTitleRow } from "@/nav/title-row";
import { Backdrop, GlassIconButton, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import type { SheetThings } from "./sheet-things";
import { TaskList } from "./TasksPanel";
import { taskHref } from "./task";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as nav/TitleRow.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

/**
 * Where it is drawn: one fixed layer over the window that stays on the page, taking no pointer itself. Reanimated plays a web exit by cloning the view into
 * its offset parent; portalled straight onto the body as fixed views, they had none, so the flyout never played its exit. Inside this host, it has one.
 */
let host: HTMLElement | null = null;
function flyoutHost(): HTMLElement {
  if (host === null || !host.isConnected) {
    host = document.createElement("div");
    host.dataset.tasksFlyoutHost = "";
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:60;";
    document.body.appendChild(host);
  }
  return host;
}

/** Its width: the chats' over the page too (nav/chat-beside.ts), so flipping between the two never jumps. */
const FLYOUT_W = OVER_PAGE_W;

type FlyoutProps = { tasks: SheetThings; source: ThingsSource; now: number; onClose: () => void };

/** A layer over the page: on the sky it takes a floating layer's solid ground and words (design/theme.tsx `FloatScope`), not the page's glass. */
export function TasksFlyout(props: FlyoutProps) {
  return (
    <FloatScope>
      <Flyout {...props} />
    </FloatScope>
  );
}

function Flyout({ tasks, source, now, onClose }: FlyoutProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  useEscape(true, onClose);
  // a modal flyout, as the chats panel is (features/sidechats/SideDrawer.web.tsx): the page behind is out of reach while it is open, focus goes into it,
  // and back to what opened it when it closes. The circle that opened it steps aside while it is open and comes back as it closes, so focus goes to
  // that circle (or the title row's button) once it is drawn again, else to the page
  useEffect(() => {
    const main = document.getElementById(MAIN_ID);
    const release = main ? holdInert(main) : null;
    const stopFocus = focusWhenReady(
      () => {
        const panel = document.querySelector<HTMLElement>('[data-testid="tasks-flyout"]');
        panel?.querySelector<HTMLElement>("button, [href], input")?.focus({ preventScroll: true });
        return !!panel?.contains(document.activeElement);
      },
      (cb) => {
        const id = requestAnimationFrame(cb);
        return () => cancelAnimationFrame(id);
      },
    );
    return () => {
      stopFocus();
      // inert first: an inert element can't take focus
      release?.();
      requestAnimationFrame(() => {
        const back = document.querySelector<HTMLElement>('[data-testid="title-row-tasks"], [data-testid="helpers-button"]');
        (back ?? main)?.focus({ preventScroll: true });
      });
    };
  }, []);
  const none = tasks.running.length === 0 && tasks.doneToday.length === 0;
  const open = (thing: Thing) => {
    onClose();
    router.push(taskHref(thing.id));
  };
  const start = desk.rail;
  // the Mac window's title row stays the window's (its ▯ and its drag): the flyout and its scrim start under it
  const top = useTitleRow() ? TITLE_ROW_H : 0;
  // over the window, not inside the chat column it is opened from: react-native-web makes every view a stacking layer, and the page beside the column would draw over it
  return createPortal(
    <>
      <Animated.View
        entering={FadeIn.duration(ms(160)).easing(ease.out)}
        exiting={FadeOut.duration(ms(120)).easing(ease.out)}
        style={[styles.backdrop, { start: start + FLYOUT_W, top }]}
      >
        <Backdrop color={colors.bg.scrim} onPress={onClose} />
      </Animated.View>
      <Animated.View
        entering={reduced ? FadeIn.duration(ms(160)).easing(ease.out) : FadeInLeft.duration(ms(220)).easing(ease.drawer)}
        exiting={reduced ? FadeOut.duration(ms(120)).easing(ease.out) : FadeOutLeft.duration(ms(160)).easing(ease.out)}
        role="dialog"
        aria-label={t`Background tasks`}
        aria-modal
        // its Escape comes through the app's stack (useEscape above): not a react-native-web Modal, though it is portalled out of the root
        {...({ dataSet: { escapeLayer: "" } } as object)}
        style={[styles.panel, { start, top, width: FLYOUT_W, backgroundColor: colors.bg.surface, boxShadow: elevation.lift, borderColor: colors.separator }]}
        testID="tasks-flyout"
      >
        <View style={styles.head}>
          <View style={styles.titles}>
            <Text variant="title.3" accessibilityRole="header">
              {t`Background tasks`}
            </Text>
            <Text variant="subheadline" color="tertiary" style={styles.sub}>
              {none ? t`Nothing in the background right now` : t`What I’m working on in this chat`}
            </Text>
          </View>
          <GlassIconButton symbol="xmark" fallback="close" label={t`Close`} onPress={onClose} raised />
        </View>
        <View style={styles.body}>
          <TaskList tasks={tasks} source={source} now={now} onOpen={open} />
        </View>
      </Animated.View>
    </>,
    flyoutHost(),
  );
}

const styles = StyleSheet.create({
  // absolute inside the fixed host (flyoutHost), which takes no pointer: each takes its own
  backdrop: { position: "absolute", top: 0, bottom: 0, end: 0, zIndex: 0, pointerEvents: "auto" },
  panel: {
    position: "absolute",
    top: 0,
    bottom: 0,
    zIndex: 1,
    pointerEvents: "auto",
    paddingTop: 18,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderEndWidth: StyleSheet.hairlineWidth,
  },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12, marginBottom: 14 },
  titles: { flex: 1, minWidth: 0 },
  sub: { marginTop: 2 },
  body: { flex: 1, minHeight: 0, overflow: "scroll" as "hidden" },
});
