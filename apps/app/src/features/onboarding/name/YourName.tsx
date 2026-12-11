/**
 * Your name: the first half of Make it yours (screens/(onboarding)/name.tsx), right after the egg hatched and before the page with the Sylo's
 * name and look, asked only while no name for the person is known on this device. Your Sylo has no name yet, so it asks simply: "What should I call you?"
 *
 *   What should I call you?                  the heading, in your Sylo's voice
 *            (your Sylo, waving)              the pod, as on the name half
 *   ┌───────────── Hamed ─────────────┐      the plate: one ordinary field
 *   [ Nice to meet you, Hamed ]               the button says the consequence, from your Sylo's side
 *
 * One ordinary field (the app's body size), no suggestions, no reveal: it is theirs, so it is simply taken. The button is dimmed until a name is typed, and a tap then
 * asks for one (the field takes focus). On it, the name goes to the store, your Sylo is pleased, and the step goes on to naming it (the
 * store sends the name with the profile once its name and look are given, auth/profile.ts, so your Sylo calls them by it from its first turn, its
 * greeting in Chat included). Settings → Your name changes it later (features/settings/YourNameScreen.tsx).
 *
 * Keyboard and composition are the name half's (NameStage). Reduce Motion: the wave is a still (the pod's own).
 * Dev: ?state=you|you-typing|you-long, ?autoplay=1 (types Hamed, says hello, goes on to the name), &rm=1.
 *
 * A hook, not a screen: it gives the step this half's words (the heading, the plate, the button) to put on the one stage both halves share
 * (screens/(onboarding)/name.tsx), so the creature and the keyboard's lift stay as this half gives way to the next. As a screen of its own it
 * took its stage with it, and the next half mounted another: a second pod, and a page that jumped with the keyboard still up (./halves.ts).
 */
import { useLingui } from "@lingui/react/macro";
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { Keyboard, StyleSheet, type TextInput } from "react-native";

import { announce, haptic, useTheme } from "@/design";
import type { Mood } from "@/presence";
import { prefetchStills } from "@/presence/media/prefetch";
import { SPECIES } from "@/presence/rig/species";
import { useOnboarding, usePersonName } from "@/state/onboarding";
import { Button } from "@/ui";

import { NamePlate } from "./NamePlate";
import { cleanPersonName, fieldWithHeardName, MAX_PERSON_NAME, meetLabel } from "./names";

export type YourNameDevState = "you" | "you-typing" | "you-long";

// Dev demo states: names a person might give, the longest at the limit.
const DEV_VALUES: Partial<Record<YourNameDevState, string>> = {
  "you-typing": "Hamed",
  "you-long": "Maria Fernanda González Rodríguez",
};

export type YourNameProps = {
  /** The step asks your name at all (it isn't known on this device): where it doesn't, the half is never shown and does nothing. */
  asked: boolean;
  /** This half is the one on the stage. */
  shown: boolean;
  /** The name is taken: on to naming your Sylo, on the same step. */
  onDone: () => void;
  dev?: YourNameDevState;
  autoplay?: boolean;
};

/** This half's words, for the stage both halves share (NameStage). */
export type YourNameHalf = {
  eyebrow: string;
  title: string;
  /** The plate. */
  entry: ReactNode;
  /** The button says the consequence, from your Sylo's side. */
  button: ReactNode;
  /** Your Sylo while it asks: pleased once it has met you. */
  mood: Mood;
  /** Whether it waves as it asks (a long name's dev state holds still). */
  waves: boolean;
  podLabel: string;
  /** Lets go of the field (Back from the half). */
  blur: () => void;
};

export function useYourName({ asked, shown, onDone, dev, autoplay = false }: YourNameProps): YourNameHalf {
  const { t: say } = useLingui();
  const [value, setValue] = useState(() => {
    if (dev && DEV_VALUES[dev]) return DEV_VALUES[dev]!;
    if (dev === "you" || autoplay) return "";
    return useOnboarding.getState().personName?.trim() ?? "";
  });
  const [pleased, setPleased] = useState(false);
  // come back to (Back from the other half): it asks again as it first did, not still pleased from the last time
  const [wasShown, setWasShown] = useState(shown);
  if (shown !== wasShown) {
    setWasShown(shown);
    if (shown) setPleased(false);
  }
  // why: the name said in chat arrives after this step mounted; it fills the field only while nobody has typed in it
  const heard = usePersonName();
  const touched = useRef(false);
  useEffect(() => {
    setValue((now) => fieldWithHeardName({ value: now, touched: touched.current, fixed: dev !== undefined || autoplay }, heard));
  }, [heard, dev, autoplay]);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // the page after this one shows every creature in its look row: on the web each is a file to fetch, so they are warmed while your name is
  // asked, and the row comes in whole instead of as bare circles (presence/media/prefetch.ts)
  const { isDark } = useTheme();
  useEffect(() => {
    if (!asked) return;
    prefetchStills(
      SPECIES.map((each) => each.id),
      "idle",
      isDark ? "dark" : "light",
    );
  }, [asked, isDark]);

  const name = cleanPersonName(value);
  const blur = () => {
    input.current?.blur();
    Keyboard.dismiss();
  };

  // why: one press, one push (a double tap must not stack the next step twice)
  const leaving = useRef(false);
  const confirm = () => {
    if (!name) {
      // nothing to meet yet: the field asks for it
      announce(say`Type your name first.`);
      input.current?.focus();
      return;
    }
    if (leaving.current) return;
    leaving.current = true;
    setTimeout(() => (leaving.current = false), 800);
    useOnboarding.getState().set({ personName: name });
    blur();
    // a real event: it just met you
    haptic("success");
    setPleased(true);
    onDone();
  };

  // the dev script calls the latest handler (it closes over the name typed so far)
  const confirmRef = useRef(confirm);
  useEffect(() => {
    confirmRef.current = confirm;
  });

  // ── dev: headless states and the autoplay script (only where the step opens on this half)
  useEffect(() => {
    if (!__DEV__ || !asked || !shown) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (dev === "you-typing" || dev === "you-long") timers.push(setTimeout(() => input.current?.focus(), 600));
    if (autoplay) {
      timers.push(setTimeout(() => input.current?.focus(), 900));
      const word = "Hamed";
      let t = 1400;
      for (let i = 1; i <= word.length; i++) {
        t += 170;
        timers.push(setTimeout(() => setValue(word.slice(0, i)), t));
      }
      timers.push(setTimeout(() => confirmRef.current(), t + 900));
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    eyebrow: say`Make it yours`,
    // "call you?" held together: on a wide window the title never ends on "you?" alone
    title: say`What should I call\u00A0you?`,
    entry: (
      <NamePlate
        ref={input}
        value={value}
        onChangeText={(text) => {
          touched.current = true;
          setValue(text);
        }}
        onSubmit={confirm}
        forceFocus={dev === "you-typing"}
        placeholder={say`Your name`}
        maxLength={MAX_PERSON_NAME}
        label={say`Your name`}
        hint={say`You can change it in Settings.`}
        contentType="givenName"
      />
    ),
    button: (
      <Button
        label={meetLabel(value)}
        onPress={confirm}
        // the confirm's own success is the one haptic for this (one per action)
        haptic={null}
        dimmed={!name}
        accessibilityHint={name ? say`Next: name me` : say`Type your name first`}
        style={styles.button}
      />
    ),
    mood: pleased ? "pleased" : "idle",
    waves: dev !== "you-long",
    podLabel: say`Your Sylo`,
    blur,
  };
}

const styles = StyleSheet.create({
  // why: the pill on the name half is a block (SwapButton); this one stretches the same way
  button: { alignSelf: "stretch" },
});
