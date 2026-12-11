/**
 * Haptic tokens. One table, used everywhere.
 *
 * Backend: the design names react-native-pulsar (worklet-callable). It is not in this prototype's
 * fixed binary, so every token maps to its documented expo-haptics fallback. From a worklet, call
 * `scheduleOnRN(haptic, 'select')`. Web: no-op (no haptics on web).
 *
 * Rules: one haptic per user action, on the frame of the visual cause, never the only feedback.
 */
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

export type HapticToken = "select" | "commit" | "arm" | "heavy" | "wake" | "seal" | "success" | "warning" | "error";

/** The platform level on Android; 0 elsewhere (as fx/glass/tier.ts, which imports @/design, so it can't be shared). */
const ANDROID_API = Platform.OS === "android" ? Number(Platform.Version) || 0 : 0;
const A = Haptics.AndroidHaptics;
const android = (t: Haptics.AndroidHaptics) => () => Haptics.performAndroidHapticsAsync(t);
// SEGMENT_TICK is API 34+ and CONFIRM/REJECT 30+: below them expo-haptics throws (select's tick was silent; the catch hid it), so the
// same effects by older names: CONTEXT_CLICK plays SEGMENT_TICK's tick, VIRTUAL_KEY the click, LONG_PRESS the heavy click.
const TICK = ANDROID_API >= 34 ? A.Segment_Tick : A.Context_Click;
const CONFIRM = ANDROID_API >= 30 ? A.Confirm : A.Virtual_Key;
const REJECT = ANDROID_API >= 30 ? A.Reject : A.Long_Press;

// Android plays the system's constants (View.performHapticFeedback): crisp, and they follow the Touch feedback setting, where
// impactAsync, notificationAsync and selectionAsync play Vibrator waveforms that buzz and ignore it.
const run: Record<HapticToken, () => Promise<void>> = {
  /** Segment/dial detents, chips, picker ticks, cards dealt (<= 3 per deal). */
  select: Platform.OS === "android" ? android(TICK) : () => Haptics.selectionAsync(),
  /** Send, Allow (non-money), swipe armed, sheet detent catch, snap home, Undo. */
  commit: Platform.OS === "android" ? android(A.Virtual_Key) : () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  /** Slide-to-approve armed at 92% (the key turn). */
  arm: Platform.OS === "android" ? android(A.Long_Press) : () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
  /** Destructive commit, take the wheel, keys fuse into the shield, press-and-hold opens a menu. */
  heavy: Platform.OS === "android" ? android(A.Long_Press) : () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  /** The hedgehog's eyes open (Arrival, unseal). Pulsar: transient at 0.6. */
  wake: Platform.OS === "android" ? android(A.Context_Click) : () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  /** The lock lands when the pod seals. Pulsar: transient + 90 ms tail. */
  seal: Platform.OS === "android" ? android(A.Long_Press) : () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
  /** Biometric success, import finished, milestone, saved. */
  success: Platform.OS === "android" ? android(CONFIRM) : () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  /** Takeover needed, unlock you didn't start, entering Transcendence. */
  warning: Platform.OS === "android" ? android(REJECT) : () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
  /** Biometric failed, wrong code, refused. */
  error: Platform.OS === "android" ? android(REJECT) : () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

/** Fire a haptic token. Safe to call anywhere on the JS thread; silent on web and on failure. */
export function haptic(token: HapticToken): void {
  if (Platform.OS === "web") return;
  run[token]().catch(() => {});
}
