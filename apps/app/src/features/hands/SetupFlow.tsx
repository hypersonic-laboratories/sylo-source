/**
 * Setting up Computer use on this Mac: one dialog of up to four short pages, over the tab.
 *
 *   ▬▬ ▬▬ ▭▭ ▭▭                            a progress line, a segment for each page
 *   1  Let Sylo use this Mac               what it is, what your Sylo reads and who receives it; Set up · Not now
 *   2  Full permission                     Accessibility, Full Disk Access, Screen Recording, and the Apps macOS asks about now: each skippable
 *   3  Your files                          any app needs no choice; your files, as information
 *   4  All set on this Mac                 what to try, and where it lives in the menu bar
 *
 * - "Set up" is the one place the page hands the Mac a token before the Mac is linked: the person's own act, after the page that says what
 *   leaves the Mac. The Mac then links to the account it is signed in to, with no question; a Mac that can't link yet answers so, and setup
 *   goes on without it.
 * - Every page shows only what the Mac says (store.ts): a folder appears as chosen once the Mac's own confirmation or picker says so. There is no
 *   page for apps: any app can be used once macOS allows it.
 * - Pages slide in 220 ms (`out`), 16 pt, from the side you're heading to; a fade under Reduce Motion. The heading takes focus on each page.
 * - Only the pages that still have something to do are shown (setup-progress.ts `stepsFor`): a Mac whose permissions are granted and whose setup was
 *   finished once, that lost only its link, gets the link and the last page. The pages are read once, as setup opens.
 * - Two places open it: over Computer use in Settings (`over="settings"`, closing back to that tab), and over the app itself (`over="app"`,
 *   closing back to where the person was): the desktop window's first run opens it there once, and so does the sidebar's This Mac row.
 * - The page the person is on is kept on this Mac (setup-progress.ts), so the quit and reopen macOS forces after Screen Recording or Full Disk
 *   Access comes back to the same page, Continue ready. Open at login is not asked here: it is on, and Computer use in Settings turns it off.
 * - The first page's answer (Set up, or Not now and any other way of closing it there) is kept on this Mac, so the first run never asks again.
 *
 * Dev: `?step=2…5` opens on that page.
 */
import { type Href, Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, ms, useReducedMotion } from "@/design";
import { DIALOG_PAD, SettingsDialog } from "@/features/settings/shell/dialog";
import { useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, Text } from "@/ui";

import { useLoginItem } from "./LoginRow";
import { FULL_KINDS, standing } from "./model";
import { PermissionsStep } from "./PermissionsStep";
import { Note, Progress, sayAnswer, useDevReducedMotion } from "./parts";
import { closing, progressFor, type SetupStep, startAt, stepsFor } from "./setup-progress";
import { answerFirstRun, HANDS_HERE, keepSetupProgress, linkThisMac, say, setupProgress, useHands } from "./store";
import { linkWhyLine, SETUP } from "./words";

const TITLE_ID = "hands-setup-title";
/** A page's slide: quicker than a dialog's rise, slower than a control's settle. */
const SLIDE_MS = 220;

/** Where setup closes back to: Computer use's tab in Settings, or the page under it in the app. */
const CLOSE_TO: Record<"settings" | "app", Href> = { settings: "/settings/computer" as Href, app: "/chat" as Href };

export function SetupFlow({ over = "settings" }: { over?: "settings" | "app" }) {
  const name = useAgentName();
  const reduced = useReducedMotion();
  const params = useLocalSearchParams<{ step?: string }>();
  const state = useHands((s) => s.state);
  const busy = useHands((s) => s.busy);
  // the pages that still have something to do, read as setup opens (a permission granted on its page doesn't take the page away)
  const [steps] = useState<readonly SetupStep[]>(() =>
    stepsFor({
      linked: state?.linked === true,
      permissionsOk: state ? standing("accessibility", state).ok : false,
    }),
  );
  // the page the person left setup on, else the first; in development `?step=` opens a page by hand
  const [at, setAt] = useState(() =>
    __DEV__ && params.step ? Math.min(Math.max(Number(params.step) - 1, 0), steps.length - 1) || 0 : startAt(setupProgress(), steps),
  );
  const [heading, setHeading] = useState<1 | -1>(1);
  const [leaving, setLeaving] = useState(false);
  const closed = useRef(false);
  useDevReducedMotion();
  // the last page says Sylo opens at login only when the Mac says it does now
  useLoginItem();
  const login = useHands((s) => s.login);
  const linkWhy = useHands((s) => s.linkWhy);
  // setup opened on a page it was left on (the row's Continue setup, or macOS's reopen): the person is in it again, so a quit now brings it back
  useEffect(() => {
    if (at > 0) answerFirstRun("setUp");
  }, []);

  // the page's heading takes focus as the page arrives, so a keyboard and a screen reader start at its top
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => document.getElementById(TITLE_ID)?.focus(), 60);
    return () => clearTimeout(t);
  }, [at]);

  if (!HANDS_HERE || state === null) return <Redirect href={(over === "app" ? "/chat" : "/settings") as Href} />;
  if (state === undefined) return null;

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    // closing from the last page is finishing; the first page closed without Set up is the person's Not now, and starts setup over;
    // closing from a page in between is "later" too, with the page kept for the row's Continue setup but nothing to reopen it by itself
    if (closing(steps[at]) === "finished") keepSetupProgress("finished");
    else answerFirstRun("later");
    const go = () => (over === "app" && router.canGoBack() ? router.back() : router.dismissTo(CLOSE_TO[over]));
    if (Platform.OS !== "web") return go();
    // the web: the dialog fades (150 ms), then its route goes
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };
  const go = (to: number) => {
    say("setup", undefined);
    setHeading(to > at ? 1 : -1);
    const next = Math.min(Math.max(to, 0), steps.length - 1);
    keepSetupProgress(progressFor(next, steps));
    setAt(next);
  };

  const step = steps[at];
  const off = busy !== null;

  // Set up: the Mac is handed the session's token once and links to the account it is signed in to, asking nothing. A Mac that can't link
  // answers so, and setup goes on without it.
  const setUp = async () => {
    answerFirstRun("setUp");
    if (state.linked) return go(1);
    const answer = await linkThisMac();
    if (answer && !answer.ok && (answer.code === "busy" || answer.code === "throttled")) return sayAnswer("setup:link", answer);
    go(1);
  };

  const title = step === "intro" ? SETUP.intro.title(name) : step === "permissions" ? SETUP.permissions.title(name) : SETUP.done.title;
  const lede =
    step === "intro"
      ? SETUP.intro.lede()
      : step === "permissions"
        ? SETUP.permissions.lede(FULL_KINDS.every((kind) => standing(kind, state).ok))
        : state.linked
          ? SETUP.done.linked(login === true)
          : linkWhy !== null
            ? linkWhyLine(linkWhy)
            : SETUP.done.unlinked(name);

  const enter = reduced ? ENTER_FADE : heading === 1 ? ENTER_FROM_END : ENTER_FROM_START;

  return (
    <SettingsDialog
      label={SETUP.intro.title(name)}
      leaving={leaving}
      onDismiss={close}
      maxWidth={560}
      scroll={false}
      glide
      headerInBar
      header={
        // on the close's own row, so the X is level with the progress line and nothing sits empty above the title
        <View style={styles.top}>
          <Progress at={at + 1} of={steps.length} label={SETUP.step(at + 1, steps.length)} />
        </View>
      }
    >
      {/* a page of its own each time, so it opens at its top; the progress line and the buttons stay put while a long page scrolls */}
      <ScrollView key={step} style={styles.shrink} contentContainerStyle={styles.body} alwaysBounceVertical={false}>
        <Animated.View style={[styles.page, step === "permissions" ? styles.same : null, enter]}>
          <View style={styles.head}>
            <Text
              variant="title.1"
              accessibilityRole="header"
              nativeID={TITLE_ID}
              {...(Platform.OS === "web" ? ({ tabIndex: -1 } as object) : null)}
              style={styles.title}
            >
              {title}
            </Text>
            {lede ? (
              <Text variant="body" color="secondary">
                {lastWordsTogether(lede)}
              </Text>
            ) : null}
          </View>

          {step === "intro" ? <Note at="setup:link" inset={false} /> : null}
          {step === "permissions" ? <PermissionsStep state={state} /> : null}
        </Animated.View>
      </ScrollView>

      <View style={styles.foot}>
        {at === 0 && step !== "done" ? (
          <Button variant="ghost" label={SETUP.intro.later} onPress={close} haptic={null} block={false} />
        ) : step === "done" ? (
          <View />
        ) : (
          <Button variant="ghost" label={SETUP.back} onPress={() => go(at - 1)} disabled={off} haptic={null} block={false} />
        )}
        {step === "intro" ? (
          <Button label={SETUP.intro.go} onPress={() => void setUp()} loading={busy === "link"} disabled={off} block={false} style={styles.primary} />
        ) : step === "done" ? (
          <Button label={SETUP.done.close} onPress={close} block={false} style={styles.primary} />
        ) : (
          <Button label={SETUP.next} onPress={() => go(at + 1)} disabled={off} block={false} style={styles.primary} />
        )}
      </View>
    </SettingsDialog>
  );
}

const ENTER_FROM_END = {
  animationName: { from: { opacity: 0, transform: [{ translateX: 16 }] }, to: { opacity: 1, transform: [{ translateX: 0 }] } },
  animationDuration: SLIDE_MS,
  animationTimingFunction: cssEase.out,
} as const;
const ENTER_FROM_START = {
  animationName: { from: { opacity: 0, transform: [{ translateX: -16 }] }, to: { opacity: 1, transform: [{ translateX: 0 }] } },
  animationDuration: SLIDE_MS,
  animationTimingFunction: cssEase.out,
} as const;
const ENTER_FADE = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.crossfade,
  animationTimingFunction: cssEase.out,
} as const;

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  top: { paddingLeft: DIALOG_PAD - 24, paddingRight: 12 },
  body: { paddingHorizontal: DIALOG_PAD, paddingTop: 4, paddingBottom: 12 },
  page: { gap: 16 },
  // the permissions page keeps its height from one state to the next; the others are as tall as their words, and the card follows them
  same: { minHeight: 268 },
  head: { gap: 8 },
  // the heading takes focus to be read, not to show a ring: nothing can be done with it
  title: Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {},
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: DIALOG_PAD,
    paddingTop: 12,
    paddingBottom: DIALOG_PAD,
  },
  primary: { minWidth: 132 },
});
