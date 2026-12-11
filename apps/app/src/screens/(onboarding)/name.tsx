/**
 * Make it yours, after the egg hatched: your Sylo's name and how it looks, on one page, after asking what to call you only when that isn't
 * known yet (features/onboarding/name/names.ts `asksYourName`: nothing heard of a name for the person on this device). Two halves on one
 * route at most: what to call the person (features/onboarding/name/YourName: "What should I call you?"), then the page. Back from the page
 * returns to your name when it was asked here. Both halves stand on one stage (NameStage) and share its one pod: as one gives way to the
 * other the creature stays where it is, the page keeps coming down with the keyboard, and only the words change (features/onboarding/name/halves.ts).
 * Everything is the store's at once and goes to your Sylo as its profile when the person goes on (auth/profile.ts). The page's design intent:
 *  1. One page, two answers: it asks its name, and under it how it should look. The hedgehog that just hatched sits in its pod window (160,
 *     waves once on arrival) right above the field, so the field reads as its nameplate; picking a look changes the pod at once, so the
 *     creature you see is always the one you're choosing.
 *  2. The field is an ordinary input at the app's body size (features/onboarding/name/NamePlate), the same on both halves.
 *  3. Chips are one tap (Juno, Maple, Otto, Rook, Pip); empty means Sylo. "Assistant" alone gets a gentle line, and it is still your call.
 *  4. The look is Settings' own picker (features/settings/AvatarPicker) as one line of six under "And how should I look?"; a tap chooses
 *     at once (the store); keeping the hedgehog asks nothing.
 *  5. One press goes on: "Call me Juno" gives the name (the store and your Sylo) with the look chosen, and the walk goes on.
 *  6. Keyboard: the column rises frame-exactly with it (NameStage, keyboard-controller, UI thread) so the field, the chips and the look row
 *     stay in view; the heading recedes. A tap on a look keeps the keyboard up.
 *  7. One loop (the hedgehog's clip); the wash is still. Reduce Motion: the wave becomes a still.
 *  8. Dev: ?state=you|you-typing|you-long (your name, the first half), ?state=empty|typing|long|emoji|jobtitle (the page), ?autoplay=1
 *     (types Hamed, says hello, types Juno, the look as it is, goes on), &rm=1.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Keyboard, StyleSheet, type TextInput, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";

import { MOCK } from "@/api/config";
import { announce, distance, haptic, layout, useReducedMotion } from "@/design";
import { carriesGhost, clearHandoff, ghostSize, peekHandoff, podWindow } from "@/features/onboarding/handoff";
import { HatchGhost } from "@/features/onboarding/name/HatchGhost";
import { NamePlate } from "@/features/onboarding/name/NamePlate";
import { type Arrival, NameStage } from "@/features/onboarding/name/NameStage";
import { asksYourName, callMeLabel, DEFAULT_NAME, finalName, isJobTitle } from "@/features/onboarding/name/names";
import { NameChips } from "@/features/onboarding/name/Suggestions";
import { useYourName, type YourNameDevState } from "@/features/onboarding/name/YourName";
import { useStepBack } from "@/features/onboarding/no-way-back";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { useWideStep } from "@/features/onboarding/wide";
import { AvatarPicker } from "@/features/settings/AvatarPicker";
import { useLanguageUpdates } from "@/i18n/Provider";
import { unnamedSylo } from "@/i18n/words";
import { SyloPresence, usePresence } from "@/presence";
import { roomFor } from "@/presence/media/FilmedCreature";
import { madeItYours, previousRoute, STEP_ROUTE, sentenceCase, useAppOpen, useOnboarding } from "@/state/onboarding";
import { Text } from "@/ui";
import { SwapButton } from "@/ui/SwapButton";

type DevState = "empty" | "typing" | "long" | "emoji" | "jobtitle" | YourNameDevState;
/** The step's halves: yours (only when it isn't known), then the page: its name and its look. */
type Half = "you" | "page";

const POD = 160;
// Dev demo states: "Juno" here is an example of a name the person chose (one of the suggestions), not the default.
const DEV_VALUES: Partial<Record<DevState, string>> = {
  typing: "Maple",
  long: "Professor Wigglesworth",
  emoji: "Juno 🦔",
  jobtitle: "Assistant",
};
const YOU_STATES: readonly DevState[] = ["you", "you-typing", "you-long"];

/** Whether the step opens on your name: a dev state says which half it shows; otherwise only when no name for the person is known. */
function opensOnYou(dev: DevState | undefined): boolean {
  if (dev !== undefined) return YOU_STATES.includes(dev);
  return asksYourName(useOnboarding.getState().personName);
}

// why a function: words read at import would stay English
const copy = () => ({
  eyebrow: t`Make it yours`,
  // "call me?" held together: on a wide window the title never ends on "me?" alone
  title: t`What would you like to call\u00A0me?`,
  look: t`And how should I look?`,
  change: t`You can change both any time.`,
  jobTitle: t`That’s a job title, but it’s your call.`,
  hint: t`Gives your Sylo this name and the look chosen`,
});

export default function NameStep() {
  useLanguageUpdates();
  const COPY = copy();
  const reduced = useReducedMotion();
  const wide = useWideStep();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; rm?: string }>();
  const dev = __DEV__ ? (params.state as DevState | undefined) : undefined;
  const autoplay = __DEV__ && params.autoplay === "1";
  useDevReduceMotion(params.rm);
  // decided once, as the step opens: a name typed on the first half makes it known, and Back from the page still returns to it
  const [askedYou] = useState(() => opensOnYou(dev));
  const [half, setHalf] = useState<Half>(askedYou ? "you" : "page");
  // a half that comes in for the other (your name -> its name, or Back) has its words rise in under the creature, which stays and waves
  // as it asks again (the stage counts the change: NameStage's `half`); the first half shown doesn't rise
  const turnTo = (next: Half) => {
    usePresence.getState().play("wave");
    setHalf(next);
  };
  // the creature the egg left standing (features/onboarding/handoff.ts): the first half shown opens by carrying it up into its pod
  const [handoff] = useState(() => (dev ? null : peekHandoff()));
  const [arrived, setArrived] = useState(handoff === null);
  useEffect(() => clearHandoff(), []);
  const arrival: Arrival | undefined =
    handoff && !arrived
      ? {
          ...handoff,
          podSize: POD,
          // the pod's window is the light plate: on any other scene the creature as the egg drew it covers the first of the flight
          // (a filmed one stood in its round window: the ghost is that window, at the pod window's size)
          ghost: carriesGhost(handoff.frame, roomFor("light")) ? (
            handoff.round ? (
              <HatchGhost size={podWindow(POD)} round />
            ) : (
              <HatchGhost size={ghostSize(POD)} />
            )
          ) : undefined,
          onArrived: () => setArrived(true),
        }
      : undefined;

  const [value, setValue] = useState(() => {
    if (dev && DEV_VALUES[dev]) return DEV_VALUES[dev]!;
    if (dev === "empty" || autoplay) return "";
    const stored = useOnboarding.getState().agentName;
    // why: the store's default is Sylo; showing it as the placeholder (not typed text) keeps
    // "you haven't chosen yet" honest, and empty still means Sylo
    return stored === DEFAULT_NAME ? "" : stored;
  });
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  const jobTitle = isJobTitle(value);
  // spoken politely when it appears (iOS ignores liveRegion)
  useEffect(() => {
    if (jobTitle) announce(COPY.jobTitle, { shownIn: "live-region" });
  }, [jobTitle]);

  // Chat is behind the app's gate, which opens once your Sylo holds the name and look this step just sent (one render later): going into the app
  // before then is turned back at the router and the first press seems to do nothing, so it waits here for the gate
  const open = useAppOpen();
  const [entering, setEntering] = useState<Href | null>(null);
  useEffect(() => {
    if (entering !== null && open) router.replace(entering);
  }, [entering, open]);
  // why: one press, one push (a double tap must not stack the next step twice)
  const leaving = useRef(false);
  // the name is given with the look already chosen (the picker sets the store at once): both go to the store and your Sylo, and the walk
  // goes on (one press, no second confirmation)
  const confirm = () => {
    if (leaving.current) return;
    leaving.current = true;
    setTimeout(() => (leaving.current = false), 800);
    const name = finalName(value);
    setValue(name);
    useOnboarding.getState().set({ agentName: name });
    usePresence.getState().setSnapshot({ agentName: name });
    input.current?.blur();
    Keyboard.dismiss();
    haptic("success");
    // the step change sends the name, yours and the look to your Sylo
    const step = madeItYours();
    const href = `${STEP_ROUTE[step]}${autoplay ? "?autoplay=1" : ""}` as Href;
    // into the app is a change of place, not a step deeper: replacing leaves no onboarding under Chat for Back to return to
    if (step === "done") setEntering(href);
    else router.push(href);
  };
  // why: past sign-in there's nothing true to go back to (the session would bring you straight back here); the page goes back to your
  // name when it was asked here, on the same step
  const exitStep = MOCK ? () => (router.canGoBack() ? router.back() : router.replace(previousRoute("name") as Href)) : undefined;
  const back = askedYou
    ? () => {
        input.current?.blur();
        Keyboard.dismiss();
        turnTo("you");
      }
    : exitStep;
  // Android's Back on the page goes back to your name, as the page's Back does; anywhere else on the step there is no way back from it (the
  // egg it came from is handed off: features/onboarding/no-way-back.tsx), but on sample data, where the walk back is the prototype's
  useStepBack(half === "page" && askedYou ? back : undefined);

  // the dev script calls the latest handler (it closes over the name typed so far)
  const confirmRef = useRef(confirm);
  useEffect(() => {
    confirmRef.current = confirm;
  });

  // ── dev: headless states and the autoplay script (your name's own runs first: YourName; this one from the page on)
  useEffect(() => {
    if (!__DEV__) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (dev === "typing" || dev === "jobtitle" || dev === "long" || dev === "emoji") timers.push(setTimeout(() => input.current?.focus(), 600));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!__DEV__ || !autoplay || half !== "page") return;
    // types Juno, keeps the look as it is, goes on
    const timers: ReturnType<typeof setTimeout>[] = [];
    timers.push(setTimeout(() => input.current?.focus(), 1200));
    const word = "Juno";
    let t = 1800;
    for (let i = 1; i <= word.length; i++) {
      t += 170;
      timers.push(setTimeout(() => setValue(word.slice(0, i)), t));
    }
    timers.push(setTimeout(() => confirmRef.current(), t + 1200));
    return () => timers.forEach(clearTimeout);
  }, [autoplay, half]);

  const travel = reduced ? 0 : distance.base;
  const enter = swapEnter(travel);
  const leave = swapExit(travel);

  // your name's half: its words, for the same stage (a hook, so the stage and its pod are not its own to take with it)
  const you = useYourName({
    asked: askedYou,
    shown: half === "you",
    onDone: () => turnTo("page"),
    dev: dev && YOU_STATES.includes(dev) ? (dev as YourNameDevState) : undefined,
    autoplay,
  });
  const yours = half === "you";
  const leaveYou = exitStep
    ? () => {
        you.blur();
        exitStep();
      }
    : undefined;

  return (
    <NameStage
      half={half}
      eyebrow={yours ? you.eyebrow : COPY.eyebrow}
      title={yours ? you.title : COPY.title}
      // one pod for both halves: the creature the egg left stays where it is while the words under it change
      pod={(haloStyle, onDrawn) => (
        <SyloPresence
          size={POD}
          haloStyle={haloStyle}
          onDrawn={onDrawn}
          // its still while it arrives (no video surface to go black as the screens change), then its loop
          live={arrived}
          plate
          mood={yours ? you.mood : "idle"}
          // waves once as it asks, when it has landed (a still under Reduce Motion: the pod's own)
          gesture={arrived && (!yours || you.waves) ? "wave" : null}
          accessibilityLabel={yours ? you.podLabel : sentenceCase(unnamedSylo())}
        />
      )}
      arrival={arrival}
      button={yours ? you.button : <SwapButton label={callMeLabel(value)} onPress={confirm} accessibilityHint={COPY.hint} style={styles.button} />}
      onBack={yours ? leaveYou : back}
    >
      {yours ? (
        you.entry
      ) : (
        <>
          <NamePlate ref={input} value={value} onChangeText={setValue} onSubmit={confirm} forceFocus={dev === "typing"} />
          <View style={styles.below}>
            {/* the chips sit still; only the nudge for a job title animates in, in the room held under them, so the look row never moves either */}
            <LayoutAnimationConfig skipEntering>
              <View style={styles.pick}>
                <NameChips value={value} onPick={(name) => setValue(name)} />
                {jobTitle ? (
                  <Animated.View key="job" entering={enter} exiting={leave}>
                    <Text variant="footnote" color="tertiary" align="center" accessibilityLiveRegion="polite">
                      {COPY.jobTitle}
                    </Text>
                  </Animated.View>
                ) : null}
              </View>
            </LayoutAnimationConfig>
          </View>
          {/* its look, under its name: the same answer, so the same page (one line of six, the pod above shows the one chosen) */}
          <View style={styles.look}>
            <Text variant="callout" color="secondary" align="center" accessibilityRole="header">
              {COPY.look}
            </Text>
            <AvatarPicker row={wide ? "wide" : "compact"} label={COPY.look} />
            <Text variant="footnote" color="tertiary" align="center">
              {COPY.change}
            </Text>
          </View>
        </>
      )}
    </NameStage>
  );
}

const styles = StyleSheet.create({
  // why: the chips and the room for the nudge under them (36 + 10 + 18): the nudge never moves what is under it
  below: { minHeight: 64 },
  pick: { gap: 10 },
  // why: the row runs to the window's edges (the column's gutter is NameStage's)
  look: { gap: 6, marginHorizontal: -layout.gutter.compact },
  // why: the pill stretches the same way as on "your name"
  button: { alignSelf: "stretch" },
});
