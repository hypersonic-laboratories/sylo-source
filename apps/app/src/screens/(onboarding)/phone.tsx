/**
 * Phone. Design intent:
 *  1. One job: a number, then you're in. The plate is the hero; everything else is quiet around it.
 *  2. The plate shows the whole number before you type it: the country's example number sits in the
 *     field as a ghost in the right grouping. It's the placeholder, so it goes as you start typing
 *     (the founder: the grey rest of the number read as a placeholder that wouldn't go away; the same
 *     reading on a phone, so the phone app changes with the web); your digits keep its grouping and
 *     its size, so nothing reflows as you type.
 *  3. The companion is small and modest: it peeks over the plate's top edge once, then
 *     follows the caret with a head tilt (caret-follow, ±GAZE° on `follow`). Not a consent surface.
 *  4. Country is one tap: flag + calling code, a native form sheet with search, Canada/US first,
 *     default from the device region. A pasted "+44 …" switches the country by itself.
 *  5. The privacy line is the literal claim and stays visible, swapping with an error
 *     in place (swap 150, gap 50, 8 pt) so the layout never jumps.
 *  6. Ink Continue rides the keyboard frame-exactly (keyboard-controller sticky view); it looks
 *     unavailable until the number is plausible but still answers: a press then shows the error,
 *     speaks it and puts you back in the field (validate on submit). Busy keeps its label.
 *  7. First step: never auto-focus (the keyboard would cover the promise).
 *  8. Motion budget: typing is 100+/day, so no per-key motion; the only moments are the peek
 *     (rare, once) and the error swap (state). Reduce Motion keeps fades, drops travel.
 *  9. Dark first: plate on bg.surface with the field rim; one light (the pod ring), nothing moving.
 * 10. Dev: ?state=empty|filled|typing|invalid|busy|picker (typing: the number in, the keyboard up),
 *     ?autoplay=1 (types a number, continues to /code),
 *     &rm=1 forces Reduce Motion.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { LayoutAnimationConfig, useSharedValue, withDelay, withSequence, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { sendCode } from "@/auth/phone";
import type { AuthFailure } from "@/auth/types";
import { announce, distance, haptic, layout, ms, springs, useReducedMotion, useTheme } from "@/design";
import { AgreeLine } from "@/features/onboarding/AgreeLine";
import { countryFor, deviceRegion } from "@/features/onboarding/phone/countries";
import { isComplete, isPlausible } from "@/features/onboarding/phone/format";
import { PhoneField } from "@/features/onboarding/phone/PhoneField";
import { GAZE, KEY_CLEAR, nudgeMascot, QUIZ, StepMascot } from "@/features/onboarding/StepMascot";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { STEP_ROUTE, useOnboarding } from "@/state/onboarding";
import { BrandHeading, Button, StatusVeil, Text, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";

type DevState = "empty" | "filled" | "typing" | "invalid" | "busy" | "picker";

/** Mock (dev, EXPO_PUBLIC_SYLO_MOCK=1): how long "sending the code" takes. */
const SEND_MS = 900;
/** What a failed send says, in the error line's own slot, by what went wrong. */
function sendErrorWords(failure: AuthFailure): string {
  switch (failure) {
    case "invalid_number":
      return t`That number doesn’t look right. Check it and try again.`;
    case "region":
      return t`Sylo can’t text numbers in that country yet.`;
    case "too_many":
      return t`Too many tries for this number. Wait a while, then try again.`;
    case "network":
      return t`Can’t reach Sylo. Check your connection and try again.`;
    default:
      return t`We couldn’t send a code just now. Try again in a moment.`;
  }
}
const COPY = {
  // the site sentence, whole: the phone-hash claim says exactly what the website says
  get privacy() {
    return t`We text you a code. We keep only a one-way hash of your number, used to stop spam accounts.`;
  },
  get invalid() {
    return t`That number doesn’t look right. Check it and try again.`;
  },
};

export default function Phone() {
  useLanguageUpdates();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const reduced = useReducedMotion();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; rm?: string }>();
  const dev = __DEV__ ? (params.state as DevState | undefined) : undefined;
  const autoplay = __DEV__ && params.autoplay === "1";
  useDevReduceMotion(params.rm);

  const store = useOnboarding();
  const country = countryFor(store.countryCode);
  const [digits, setDigits] = useState(() => {
    if (dev === "filled" || dev === "typing" || dev === "busy") return countryFor(store.countryCode).example ?? "";
    if (dev === "invalid") return "0125550123";
    if (dev === "empty" || autoplay) return "";
    return store.phone;
  });
  const [busy, setBusy] = useState(dev === "busy");
  // the footer's height (Continue grows with Dynamic Type); with the keyboard up, this much of it
  // stands above the keyboard (its bottom padding sinks under it by the sticky offset)
  const [footerH, setFooterH] = useState(12 + layout.control + Math.max(insets.bottom, 16));
  const footerOpen = footerH - Math.max(0, insets.bottom - 12);
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  const plausible = isPlausible(country, digits);
  // shown once the number is long enough to judge, or when you press Continue anyway
  const [tried, setTried] = useState(false);
  // a send that failed says why in the same line; typing again clears it
  const [sendError, setSendError] = useState<string | null>(null);
  const showError = !!sendError || (!plausible && (isComplete(country, digits) || (tried && digits.length > 0)));
  const errorText = sendError ?? COPY.invalid;

  // Default region from the device, once, before anything is typed.
  useEffect(() => {
    if ((!store.phone && !dev) || dev === "empty" || autoplay) store.set({ countryCode: deviceRegion() });
    if (dev === "invalid") store.set({ countryCode: "US" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── caret-follow: Sylo looks along the plate as the number grows (head ±GAZE°, `follow`)
  const tilt = useSharedValue(0);
  const hop = useSharedValue(0);
  const max = country.max ?? 12;
  const caretTilt = focused || dev === "filled" ? -GAZE + 2 * GAZE * Math.min(1, digits.length / max) : 0;
  const lastError = useRef(showError);
  // a small lift while digits are added, so it visibly follows along
  const lastDigits = useRef(digits.length);
  useEffect(() => {
    if (digits.length > lastDigits.current) nudgeMascot(hop, reduced);
    lastDigits.current = digits.length;
  }, [digits.length, hop, reduced]);
  useEffect(() => {
    if (showError && !lastError.current) return; // the wrong-number tilt below owns this change
    tilt.set(reduced ? caretTilt : withSpring(caretTilt, springs.follow));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caretTilt, reduced, tilt]);

  // ── wrong number: the head tilts once, quizzically (QUIZ),
  //    holds 650 ms, then glides back to the caret (as the code step does)
  useEffect(() => {
    // no haptic: this came from a keystroke, and typing never buzzes
    if (showError && !lastError.current) {
      if (!reduced) tilt.set(withSequence(withSpring(QUIZ, springs.snap), withDelay(ms(650), withSpring(caretTilt, springs.glide))));
      announce(errorText, { assertive: true, shownIn: "live-region" });
    }
    lastError.current = showError;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showError, reduced, tilt]);

  const send = () => {
    if (busy) return;
    if (!plausible) {
      // validate on submit: say what's wrong, next to where it broke, and put you back in the field
      setTried(true);
      if (showError) announce(errorText, { assertive: true, shownIn: "live-region" });
      else if (!digits.length) announce(t`Enter your number first.`, { assertive: true });
      input.current?.focus();
      return;
    }
    setBusy(true);
    setSendError(null);
    useOnboarding.getState().set({ phone: digits });
    const next = () => {
      const step = useOnboarding.getState().advance("phone");
      router.push(`${STEP_ROUTE[step]}${autoplay ? "?autoplay=1" : ""}` as Href);
    };
    if (MOCK) {
      sendTimer.current = setTimeout(next, ms(SEND_MS));
      return;
    }
    // the real thing: Google texts the code (an invisible reCAPTCHA on the web, the device's own attestation on a phone)
    sendCode(country, digits).then(
      () => {
        if (alive.current) next();
      },
      (e: { failure?: AuthFailure }) => {
        if (!alive.current) return;
        const message = sendErrorWords(e.failure ?? "unknown");
        setBusy(false);
        setSendError(message);
        announce(message, { assertive: true, shownIn: "live-region" });
        input.current?.focus();
      },
    );
  };

  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sendTimer.current) clearTimeout(sendTimer.current);
    },
    [],
  );

  // why: busy ends when you come back (Wrong number?), not mid-push, so the leaving page never flickers
  useFocusEffect(
    useCallback(() => {
      if (dev !== "busy") setBusy(false);
    }, [dev, setBusy]),
  );

  const openPicker = () => {
    if (!busy) router.push("/country");
  };
  // the number is the sample-data walk's first step: a way back only where the page was opened from somewhere
  const [canBack] = useState(() => router.canGoBack());
  const back = canBack ? () => router.back() : undefined;
  // a wide web window: one centred composition, Continue under the plate (features/onboarding/wide)
  const wide = useWideStep();

  // ── dev: open the sheet, or type a number like a person would
  useEffect(() => {
    if (!__DEV__) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (dev === "picker") timers.push(setTimeout(openPicker, 700));
    if (dev === "typing") timers.push(setTimeout(() => input.current?.focus(), 600));
    if (autoplay) {
      const target = countryFor(deviceRegion()).example ?? "4155550132";
      timers.push(setTimeout(() => input.current?.focus(), 900));
      let t = 1500;
      for (let i = 1; i <= target.length; i++) {
        // why: a human rhythm (groups of three, a beat after each) reads better in a recording than a metronome
        t += 120 + (i % 3 === 0 ? 140 : 0);
        timers.push(setTimeout(() => setDigits(target.slice(0, i)), t));
      }
      timers.push(
        setTimeout(() => {
          haptic("commit");
          setBusy(true);
          useOnboarding.getState().set({ phone: target });
        }, t + 700),
      );
      timers.push(
        setTimeout(
          () => {
            useOnboarding.getState().advance("phone");
            router.push("/phone-code?autoplay=1");
          },
          t + 700 + SEND_MS,
        ),
      );
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const travel = reduced ? 0 : distance.base;
  const enter = swapEnter(travel);
  const swapOut = swapExit(travel);
  const button = (
    <Button
      label={t`Continue`}
      onPress={send}
      loading={busy}
      dimmed={!plausible}
      accessibilityHint={plausible ? t`Continues to the code step` : t`Enter your full number first`}
    />
  );
  // Continue is the agreement: the line sits right under it, in the same place in both layouts
  const under = (
    <View>
      {button}
      <AgreeLine />
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.bg.canvas }]}>
      {/* why keyboard-aware: at accessibility sizes the heading pushes the plate under the keyboard
          and Continue; this scrolls it into view, and does nothing when it already shows */}
      <KeyboardAwareScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: 24 }, wide && WIDE.top]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentInsetAdjustmentBehavior={NEVER_INSET}
        // why the plate's height: the scroll aims at the caret (mid-plate), so this keeps the whole
        // plate in view above Continue
        bottomOffset={KEY_CLEAR + footerOpen}
      >
        <View style={styles.column}>
          <StepTop onBack={back} />

          <StepMascot tilt={tilt} hop={hop} rise={!dev || dev === "empty"} tucked={focused} />
          <BrandHeading
            eyebrow={t`Sign in`}
            size="compact"
            // "you’re in." held together: on a wide window the title never ends on "in." alone
            title={t`Your number, then you’re\u00A0in.`}
            lede={t`Next, a 6‑digit code makes sure it’s you.`}
            // a wide web window: the composition dead centre (the founder), its words centred over the plate
            align="center"
          />

          <View style={styles.fieldBlock}>
            <PhoneField
              ref={input}
              country={country}
              digits={digits}
              onChange={({ country: next, digits: d }) => {
                if (busy) return; // why: stays editable while sending, so the keyboard (and Continue on it) never drops mid-request
                if (next.iso !== country.iso) store.set({ countryCode: next.iso });
                setDigits(d);
                if (tried) setTried(false); // the error waits until the number is long enough again
                if (sendError) setSendError(null);
              }}
              onPressCountry={openPicker}
              invalid={showError}
              forceFocus={dev === "filled"}
              onFocusChange={setFocused}
            />
            <View style={styles.note}>
              {/* the line the step opens on sits still as the page comes in; an error replaces it in place */}
              <LayoutAnimationConfig skipEntering>
                {showError ? (
                  <Animated.View key="error" entering={enter} exiting={swapOut} style={styles.noteRow}>
                    <SymbolView
                      name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
                      size={14}
                      tintColor={theme.colors.status.dangerText}
                      style={styles.noteIcon}
                    />
                    <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.noteText}>
                      {errorText}
                    </Text>
                  </Animated.View>
                ) : (
                  <Animated.View key="privacy" entering={enter} exiting={swapOut} style={styles.noteRow}>
                    <SymbolView
                      name={{ ios: "lock.shield", android: "shield_lock", web: "shield_lock" }}
                      size={14}
                      tintColor={theme.colors.text.tertiary}
                      style={styles.noteIcon}
                    />
                    <Text variant="footnote" color="tertiary" style={styles.noteText}>
                      {COPY.privacy}
                    </Text>
                  </Animated.View>
                )}
              </LayoutAnimationConfig>
            </View>
          </View>
          {wide ? <View style={WIDE.under}>{under}</View> : null}
        </View>
      </KeyboardAwareScrollView>
      <StatusVeil shown={scrolled} />
      {back ? <StepBack onBack={back} /> : null}

      {/* why: rides the keyboard frame-exactly; once open, the home-indicator inset is under the keyboard,
          so the gap above the keyboard tightens from the inset to 12 pt */}
      {wide ? null : (
        <KeyboardStickyView
          offset={{ closed: 0, opened: Math.max(0, insets.bottom - 12) }}
          onLayout={(e) => setFooterH(e.nativeEvent.layout.height)}
          style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}
        >
          <View style={styles.column}>{under}</View>
        </KeyboardStickyView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  fieldBlock: { marginTop: 28 },
  note: { marginTop: 14, minHeight: 36 },
  noteRow: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  noteIcon: { marginTop: 2 },
  noteText: { flex: 1 },
  // in the flow under the page (not over it): at large text sizes the words end above Continue
  // instead of running behind it; with the keyboard up it rides above it (KeyboardStickyView)
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
});
