/**
 * Sign-in on the prototype's look, carrying an email.
 * The first screen on every device: the welcome ("Welcome to Sylo", or "Welcome back" on a device that was on an account before), then
 * the intro (Arrival) once signed in, for a new person only. Two steps on one page, as the prototype's Phone and Code:
 *
 *  1. The address, the one way in until other ways land: the Phone step's layout, plate, perched companion and keyboard behaviour (screens/(onboarding)/phone.tsx), the plate
 *     carrying an email (EmailPlate). The ghost is the placeholder; the companion peeks over the plate once and follows the caret; Continue
 *     rides the keyboard, looks unavailable until the address is plausible but still answers (validate on submit: the line says what's
 *     wrong, in the privacy line's slot). First step: never auto-focus.
 *  2. The code: the Code step (screens/(onboarding)/phone-code.tsx): six wells in a tray, the companion on its edge where it sat on the plate. Digits
 *     roll in; a whole code pasted or filled in from Mail rolls in at once and goes; a refused code shakes and drops out with the head tilt
 *     and `error`; a right one seals (each outline closing in mint), the companion hops with `success`, and only then does the session go
 *     on. "Send a new code" after 30 real seconds; "Wrong email?" goes back to the address. On a server of the person's own, eight letter
 *     wells, nothing offered to fill them in, and a digit typed or pasted empties them and says why (the flow's `codes`).
 *
 * Everything it does to sign in is SignInFlow's (flow.ts), which drives src/core's SignInClient as src/core's screen does. What the
 * backend hands back never reaches this file. Reduce Motion: the wells crossfade, the companion doesn't travel, the steps cross-fade.
 *
 * Dev (sample-data build): ?state=email|typing|invalid|sending|failed|again|dev-token|no-backend|code|filled|wrong|right|resend|resending, and
 * on a server of the person's own pinned|pinned-code|pinned-filled|pinned-digit.
 */
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useFocusEffect } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  FadeInLeft,
  FadeInRight,
  FadeOut,
  LayoutAnimationConfig,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { countdown } from "@/core/auth/code-entry";
import { isEmailAddress } from "@/core/auth/sign-in-client";
import type { Environment } from "@/core/config/endpoints";
import { NO_TAPS, TAPS_TO_OPEN, type Taps, tapped } from "@/core/diagnostics/taps";
import { announce, distance, duration, ease, haptic, layout, ms, radius, springs, typeScale, useReducedMotion, useTheme } from "@/design";
import { AgreeLine } from "@/features/onboarding/AgreeLine";
import { GAZE, KEY_CLEAR, nudgeMascot, QUIZ, StepMascot } from "@/features/onboarding/StepMascot";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { SERVER_WORDS } from "@/features/onboarding/server/words";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type Mood, useCoverEyes } from "@/presence";
import { BrandHeading, Button, PressableScale, StatusVeil, Text, useScrolled } from "@/ui";
import { CodeField, codeGeometry, codeRightDoneMs, codeWrongDoneMs } from "@/ui/CodeField";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { useFontScale } from "../../../ui/useFontScale";
import { EmailPlate } from "./EmailPlate";
import { codeWells, type SignInFlow, type SignInView } from "./flow";
import { carriedFocus, hasKeyboard, heardFocus, type StepFocus } from "./focus";

const TRAY_PAD = 14;
/** Keyboard-aware scroll: room under the wells for the status line's first line (14 above it, air under). */
const MESSAGE_ROOM = 14 + 12;
/** After the seal closes: a beat for the hop, then the session goes on (as the Code step moves on by itself). */
const HAND_ON_MS = 520;
/** How many letters of an address the companion's gaze travels across, start to end of the plate. */
const GAZE_LETTERS = 28;

// getters, so each line is read in the language on screen when a screen draws it
const COPY = {
  get eyebrow() {
    return t`Sign in`;
  },
  get welcome() {
    return t`Welcome to Sylo`;
  },
  // a device that was on an account before: the account may have gone since (Delete account), so nothing is promised about what's kept
  get welcomeBack() {
    return t`Welcome back`;
  },
  get lede() {
    return t`Sign in to start. If you are new, we will make your account.`;
  },
  // the Phone step's privacy line, made true of email: what happens to the address when Continue is pressed
  get privacy() {
    return t`We’ll email you a code. No password needed.`;
  },
  get codeTitle() {
    return t`Check your email.`;
  },
  codeLede: (to: string) => t`We emailed a 6‑digit code to ${to}.`,
  lettersLede: (to: string) => t`We emailed an 8‑letter code to ${to}.`,
  get resting() {
    return t`It can take a minute. Check spam too.`;
  },
  get noWay() {
    return t`This build has no way to sign in yet.`;
  },
};

/**
 * A step's own enter and exit, made once per kind (and dev pace), as ui/swap.ts makes its line swaps: the page draws again on every key typed,
 * and a builder made in render was a new one each time, which sends Reanimated its config again.
 */
const stepMotions = new Map<string, unknown>();
function stepMotion<T>(kind: string, make: () => T): T {
  const key = `${kind}|${ms(1)}`;
  if (!stepMotions.has(key)) stepMotions.set(key, make());
  return stepMotions.get(key) as T;
}

const ENVIRONMENT_NAMES: Readonly<Record<Environment, string>> = { local: "Local", staging: "Staging", production: "Production" };

/** The flow's view, re-rendered as it changes. */
export function useFlowView(flow: SignInFlow): SignInView {
  return useSyncExternalStore(flow.subscribe, flow.getView, flow.getView);
}

export type SignInProps = {
  flow: SignInFlow;
  /** Why the person signs in again, when the app sent them back here (core/auth/setup-words.ts). */
  reason?: string;
  /** This build's edge takes dev tokens (local): the dev-token plate is offered. */
  acceptsDevTokens: boolean;
  /** This build has a backend to sign in at. */
  hasClient: boolean;
  env: Environment;
  /** This device was on an account before (session/session.ts `returning`): the welcome says welcome back. */
  returning?: boolean;
  /** Back from the address, where it came from somewhere (a link, Settings); the first screen of a walk has no way back. */
  onLeave?: () => void;
  /** Dev: draw the focus ring without a keyboard. */
  forceFocus?: boolean;
  /** The companion peeks up over the plate on arrival (dev states start with it already sitting there, as the phone step's do). */
  rise?: boolean;
  /** A server of the person's own: the hidden way to choose one, or the one this install is pinned to. Absent, the screen is as it always was. */
  server?: SignInServer;
};

/** What the sign-in screen knows of a server the person chose (core/server). */
export type SignInServer = {
  /** The hidden entry, where offered: ten quick taps on the heading, or the heading's own accessibility action. */
  readonly onEntry?: () => void;
  /** The server this install is pinned to: its address and its fingerprint's first group, always under the heading, with Change and Leave. */
  readonly pinned?: {
    readonly address: string;
    readonly group: string;
    /** How the server gives sign-in codes: by email, or written in its own log. */
    readonly code: "email" | "printed";
    readonly onChange: () => void;
    readonly onLeave: () => void;
  };
};

export function SignIn({ flow, reason, returning = false, acceptsDevTokens, hasClient, env, onLeave, forceFocus, rise = true, server }: SignInProps) {
  // reads the language: the screen draws again when it changes
  useLanguageUpdates();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [scrolled, onScroll] = useScrolled();
  const wide = useWideStep();
  const { width: winW } = useWindowDimensions();
  const fontScale = useFontScale();
  const view = useFlowView(flow);
  // leaving the page before the seal closes, or while the code is still being checked: the session still goes on, never lost
  useEffect(() => {
    flow.arrive();
    return () => flow.leave();
  }, [flow]);

  // ── the companion: one rig across both steps, as it sat on the plate it sits on the tray. It is drawn once, above the step's words, so it
  //    stays where it is as the address gives way to the code (and back): only the words under it change, never the companion with them
  const tilt = useSharedValue(0);
  const hop = useSharedValue(0);
  const [mood, setMood] = useState<Mood>(view.status === "right" ? "pleased" : "idle");
  // which step's field has the keyboard (the companion tucks while one does): a blur the step going away reports late never untucks the one come in
  const [focus, setFocus] = useState<StepFocus<SignInView["step"]>>({ step: view.step, on: false });
  const onFocusFor = useCallback((step: SignInView["step"]) => (on: boolean) => setFocus((prev) => heardFocus(prev, step, on)), []);
  // the address gives way to the code with the keyboard up: the code's field takes it as it mounts (CodeStep), so the keyboard is handed
  // over, never down, and the companion stays tucked through the hand-over instead of growing back and tucking again (./focus.ts)
  const held = carriedFocus(focus, view.step, view.step === "code");
  if (held !== focus) setFocus(held);
  const fieldFocused = hasKeyboard(held, view.step);
  const isEmail = view.step === "email";

  // the start of the walk has nothing before it: the address shows no way back unless the page was opened from somewhere
  const [canLeave] = useState(() => onLeave !== undefined || router.canGoBack());
  const leave = useCallback(() => {
    if (onLeave) onLeave();
    else if (router.canGoBack()) router.back();
  }, [onLeave]);
  const back = () => {
    if (view.step === "code") flow.backToEmail();
    else leave();
  };
  const hasBack = view.step === "code" || canLeave;
  // the code being checked, or sealed and going on: no way back for now (the button stays, faded, so it never pops)
  const busy = view.status === "checking" || view.status === "right";

  // Android's back button on the code step goes back to the address, as the step's own Back does
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => (flow.view.step === "code" ? (flow.backToEmail(), true) : false));
      return () => sub.remove();
    }, [flow]),
  );

  // ── the address's Continue: the page's own, outside the scroll, so it rides the keyboard (in the column on a wide window)
  const emailInput = useRef<ComponentRef<typeof TextInput>>(null);
  const [footerH, setFooterH] = useState(12 + layout.control + Math.max(insets.bottom, 16));
  const footerOpen = footerH - Math.max(0, insets.bottom - 12);
  const devPlate = view.showsDevToken;
  const canEmail = hasClient && !devPlate;
  const plausible = devPlate ? view.devToken.trim() !== "" : isEmailAddress(view.email);
  const submit = () => {
    if (devPlate) {
      flow.useDevToken();
      return;
    }
    void flow.sendCode().then((outcome) => {
      // validate on submit: the line says what's wrong, and the person is back in the field
      if (outcome === "invalid" || outcome === "failed") emailInput.current?.focus();
    });
  };
  const button =
    canEmail || devPlate ? (
      <Button
        label={t`Continue`}
        onPress={submit}
        loading={view.sending}
        dimmed={!plausible}
        accessibilityHint={devPlate ? t`Signs in with the dev token` : plausible ? t`Emails you a code` : t`Enter your email address first`}
      />
    ) : null;
  // Continue is the agreement: the line sits right under it, in the same place in both layouts
  const under = button ? (
    <View>
      {button}
      <AgreeLine />
    </View>
  ) : null;

  // ── the code's room: the keyboard-aware scroll aims at the caret, which in the hidden input sits near the wells' top, so the room asked
  //    for is the wells plus the status line under them
  const column = Math.min(winW - layout.gutter.compact * 2, layout.onboardingColumn);
  const codes = flow.codes;
  const scrollRoom = codeGeometry(column - TRAY_PAD * 2, codeWells(codes), codes).h + MESSAGE_ROOM + Math.ceil(typeScale.footnote.lineHeight * fontScale);

  const enter = reduced
    ? stepMotion("calm", () => FadeIn.duration(ms(duration.quick)))
    : view.step === "code"
      ? stepMotion("code", () => FadeInRight.duration(ms(duration.fast)))
      : stepMotion("email", () => FadeInLeft.duration(ms(duration.fast)));
  const exit = stepMotion("exit", () => FadeOut.duration(ms(duration.micro)));

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.bg.canvas }]}>
      <KeyboardAwareScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: isEmail ? 24 : insets.bottom + 24 }, wide && WIDE.top]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={isEmail ? "interactive" : "none"}
        contentInsetAdjustmentBehavior={NEVER_INSET}
        // the address: the room its line needs above Continue; the code: the wells and their line
        bottomOffset={isEmail ? KEY_CLEAR + footerOpen : scrollRoom}
      >
        <View style={styles.column}>
          <StepTop onBack={back} hidden={!hasBack || busy} />
          <StepMascot tilt={tilt} hop={hop} mood={mood} rise={rise} tucked={fieldFocused || !!forceFocus} />
          <LayoutAnimationConfig skipEntering>
            <Animated.View key={view.step} entering={enter} exiting={exit}>
              {isEmail ? (
                <EmailStep
                  flow={flow}
                  view={view}
                  reason={reason}
                  returning={returning}
                  acceptsDevTokens={acceptsDevTokens}
                  hasClient={hasClient}
                  env={env}
                  tilt={tilt}
                  hop={hop}
                  wide={wide}
                  input={emailInput}
                  submit={submit}
                  under={under}
                  focused={fieldFocused}
                  onFocusChange={onFocusFor("email")}
                  forceFocus={forceFocus}
                  server={server}
                />
              ) : (
                <CodeStep
                  flow={flow}
                  view={view}
                  tilt={tilt}
                  hop={hop}
                  setMood={setMood}
                  wide={wide}
                  column={column}
                  onBack={back}
                  focused={fieldFocused}
                  onFocusChange={onFocusFor("code")}
                  forceFocus={forceFocus}
                  printed={server?.pinned?.code === "printed"}
                />
              )}
            </Animated.View>
          </LayoutAnimationConfig>
        </View>
      </KeyboardAwareScrollView>

      {/* rides the keyboard frame-exactly, as on the phone step; once open, the home-indicator inset is under the keyboard. It leaves with
          the address and comes back with it */}
      <LayoutAnimationConfig skipEntering>
        {wide || !under || !isEmail ? null : (
          <Animated.View entering={enter} exiting={exit}>
            <KeyboardStickyView
              offset={{ closed: 0, opened: Math.max(0, insets.bottom - 12) }}
              onLayout={(e) => setFooterH(e.nativeEvent.layout.height)}
              style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}
            >
              <View style={styles.column}>{under}</View>
            </KeyboardStickyView>
          </Animated.View>
        )}
      </LayoutAnimationConfig>
      <StatusVeil shown={scrolled} />
      <StepBack onBack={back} hidden={!hasBack || busy} />
    </View>
  );
}

type Shared = ReturnType<typeof useSharedValue<number>>;
type Input = RefObject<ComponentRef<typeof TextInput> | null>;

// ───────────────────────────────────────────── the address

function EmailStep({
  flow,
  view,
  reason,
  returning,
  acceptsDevTokens,
  hasClient,
  env,
  tilt,
  hop,
  wide,
  input,
  submit,
  under,
  focused,
  onFocusChange,
  forceFocus,
  server,
}: {
  flow: SignInFlow;
  view: SignInView;
  reason: string | undefined;
  returning: boolean;
  acceptsDevTokens: boolean;
  hasClient: boolean;
  env: Environment;
  tilt: Shared;
  hop: Shared;
  wide: boolean;
  input: Input;
  submit: () => void;
  /** Continue and the agreement under it, drawn here on a wide window (the page pins them over the keyboard everywhere else). */
  under: ReactNode;
  focused: boolean;
  onFocusChange: (focused: boolean) => void;
  forceFocus: boolean | undefined;
  server: SignInServer | undefined;
}) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const reduced = useReducedMotion();
  const devPlate = view.showsDevToken;
  // a dev token is a secret: the companion covers its eyes while it's typed (an email address isn't)
  useCoverEyes(devPlate && (focused || !!forceFocus));
  const canEmail = hasClient && !devPlate;
  const showError = view.line?.tone === "danger";

  // ── caret-follow: the companion looks along the plate as the address grows (head ±GAZE°, `follow`)
  const caretTilt = focused || forceFocus ? -GAZE + 2 * GAZE * Math.min(1, view.email.length / GAZE_LETTERS) : 0;
  const lastError = useRef(showError);
  useEffect(() => {
    if (showError && !lastError.current) return; // the quizzical tilt below owns this change
    tilt.set(reduced ? caretTilt : withSpring(caretTilt, springs.follow));
  }, [caretTilt, reduced, tilt, showError]);
  // a problem: the head tilts once, holds, glides back to the caret (as the phone step does); said at once
  useEffect(() => {
    if (showError && !lastError.current) {
      if (!reduced) tilt.set(withSequence(withSpring(QUIZ, springs.snap), withDelay(ms(650), withSpring(caretTilt, springs.glide))));
      announce(view.line?.text, { assertive: true, shownIn: "live-region" });
    }
    lastError.current = showError;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showError, reduced, tilt]);

  // it follows the address as it is typed: a small lift while characters are added (a dev token is covered, not watched)
  const typed = devPlate ? 0 : view.email.length;
  const lastTyped = useRef(typed);
  useEffect(() => {
    if (typed > lastTyped.current) nudgeMascot(hop, reduced);
    lastTyped.current = typed;
  }, [typed, hop, reduced]);

  const travel = reduced ? 0 : distance.base;

  return (
    <>
      <EntryHeading title={returning ? COPY.welcomeBack : COPY.welcome} onEntry={server?.onEntry} />
      {server?.pinned ? <ServerLabel pinned={server.pinned} /> : null}
      {reason ? (
        <Text variant="subheadline.strong" accessibilityRole="alert" align={wide ? "center" : undefined} style={styles.reason}>
          {reason}
        </Text>
      ) : null}

      <View style={styles.fieldBlock}>
        {canEmail || devPlate ? (
          <EmailPlate
            ref={input}
            kind={devPlate ? "dev-token" : "email"}
            value={devPlate ? view.devToken : view.email}
            onChangeText={(text) => (devPlate ? flow.typeDevToken(text) : flow.typeEmail(text))}
            onSubmit={submit}
            invalid={showError}
            forceFocus={forceFocus}
            onFocusChange={onFocusChange}
          />
        ) : (
          <View style={[styles.emptyPlate, { backgroundColor: c.bg.surface }]}>
            <Text variant="body" color="secondary">
              {COPY.noWay}
            </Text>
          </View>
        )}
        <View style={styles.note}>
          {/* the line under the plate sits still as the step comes in; a problem replaces it in place */}
          <LayoutAnimationConfig skipEntering>
            {showError ? (
              <Animated.View key={`error:${view.line?.text}`} entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.noteRow}>
                <SymbolView
                  name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
                  size={14}
                  tintColor={c.status.dangerText}
                  style={styles.noteIcon}
                />
                <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.noteText}>
                  {view.line?.text}
                </Text>
              </Animated.View>
            ) : canEmail ? (
              <Animated.View key="privacy" entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.noteRow}>
                <SymbolView
                  name={{ ios: "lock.shield", android: "shield_lock", web: "shield_lock" }}
                  size={14}
                  tintColor={c.text.tertiary}
                  style={styles.noteIcon}
                />
                <Text variant="footnote" color="tertiary" style={styles.noteText}>
                  {server?.pinned?.code === "printed" ? SERVER_WORDS.printedPrivacy : COPY.privacy}
                </Text>
              </Animated.View>
            ) : null}
          </LayoutAnimationConfig>
        </View>
        {acceptsDevTokens && hasClient && !devPlate ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t`Use a dev token`} onPress={() => flow.showDevToken()} style={styles.quiet}>
            <Text variant="footnote" color="tertiary" align="center">
              <Trans>Use a dev token</Trans>
            </Text>
          </Pressable>
        ) : null}
        {__DEV__ || env === "local" ? (
          <Text variant="caption" color="tertiary" align="center" style={styles.env}>
            {ENVIRONMENT_NAMES[env]}
          </Text>
        ) : null}
      </View>
      {wide && under ? <View style={WIDE.under}>{under}</View> : null}
    </>
  );
}

// ───────────────────────────────────────────── the code

function CodeStep({
  flow,
  view,
  tilt,
  hop,
  setMood,
  wide,
  column,
  onBack,
  focused,
  onFocusChange,
  forceFocus,
  printed = false,
}: {
  flow: SignInFlow;
  view: SignInView;
  tilt: Shared;
  hop: Shared;
  setMood: (m: Mood) => void;
  wide: boolean;
  /** The column's width: the wells fill it, less the tray's padding. */
  column: number;
  onBack: () => void;
  focused: boolean;
  onFocusChange: (focused: boolean) => void;
  forceFocus: boolean | undefined;
  /** The server writes the code in its own log rather than emailing it: the words say where to look. */
  printed?: boolean;
}) {
  const theme = useTheme();
  const { colors: c } = theme;
  const reduced = useReducedMotion();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const codes = flow.codes;
  const wells = codeWells(codes);
  // the code is private: the companion covers its eyes while the wells have the focus, until a right code lets it hop
  useCoverEyes((focused || !!forceFocus) && view.status !== "right");

  // second step: focus on mount, so the keyboard handed over from the address never drops and comes back
  useEffect(() => {
    if (forceFocus) return;
    input.current?.focus();
    // the web: the address's field leaving the page takes the focus with it, so it's given again once the step has come in
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => input.current?.focus(), ms(duration.fast) + 50);
    return () => clearTimeout(t);
  }, [forceFocus]);

  // ── the resend countdown, in real seconds
  useEffect(() => {
    if (view.left <= 0) return;
    const t = setTimeout(() => flow.tick(), 1000);
    return () => clearTimeout(t);
  }, [view.left, flow]);

  // ── every status line is spoken: problems at once, the rest politely
  useEffect(() => {
    if (view.line) announce(view.line.text, { assertive: view.line.tone === "danger", shownIn: "live-region" });
  }, [view.line]);

  // ── refused: the shake's causal frame, the quizzical tilt, then the wells empty once the digits have dropped out
  useEffect(() => {
    if (view.status !== "wrong") return;
    haptic("error");
    if (!reduced) tilt.set(withSequence(withSpring(QUIZ, springs.snap), withDelay(ms(650), withSpring(0, springs.glide))));
    const t = setTimeout(() => flow.settleWrong(), ms(codeWrongDoneMs(wells)));
    return () => clearTimeout(t);
  }, [view.status, reduced, tilt, flow, wells]);

  // ── right: the seal closes, the companion hops with `success`, then the session goes on by itself
  useEffect(() => {
    if (view.status !== "right") return;
    const timers = [
      setTimeout(
        () => {
          haptic("success");
          setMood("pleased");
          if (!reduced) hop.set(withSequence(withTiming(-distance.base, { duration: ms(duration.quick), easing: ease.out }), withSpring(0, springs.plush)));
        },
        ms(codeRightDoneMs(wells)),
      ),
      setTimeout(
        () => {
          input.current?.blur();
          flow.finish();
        },
        ms(codeRightDoneMs(wells) + HAND_ON_MS),
      ),
    ];
    return () => timers.forEach(clearTimeout);
  }, [view.status, reduced, hop, flow, setMood, wells]);

  // it rises a little while digits go in, and the last one sends it
  const digitCount = view.code.length;
  const lastDigits = useRef(digitCount);
  useEffect(() => {
    if (digitCount > lastDigits.current && view.status !== "right") nudgeMascot(hop, reduced);
    lastDigits.current = digitCount;
  }, [digitCount, hop, reduced, view.status]);

  const message = view.line;
  const secondsLeft = view.left;
  const wait = countdown(view.left);
  const resend = () => {
    void flow.resend().then((sent) => {
      if (sent) input.current?.focus();
    });
  };

  return (
    <>
      <BrandHeading
        eyebrow={COPY.eyebrow}
        title={printed ? SERVER_WORDS.printedCode : COPY.codeTitle}
        lede={printed ? SERVER_WORDS.printedHint : codes === "letters" ? COPY.lettersLede(view.sentTo) : COPY.codeLede(view.sentTo)}
        size="compact"
        align="center"
      />

      <View style={styles.trayBlock}>
        <View style={[styles.tray, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
          <CodeField
            ref={input}
            value={view.code}
            onChangeText={(text) => void flow.typeCode(text)}
            width={column - TRAY_PAD * 2}
            length={wells}
            kind={codes}
            status={view.status}
            forceFocus={forceFocus}
            onFocusChange={onFocusChange}
            accessibilityLabel={
              printed ? SERVER_WORDS.printedField : codes === "letters" ? t`Code from the email, 8 letters` : t`Code from the email, 6 digits`
            }
          />
        </View>
      </View>

      <View style={styles.message}>
        <LayoutAnimationConfig skipEntering>
          <Animated.View
            key={message?.text ?? "resting"}
            entering={swapEnter(reduced ? 0 : distance.base)}
            exiting={swapExit(reduced ? 0 : distance.base)}
            style={[styles.noteRow, wide && styles.centred]}
          >
            {message?.tone === "danger" ? (
              <SymbolView
                name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
                size={14}
                tintColor={c.status.dangerText}
                style={styles.noteIcon}
              />
            ) : message?.tone === "success" ? (
              <SymbolView
                name={{ ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" }}
                size={14}
                tintColor={c.status.successText}
                style={styles.noteIcon}
              />
            ) : null}
            <Text
              variant="footnote"
              color={message ? message.tone : "tertiary"}
              accessibilityRole={message?.tone === "danger" ? "alert" : undefined}
              accessibilityLiveRegion={!message ? "none" : message.tone === "danger" ? "assertive" : "polite"}
              align={wide ? "center" : undefined}
              style={wide ? null : styles.noteText}
            >
              {view.status === "checking" ? t`Checking…` : (message?.text ?? (printed ? SERVER_WORDS.printedResting : COPY.resting))}
            </Text>
          </Animated.View>
        </LayoutAnimationConfig>
      </View>

      <View style={styles.actions}>
        {view.resending ? (
          <View style={styles.action} accessible accessibilityLabel={t`Sending a new code`}>
            <ActivityIndicator color={c.accent.solid} />
          </View>
        ) : view.left > 0 ? (
          <View
            style={styles.action}
            accessible
            accessibilityLabel={plural(secondsLeft, { one: "You can ask for a new code in # second", other: "You can ask for a new code in # seconds" })}
          >
            <Text variant="subheadline" color="tertiary" style={styles.tabular}>
              {t`Send a new code in ${wait}`}
            </Text>
          </View>
        ) : (
          <PressableScale
            onPress={resend}
            haptic="commit"
            disabled={view.status === "checking" || view.status === "right"}
            accessibilityLabel={t`Send a new code`}
            hitSlop={{ top: 0, bottom: 0, left: 8, right: 8 }}
            style={styles.action}
          >
            <Text variant="subheadline.strong" color="accent">
              {t`Send a new code`}
            </Text>
          </PressableScale>
        )}
        <PressableScale
          onPress={onBack}
          disabled={view.status === "checking" || view.status === "right"}
          accessibilityLabel={t`Wrong email? Go back and change it`}
          hitSlop={{ top: 0, bottom: 0, left: 8, right: 8 }}
          style={styles.action}
        >
          <Text variant="subheadline.strong" color="secondary">
            {t`Wrong email?`}
          </Text>
        </PressableScale>
      </View>
    </>
  );
}

/**
 * The welcome heading. Where the hidden entry is offered it also takes ten quick taps (core/diagnostics/taps.ts) and an accessibility action
 * of its own, so a screen reader reaches it from the actions list; in the desktop window ten clicks, or ten presses of Enter once it has the
 * keyboard's focus (the web has no actions list). Anywhere else it is the plain heading it always was.
 */
function EntryHeading({ title, onEntry }: { title: string; onEntry: (() => void) | undefined }) {
  const taps = useRef<Taps>(NO_TAPS);
  if (onEntry === undefined) {
    return <BrandHeading title={title} lede={COPY.lede} size="compact" align="center" />;
  }
  const tap = () => {
    const next = tapped(taps.current, Date.now(), TAPS_TO_OPEN);
    taps.current = next.taps;
    if (next.opens) onEntry();
  };
  return (
    <Pressable
      onPress={tap}
      style={styles.entry}
      accessibilityRole="header"
      accessibilityActions={[{ name: ENTRY_ACTION, label: SERVER_WORDS.entry }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === ENTRY_ACTION) onEntry();
      }}
    >
      <BrandHeading title={title} lede={COPY.lede} size="compact" align="center" />
    </Pressable>
  );
}

const ENTRY_ACTION = "ownServer";

/** The server this install is pinned to, under the heading: its address and the first group of its fingerprint, and the two ways on. */
function ServerLabel({ pinned }: { pinned: NonNullable<SignInServer["pinned"]> }) {
  return (
    <View style={styles.server}>
      <Text variant="footnote" color="secondary" align="center" accessibilityLabel={SERVER_WORDS.label(pinned.address, pinned.group)}>
        {`${pinned.address} · ${pinned.group}`}
      </Text>
      <View style={styles.serverActions}>
        <Pressable accessibilityRole="button" onPress={pinned.onChange} style={styles.quiet}>
          <Text variant="footnote" color="tertiary">
            {SERVER_WORDS.change}
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityHint={SERVER_WORDS.leaveHint} onPress={pinned.onLeave} style={styles.quiet}>
          <Text variant="footnote" color="tertiary">
            {SERVER_WORDS.leave}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // the plain heading's cursor: the web gives a pressable a pointer, which would show where a mouse hovers that the heading hides a way in
  entry: { cursor: "auto" },
  server: { alignItems: "center", gap: 2, marginTop: 6 },
  serverActions: { flexDirection: "row", gap: 16 },
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  reason: { marginTop: 16 },
  // 72 above the plate: the whole companion sits on its edge without crowding the lede (as the phone step)
  fieldBlock: { marginTop: 28 },
  emptyPlate: { minHeight: 64, borderRadius: radius.bubble, borderCurve: "continuous", justifyContent: "center", paddingHorizontal: 18 },
  note: { marginTop: 14, minHeight: 36 },
  noteRow: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  noteIcon: { marginTop: 2 },
  noteText: { flex: 1 },
  quiet: { minHeight: layout.hit, justifyContent: "center", marginTop: 4 },
  env: { marginTop: 8 },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  trayBlock: { marginTop: 24 },
  tray: { padding: TRAY_PAD, borderRadius: radius.panel, borderCurve: "continuous" },
  message: { marginTop: 14, minHeight: 20 },
  centred: { justifyContent: "center" },
  actions: { marginTop: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  action: { minHeight: layout.hit, justifyContent: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
});
