/**
 * This computer, in the desktop app: on a Mac, macOS's permissions on one page (Computer use's own step, features/hands), which holding your
 * Sylo doesn't need, so it can be set up later (a PC asks for none, so its setup starts at Keep it on: route.ts `permissions`); keep it on,
 * with what the computer does once your Sylo lives here (awake on power, back after a restart, still running with the window closed); then
 * your Sylo moves in (host.ts `takeIn`), each step ticked as the computer reports it, then one more until the chat answers it there
 * (ready.ts), and on to the egg. The words name the computer as its window does: "this Mac", "this PC".
 */

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { CHROME_HERE } from "@/features/chrome/here";
import { useChromeLink } from "@/features/chrome/use-chrome";
import { LoginToggle, useLoginItem } from "@/features/hands/LoginRow";
import { PermissionsStep } from "@/features/hands/PermissionsStep";
import { Note, Well } from "@/features/hands/parts";
import { HANDS_HERE, useHands } from "@/features/hands/store";
import { Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { WHERE_CONTEXT } from "@/state/onboarding";
import { Button, Text } from "@/ui";

import { moveRefusedLine, thisComputer } from "../../../core/home/copy.ts";

import { back, goOn, goPastAllow, settle, settleNow, toCloud } from "./go";
import { computerHome, type HomeAnswer, MOVE_STEPS, type MoveProgress, movedChat, thisSystem } from "./host";
import { StepList, WherePage } from "./parts";
import { lateLine, moveEnd, moveShown, type Readiness } from "./ready";
import { afterAllow } from "./route";
import { useRun } from "./use-run";
import { ALLOW, KEEP_ON, MOVING } from "./words";

const LOGIN_NOTE = "where-login";
/** How the words name this computer on its own window. */
const HERE = thisComputer(thisSystem);
/**
 * Open at login is the Mac's alone: its window starts in the menu bar with the app's login item (features/hands/login.ts). A PC's window has
 * neither a login start nor a tray item, and its app answers that it can't (`login_item_get`), so a PC's Keep it on shows no such toggle and
 * none of the Mac's words for it; what starts at login there is the background process that holds your Sylo, which the page says.
 */
const OPENS_AT_LOGIN = thisSystem !== "pc";
/** The page before Keep it on: Sylo in Chrome or the permissions on a Mac, which question on a PC (it has neither). */
const BEFORE_KEEP_ON = WHERE_CONTEXT.permissions ? afterAllow(CHROME_HERE) : "/where/which";

export function Allow() {
  useLanguageUpdates();
  const state = useHands((s) => s.state);
  // Sylo in Chrome is its page after this one, unless it is connected already
  const link = useChromeLink();
  // only a Chrome connected on this computer; another computer's leaves the page to add it here
  const linked = (link.stage === "connected" || link.stage === "away") && link.here;
  // a window with no hands (not the Mac app, a build without Computer use, or a host that couldn't start) has nothing to allow here: on to
  // keeping it on. Which goes past this page by itself where it knows (go.ts `goOn`); this is a relaunch on it, or a host that answers late
  useEffect(() => {
    if (state === null || !HANDS_HERE) goPastAllow(null, "replace");
  }, [state]);
  if (!state) {
    return (
      <WherePage eyebrow={ALLOW.eyebrow} title={ALLOW.title} onBack={() => back("/where/which")}>
        <ActivityIndicator />
      </WherePage>
    );
  }
  const ready = state.permissions.accessibility === "granted" && state.permissions.screenRecording === "granted";
  return (
    <WherePage
      eyebrow={ALLOW.eyebrow}
      title={ALLOW.title}
      lede={ALLOW.lede}
      onBack={() => back("/where/which")}
      footer={
        <>
          <Button label={ALLOW.go} disabled={!ready} onPress={() => goPastAllow("allowed", "push", linked)} />
          {ready ? null : (
            <>
              <Text variant="footnote" color="tertiary" style={styles.center}>
                {ALLOW.goHint}
              </Text>
              <Button label={ALLOW.later} variant="ghost" onPress={() => goPastAllow("later")} />
            </>
          )}
        </>
      }
    >
      <PermissionsStep state={state} />
    </WherePage>
  );
}

export function KeepOn() {
  useLanguageUpdates();
  const canLogin = useLoginItem() && OPENS_AT_LOGIN;
  return (
    <WherePage
      title={KEEP_ON.title(HERE)}
      lede={KEEP_ON.lede(HERE)}
      onBack={() => back(BEFORE_KEEP_ON)}
      footer={<Button label={KEEP_ON.go} onPress={() => goOn({ keptOn: true })} />}
    >
      <View>
        <Well>
          {canLogin ? <LoginToggle key="login" note={LOGIN_NOTE} /> : null}
          <Row key="awake" title={KEEP_ON.awake.title} line={KEEP_ON.awake.line} />
          <Row key="restart" title={KEEP_ON.restart.title} line={KEEP_ON.restart.line} />
        </Well>
        {canLogin ? <Note at={LOGIN_NOTE} /> : null}
      </View>
      <Text variant="footnote" color="tertiary" style={styles.center}>
        {KEEP_ON.closing}
      </Text>
    </WherePage>
  );
}

export function Moving() {
  useLanguageUpdates();
  const [progress, setProgress] = useState<MoveProgress>({ done: [], now: MOVE_STEPS[0] });
  const [answer, setAnswer] = useState<HomeAnswer | null>(null);
  const [readiness, setReadiness] = useState<Readiness>("waiting");
  const [lateTitle, setLateTitle] = useState<string>();
  // the move in, as the page opens and on Try again: a retry stops the take-in before it, and leaving stops the last (use-run.ts)
  const start = useRun(
    useCallback(() => {
      setAnswer(null);
      let gone = false;
      void computerHome
        .takeIn((p) => {
          if (!gone) setProgress(p);
        })
        .then((a) => {
          if (!gone) setAnswer(a);
        });
      return () => {
        gone = true;
      };
    }, []),
  );
  // moved in: the window stays until the chat answers your Sylo here, says so past the bound, and goes a breath after the last tick (ready.ts)
  const [end] = useState(() =>
    moveEnd(movedChat, {
      readiness: (state) => {
        if (state === "late") setLateTitle(lateLine(movedChat.view()?.home?.state, HERE));
        setReadiness(state);
      },
      // moved in, it goes on by itself: never held back as a second tap would be
      settle: settleNow,
    }),
  );
  useEffect(() => end.stop, [end]);
  useEffect(() => {
    if (answer !== null) end.answered(answer);
  }, [answer, end]);
  const shown = moveShown(progress, answer, readiness);

  const failed = shown.end === "failed";
  const late = shown.end === "late";
  const why = answer !== null && !answer.ok ? moveRefusedLine(answer.reason, HERE) : undefined;
  const lines = MOVING.steps(HERE);
  return (
    <WherePage
      art="home-computer"
      title={failed ? (why ?? MOVING.failed(HERE)) : late ? (lateTitle ?? MOVING.title) : MOVING.title}
      lede={failed || late ? undefined : MOVING.lede}
      footer={
        failed ? (
          <>
            <Button label={MOVING.retry} onPress={start} />
            <Button label={MOVING.cloud} variant="ghost" onPress={toCloud} />
          </>
        ) : late ? (
          <>
            <Button label={MOVING.retry} onPress={end.again} />
            <Button label={MOVING.anyway} variant="ghost" onPress={settle} />
          </>
        ) : undefined
      }
    >
      <StepList steps={shown.steps.map(({ step, state }) => ({ line: lines[step][state === "done" ? 1 : 0], state }))} />
    </WherePage>
  );
}

const styles = StyleSheet.create({
  center: { textAlign: "center" },
});
