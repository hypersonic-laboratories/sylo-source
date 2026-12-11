/**
 * Code, with the "OTP roll". Design intent:
 *  1. The six wells are the whole screen: recessed into one tray, read "123 456", the caret is ours.
 *  2. One hidden input owns the keyboard, paste and SMS autofill; the wells are a drawing of it.
 *  3. Typing is quiet: each digit rolls up out of its well on `settle`, nothing else moves.
 *     Autofill/paste is the one flourish: the six roll in at 40 ms, a ripple left to right.
 *  4. Wrong is calm, never a scold: the row shakes [0,−5,4,−2,0] in 300 ms, the digits drop out,
 *     the companion tilts its head, `error`, and the fix is said next to where it broke.
 *  5. Right is a seal, not a party: each well's outline draws closed in mint (150 + 50n ms), the
 *     companion hops once with `success` as the last outline closes, then we move on by ourselves.
 *  6. Honest timing: the checking beat is the (mock) server's answer, never a fake hold; the
 *     resend timer counts real seconds in tabular figures.
 *  7. The companion perches on the tray's edge exactly where it sat on the phone step (continuity).
 *  8. Second step: auto-focus on mount, during the push, so the keyboard handed over from the phone
 *     step never drops and comes back (KyKu waited 350 ms; that made the keyboard bounce here).
 *  9. Reduce Motion: no shake/roll/draw; digits and outlines crossfade, words carry the state:
 *     "Code confirmed." is said (and spoken) when it's right, never only the mint outlines.
 * 11. Honest: nothing is texted in this build, and the screen says so (lede + the prototype line with
 *     the code to use), as Keys and Kit do. The prototype line is the status line's resting words,
 *     right under the wells, so the number pad never covers the one thing you need to get past this
 *     step. Every status line is announced (iOS ignores liveRegion); the resting line is not.
 * 12. Accessibility sizes: the page scrolls the wells (and the line under them) above the keyboard.
 * 10. Dev: ?state=filled|wrong|right|resend|locked, ?autoplay=right|wrong|paste|1, &rm=1.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Platform, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { LayoutAnimationConfig, useSharedValue, withDelay, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { sendCode, verifyCode } from "@/auth/phone";
import type { AuthFailure } from "@/auth/types";
import { announce, distance, duration, ease, haptic, layout, ms, radius, springs, typeScale, useReducedMotion, useTheme } from "@/design";
import { backTo } from "@/features/onboarding/back-to";
import { countryFor } from "@/features/onboarding/phone/countries";
import { formatInternational } from "@/features/onboarding/phone/format";
import { mockResume, resendLeft } from "@/features/onboarding/resume-rules";
import { goOnAsRoot } from "@/features/onboarding/root-step";
import { nudgeMascot, QUIZ, StepMascot } from "@/features/onboarding/StepMascot";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type Mood, useCoverEyes } from "@/presence";
import { entryRoute, recordConsent, STEP_ROUTE, useOnboarding } from "@/state/onboarding";
import { BrandHeading, PressableScale, StatusVeil, Text, useScrolled } from "@/ui";
import { CodeField, type CodeStatus, codeGeometry, codeRightDoneMs, codeWrongDoneMs } from "@/ui/CodeField";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { useFontScale } from "../../ui/useFontScale";

type DevState = "filled" | "wrong" | "right" | "resend" | "locked";
type Autoplay = "right" | "wrong" | "paste" | "1";

const LENGTH = 6;
/** Mock (dev, EXPO_PUBLIC_SYLO_MOCK=1): the only right code. Never reachable in a production build. */
const MOCK_CODE = "123456";
/** Mock server round trip for a verify. */
const VERIFY_MS = 450;
/** Coming back to a confirmed step within this long of its moving on is an accident (a Back landing on the next step): it goes on again. */
const BACK_AGAIN_MS = 4000;
/** How long Back is held after the step has moved on (the next step is still opening). */
const BACK_HELD_MS = 1500;
const RESEND_S = 30;
const MAX_TRIES = 5;
const TRAY_PAD = 14;
/** Keyboard-aware scroll: room under the wells for the status line's first line (14 above it, air under). */
const MESSAGE_ROOM = 14 + 12;

const COPY = {
  get wrong() {
    return t`That code didn’t work. Check it and try again.`;
  },
  // why: tries reset only with a new code, so the fix is the new code, not waiting
  locked: (timer: boolean) => (timer ? t`Too many tries. Send a new code when the timer ends.` : t`Too many tries. Send a new code to try again.`),
  get checking() {
    return t`Checking…`;
  },
  get right() {
    return t`Code confirmed.`;
  },
  get resent() {
    return MOCK ? t`New code ready. In this prototype it’s still 123456.` : t`New code sent.`;
  },
  get expired() {
    return t`That code has expired. Send a new code.`;
  },
  get network() {
    return t`Can’t reach Sylo. Check your connection and try again.`;
  },
  get unavailable() {
    return t`We couldn’t check that code just now. Try again in a moment.`;
  },
  get resendFailed() {
    return t`We couldn’t send a new code just now. Try again in a moment.`;
  },
  get region() {
    return t`Sylo can’t text numbers in that country yet.`;
  },
  // the line's resting words: honest about this build, and the way past it
  get prototype() {
    return MOCK ? t`Prototype: no text is sent. Use 123456.` : t`The code can take a minute to arrive.`;
  },
};
type Tone = "danger" | "tertiary" | "success";

export default function Code() {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const reduced = useReducedMotion();
  const { width: winW } = useWindowDimensions();
  const fontScale = useFontScale();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; rm?: string }>();
  const dev = __DEV__ ? (params.state as DevState | undefined) : undefined;
  const autoplay = __DEV__ ? (params.autoplay as Autoplay | undefined) : undefined;
  useDevReduceMotion(params.rm);

  const phone = useOnboarding((s) => s.phone);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const country = countryFor(useOnboarding((s) => s.countryCode));
  const number = formatInternational(country, phone || country.example || "");

  const [code, setCode] = useState(dev === "filled" ? "123" : dev === "right" ? MOCK_CODE : "");
  const [status, setStatus] = useState<CodeStatus>(dev === "right" ? "right" : "idle");
  const [message, setMessage] = useState<string | null>(
    dev === "wrong" ? COPY.wrong : dev === "locked" ? COPY.locked(true) : dev === "right" ? COPY.right : null,
  );
  const [tone, setTone] = useState<Tone>(dev === "wrong" || dev === "locked" ? "danger" : dev === "right" ? "success" : "tertiary");
  const [tries, setTries] = useState(dev === "locked" ? MAX_TRIES : 0);
  // a code step reopened on a relaunch (sample data) carries on the countdown from when its code went out
  const [left, setLeft] = useState(() =>
    dev === "resend"
      ? 0
      : MOCK && !dev
        ? resendLeft(mockResume(useOnboarding.getState().codeSentAt, Date.now()) === null ? null : useOnboarding.getState().codeSentAt, Date.now(), RESEND_S)
        : RESEND_S,
  );
  const [mood, setMood] = useState<Mood>(dev === "right" ? "pleased" : "idle");
  // the code is private: the companion covers its eyes while the wells have the focus, until a right code lets it hop
  const [typing, setTyping] = useState(false);
  useCoverEyes((typing || dev === "filled") && status !== "right");
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // sample-data build: a relaunch while this code lives opens here, not on the welcome (features/onboarding/resume.ts); the first opening starts its clock
  useEffect(() => {
    if (!MOCK || dev) return;
    const s = useOnboarding.getState();
    if (mockResume(s.codeSentAt, Date.now()) === null) s.set({ codeSentAt: Date.now() });
  }, [dev]);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const nextHref = useRef<Href | null>(null);
  const advancedAt = useRef(0);
  const later = (fn: () => void, wait: number) => timers.current.push(setTimeout(fn, ms(wait)));
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const locked = tries >= MAX_TRIES;
  // a wide web window: the step is one centred composition (it has no pinned button to move)
  const wide = useWideStep();
  const column = Math.min(winW - layout.gutter.compact * 2, layout.onboardingColumn);
  // why the wells' height too: the keyboard-aware scroll aims at the caret, which in the hidden input
  // sits near the wells' top, so the room asked for is the wells plus the status line under them
  const scrollRoom = codeGeometry(column - TRAY_PAD * 2, LENGTH).h + MESSAGE_ROOM + Math.ceil(typeScale.footnote.lineHeight * fontScale);

  // ── companion
  const tilt = useSharedValue(0);
  const hop = useSharedValue(0);
  // a small lift while digits are added, so it visibly follows along (the last one is the seal's: status right)
  const lastLength = useRef(code.length);
  useEffect(() => {
    if (code.length > lastLength.current && status !== "right") nudgeMascot(hop, reduced);
    lastLength.current = code.length;
  }, [code.length, hop, reduced, status]);

  // every status line is spoken: errors at once, the rest politely
  const say = (text: string, kind: Tone) => {
    setTone(kind);
    setMessage(text);
    announce(text, { assertive: kind === "danger", shownIn: "live-region" });
  };

  const verify = (value: string) => {
    setStatus("checking");
    say(COPY.checking, "tertiary");
    if (MOCK) {
      later(() => (value === MOCK_CODE ? right(false) : wrong()), VERIFY_MS);
      return;
    }
    verifyCode(value).then(
      ({ returning }) => {
        if (alive.current) right(returning);
      },
      (e: { failure?: AuthFailure }) => {
        if (!alive.current) return;
        switch (e.failure) {
          case "wrong_code":
            return wrong();
          case "too_many":
            // Google has stopped counting for us: the fix is a new code, later
            return wrong(COPY.locked(left > 0), MAX_TRIES);
          case "expired":
            // the code ran out (or the page was reloaded and forgot it): a new code is the only way on
            setLeft(0);
            return wrong(COPY.expired, 0);
          case "network":
            return wrong(COPY.network, 0);
          default:
            return wrong(COPY.unavailable, 0);
        }
      },
    );
  };

  /** `message`/`count`: what to say, and how many tries it uses (a dropped connection uses none). */
  const wrong = (message: string | null = null, count = 1) => {
    setStatus("wrong");
    haptic("error"); // the causal frame: the shake starts now
    const n = count >= MAX_TRIES ? MAX_TRIES : tries + count;
    setTries(n);
    say(message ?? (n >= MAX_TRIES ? COPY.locked(left > 0) : COPY.wrong), "danger");
    if (!reduced) {
      // why: a quizzical head tilt (QUIZ), held a beat, then back softly
      tilt.set(withSequence(withSpring(QUIZ, springs.snap), withDelay(ms(650), withSpring(0, springs.glide))));
    }
    later(() => {
      setCode("");
      setStatus("idle");
    }, codeWrongDoneMs(LENGTH));
  };

  const right = (returning: boolean) => {
    setStatus("right");
    // in words too, at the same moment as the outlines (never state by colour and motion alone)
    say(COPY.right, "success");
    later(() => {
      haptic("success"); // on the frame the last outline closes
      setMood("pleased");
      if (!reduced) hop.set(withSequence(withTiming(-distance.base, { duration: ms(duration.quick), easing: ease.out }), withSpring(0, springs.plush)));
    }, codeRightDoneMs(LENGTH));
    later(() => {
      if (dev === "right") return;
      useOnboarding.getState().set({ codeSentAt: null });
      input.current?.blur();
      if (returning) {
        // someone who has named their Sylo before goes straight to Chat (the server told us who they are); signing in is the agreement here too
        recordConsent({ egg: false });
        useOnboarding.getState().set({ phone: "", step: "done", onboarded: true });
        goOnAsRoot(entryRoute(useOnboarding.getState()), router);
        return;
      }
      // signing in is the agreement ("By continuing, you agree to the Terms and Privacy Policy" under the number's Continue)
      recordConsent();
      const step = useOnboarding.getState().advance("code");
      useOnboarding.getState().set({ phone: "" }); // why: the number is kept only until verified (state/onboarding)
      const to = `${STEP_ROUTE[step]}${autoplay === "1" ? "?autoplay=1" : ""}`;
      nextHref.current = to as Href;
      advancedAt.current = Date.now();
      // signing in is behind them now: the next step is the walk's root, and Back never comes back to a confirmed code
      goOnAsRoot(to, router);
    }, codeRightDoneMs(LENGTH) + 520);
  };

  // Back landing on the next step as it opens (the keyboard's own Back arrives just as the step moves on) pops it and leaves this one
  // on "Code confirmed" with nothing left to do: coming back to a confirmed step goes on again at once, or, after a while, starts the
  // entry over (never a step that ignores every tap)
  const statusRef = useRef(status);
  statusRef.current = status;
  // Back does nothing while a code is being checked and the step is moving on (and for a moment after it has): the keyboard's own Back
  // lands in that window, and on Android a Back as the next step opens closes the app (or pops that step again)
  useEffect(() => {
    // the hardware Back is Android's (the web has none: the listener is not supported there)
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      const s = statusRef.current;
      if (s === "checking") return true;
      if (s === "right") return advancedAt.current === 0 || Date.now() - advancedAt.current < BACK_HELD_MS;
      // opened by a relaunch there is no step beneath to pop: Back goes to the number, as the arrow does, instead of out of the app
      if (!router.canGoBack()) {
        backRef.current();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, []);
  useFocusEffect(
    useCallback(() => {
      const to = nextHref.current;
      if (statusRef.current !== "right" || !to) return;
      if (Date.now() - advancedAt.current < BACK_AGAIN_MS) {
        router.push(to);
        return;
      }
      timers.current.forEach(clearTimeout);
      nextHref.current = null;
      setCode("");
      setStatus("idle");
      setMessage(null);
      setTone("tertiary");
      setMood("idle");
      input.current?.focus();
    }, []),
  );

  const onChange = (next: string) => {
    if (status === "checking" || status === "right" || locked) return;
    if (message && tone === "danger") setMessage(null);
    setCode(next);
    if (next.length === LENGTH) verify(next);
  };

  // ── resend countdown (real seconds)
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  const resend = () => {
    if (MOCK) {
      useOnboarding.getState().set({ codeSentAt: Date.now() });
      setLeft(RESEND_S);
      setTries(0);
      say(COPY.resent, "tertiary");
      input.current?.focus();
      return;
    }
    // the number lives in memory only: a reload at this step has forgotten it, so ask for it again
    if (!phone) {
      router.replace("/phone" as Href);
      return;
    }
    setLeft(RESEND_S);
    sendCode(country, phone).then(
      () => {
        if (!alive.current) return;
        setTries(0);
        setCode("");
        setStatus("idle");
        say(COPY.resent, "tertiary");
        input.current?.focus();
      },
      (e: { failure?: AuthFailure }) => {
        if (!alive.current) return;
        setLeft(0);
        say(
          e.failure === "network"
            ? COPY.network
            : e.failure === "region"
              ? COPY.region
              : e.failure === "too_many"
                ? t`Too many tries for this number. Wait a while, then try again.`
                : COPY.resendFailed,
          "danger",
        );
      },
    );
  };

  // opened by a relaunch there is nothing beneath: Back goes to the number, and the code is let go
  const backRef = useRef(() => {});
  const back = () => {
    useOnboarding.getState().set({ codeSentAt: null });
    if (router.canGoBack()) router.back();
    else backTo("/phone");
  };
  // the code being checked, or confirmed and going on: no way back for now (Back stays, faded, as on the email sign-in)
  const busy = status === "checking" || status === "right";
  backRef.current = back;

  // the dev script calls the latest handler (it closes over status/tries)
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });

  // ── second step: focus on mount (keyboard continuity across the push); dev scripts
  useEffect(() => {
    const t: ReturnType<typeof setTimeout>[] = [];
    if (!dev || dev === "resend" || dev === "wrong") input.current?.focus();
    if (__DEV__ && autoplay) {
      const typed = autoplay === "wrong" ? "123450" : MOCK_CODE;
      if (autoplay === "paste" || autoplay === "1") {
        // SMS autofill delivers all six at once
        t.push(setTimeout(() => onChangeRef.current(MOCK_CODE), 1400));
      } else {
        for (let i = 1; i <= LENGTH; i++) {
          // why: a person's rhythm, a beat at the 3|3 break
          const at = 1100 + i * 230 + (i > 3 ? 160 : 0);
          t.push(setTimeout(() => onChangeRef.current(typed.slice(0, i)), at));
        }
      }
    }
    return () => t.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, "0");

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      {/* why keyboard-aware: at accessibility sizes the heading pushes the wells under the number
          pad; this scrolls them (and the line under them) into view, and does nothing when they fit */}
      <KeyboardAwareScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: insets.bottom + 24 }, wide && WIDE.top]}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior={NEVER_INSET}
        bottomOffset={scrollRoom}
      >
        <View style={styles.column}>
          <StepTop onBack={back} hidden={busy} />

          {/* honest in this build: nothing is texted yet (every claim literally true) */}
          {/* a wide web window: the composition dead centre (the founder), its words centred over the wells */}
          <StepMascot tilt={tilt} hop={hop} mood={mood} tucked={typing || dev === "filled"} />
          <BrandHeading
            eyebrow={t`Sign in`}
            size="compact"
            title={t`Check your messages.`}
            lede={
              MOCK
                ? t`In the real app, I’ll text a 6‑digit code to ${number}.`
                : phone
                  ? t`I texted a 6‑digit code to ${number}.`
                  : t`Enter the 6‑digit code we texted you.`
            }
            align="center"
          />

          <View style={styles.trayBlock}>
            <View style={[styles.tray, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
              <CodeField
                ref={input}
                value={code}
                onChangeText={onChange}
                width={column - TRAY_PAD * 2}
                length={LENGTH}
                status={status}
                // why: right/checking are ignored in onChange instead of disabling the input, so the keyboard
                // holds still while the outlines draw; it leaves with the push
                editable={!locked}
                forceFocus={dev === "filled"}
                onFocusChange={setTyping}
              />
            </View>
          </View>

          <View style={styles.message}>
            {/* at rest the line says how to get past this step in the preview; a status replaces it in
                place and it returns when the status clears (seeded lines sit still at mount) */}
            <LayoutAnimationConfig skipEntering>
              <Animated.View
                key={message ?? "prototype"}
                entering={swapEnter(reduced ? 0 : distance.base)}
                exiting={swapExit(reduced ? 0 : distance.base)}
                style={[styles.messageRow, wide && styles.centred]}
              >
                {message && tone === "danger" ? (
                  <SymbolView
                    name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
                    size={14}
                    tintColor={c.status.dangerText}
                    style={styles.icon}
                  />
                ) : message && tone === "success" ? (
                  <SymbolView
                    name={{ ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" }}
                    size={14}
                    tintColor={c.status.successText}
                    style={styles.icon}
                  />
                ) : null}
                <Text
                  variant="footnote"
                  color={message ? tone : "tertiary"}
                  accessibilityRole={message && tone === "danger" ? "alert" : undefined}
                  accessibilityLiveRegion={!message ? "none" : tone === "danger" ? "assertive" : "polite"}
                  align={wide ? "center" : undefined}
                  style={wide ? null : styles.messageText}
                >
                  {message ?? COPY.prototype}
                </Text>
              </Animated.View>
            </LayoutAnimationConfig>
          </View>

          <View style={styles.actions}>
            {left > 0 ? (
              <View style={styles.action} accessible accessibilityLabel={t`You can ask for a new code in ${left} seconds`}>
                <Text variant="subheadline" color="tertiary" style={styles.tabular}>
                  {t`Send a new code in ${mm}:${ss}`}
                </Text>
              </View>
            ) : (
              <PressableScale
                onPress={resend}
                haptic="commit"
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
              onPress={back}
              disabled={busy}
              accessibilityLabel={t`Wrong number? Go back and change it`}
              hitSlop={{ top: 0, bottom: 0, left: 8, right: 8 }}
              style={styles.action}
            >
              <Text variant="subheadline.strong" color="secondary">
                {t`Wrong number?`}
              </Text>
            </PressableScale>
          </View>
        </View>
      </KeyboardAwareScrollView>
      <StatusVeil shown={scrolled} />
      <StepBack onBack={back} hidden={busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  trayBlock: { marginTop: 24 },
  tray: { padding: TRAY_PAD, borderRadius: radius.panel, borderCurve: "continuous" },
  message: { marginTop: 14, minHeight: 20 },
  // no inner padding: secondary rows start on the same 16 pt gutter as the heading and the tray
  messageRow: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  icon: { marginTop: 2 },
  messageText: { flex: 1 },
  centred: { justifyContent: "center" },
  // why wrap and a gap: in Korean and Spanish the two lines are longer than in English, and ran into each other on a narrow phone
  actions: { marginTop: 10, flexDirection: "row", flexWrap: "wrap", columnGap: 12, justifyContent: "space-between", alignItems: "center" },
  action: { minHeight: layout.hit, justifyContent: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
});
