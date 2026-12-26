/**
 * Sign out (the foot of Settings' tabs; a row at the end of Settings on the phone). It asks first, and
 * says what logging out means here (logout-words.ts): your Sylo stays as it is, your keys stay on a phone
 * or a computer, and you come back with your email's code. A sheet that fits its words on the phone, a
 * dialog on the web.
 *
 *   Sign out?
 *   Your Sylo stays as it is, and your keys stay on this iPhone. To come back, you sign in with your email.
 *   ⓘ Prototype: you'll come back through the start.
 *   [ Sign out ]
 *   [ Not now ]      the same size and weight; Escape, the backdrop, a swipe: Not now
 *
 * Logging out (the lead's call for this preview): onboarding's progress goes back to its start,
 * keeping the name, the keys and the Kit; Settings goes, and Arrival replaces the app, so nothing is
 * under it.
 *
 * Dev: /settings/logout · ?autoplay=keep (Not now after a beat) · ?autoplay=logout (Sign out after a beat:
 * Arrival, with nothing under it).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { MOCK } from "@/api";
import { endSession } from "@/auth/endSession";
import { useUnsentMessages } from "@/core/chats/use-chats";
import { duration, ms } from "@/design";
import { unsentWords } from "@/features/people-chats/chat-words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { deviceFamily } from "@/keys/mock";
import { preloadWalk } from "@/lazy/walk-screen";
import { leaveApp } from "@/nav/leaveApp";
import { useSession } from "@/session/session";
import { FIRST_STEP, useOnboarding } from "@/state/onboarding";
import { Button, DeclineButton, lastWordsTogether, Text, useSheetClose } from "@/ui";
import { familyWord } from "./account-lines";
import { logOutLine } from "./logout-words";
import { ProtoNote } from "./ProtoNote";
import { SettingsDialog } from "./shell/dialog";

export function LogOutScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ autoplay?: string }>();
  // Settings' stack's navigation for this route; its parent is the root stack, which holds Settings
  const navigation = useNavigation();
  // Not now: the sheet fades (150 ms, every platform), then its route goes
  const { leaving: keeping, close } = useSheetClose();
  // Sign out: the button says it is busy while the session ends (up to 3 s on the web, where this browser's key page is retired first), and the
  // sheet stays up and in charge until it has; then it fades and the app goes, so nothing invisible is left over Settings
  const [ending, setEnding] = useState(false);
  const [gone, setGone] = useState(false);
  const goneTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // the app's going, once the session has ended: never dropped. Signed out, the app's gate takes Settings (and this sheet) away by itself, often
  // before the fade is over or has begun; then nothing is left to fade, and the app goes at once
  const leaving = useRef<(() => void) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(goneTimer.current);
      leaving.current?.();
    };
  }, []);
  // signed out, the app goes to the sign-in walk, which the web fetches as a chunk of its own: asked for now, it is there when the session has ended
  useEffect(() => {
    preloadWalk();
  }, []);
  const answered = useRef(false);
  const family = deviceFamily();
  const familyName = familyWord(family);
  // messages to people that haven't gone are lost with the session, so the person is told before, how many there are or that it can't be told
  const unsent = unsentWords(useUnsentMessages(useSession((s) => s.chats)));
  const here = family === "browser" ? t`this browser` : t`this ${familyName}`;

  const keep = () => {
    if (answered.current) return;
    answered.current = true;
    close();
  };
  const logOut = async () => {
    if (answered.current) return;
    answered.current = true;
    setEnding(true);
    // the session ends for real (server told, Firebase signed out, everything local cleared); the prototype only rewinds onboarding
    if (MOCK) useOnboarding.getState().set({ onboarded: false, step: FIRST_STEP });
    else await endSession({ navigate: false });
    // Settings goes as a whole (its route, popped from the root stack), then the app is replaced by
    // the start: nothing stays under Arrival, no Settings, no tabs to swipe back to
    const go = () => {
      leaving.current = null;
      clearTimeout(goneTimer.current);
      leaveApp(navigation);
    };
    if (!mounted.current) {
      go();
      return;
    }
    leaving.current = go;
    setGone(true);
    goneTimer.current = setTimeout(go, ms(duration.quick));
  };

  // the safer answer has focus first on the web (a confirm focuses the least drastic action)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => (document.querySelector('[data-testid="logout-keep"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!__DEV__ || (params.autoplay !== "keep" && params.autoplay !== "logout")) return;
    const t = setTimeout(params.autoplay === "logout" ? () => void logOut() : keep, 2200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SettingsDialog label={t`Sign out?`} leaving={keeping || gone} onDismiss={keep}>
      <View style={styles.head}>
        <Text variant="title.1" accessibilityRole="header">
          <Trans>Sign out?</Trans>
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(logOutLine(here, family !== "browser"))}
        </Text>
        {unsent === undefined ? null : (
          <Text variant="body" lineBreakStrategyIOS="push-out" testID="logout-unsent">
            {unsent}
          </Text>
        )}
      </View>
      <ProtoNote lead={t`Prototype: you’ll come back through the start.`} />
      <View style={styles.actions}>
        <Button
          label={t`Sign out`}
          onPress={() => void logOut()}
          loading={ending}
          busyLabel={t`Signing out…`}
          accessibilityHint={t`Ends your session on this device. Your keys stay.`}
        />
        {/* the decline is smaller and lighter than the act, and no haptic: keeping things as they are changes nothing */}
        <DeclineButton label={t`Not now`} onPress={keep} testID="logout-keep" />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  actions: { gap: 10, marginTop: 4 },
});
