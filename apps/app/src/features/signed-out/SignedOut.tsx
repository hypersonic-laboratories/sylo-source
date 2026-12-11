/**
 * Signed out by "Remove and lock out" (crypto objects spec, rule 343): another of the person's devices gave the account a new root key and
 * kept only itself, so this device found its chain moved to an identity it doesn't hold (core/rotation/locked-out.ts). By the time this
 * shows, what it kept of the account and its keys are erased and the session is over. The screen says what happened and offers the one way
 * on, pairing this device again through sign-in, and covers the whole app until the person goes on, at this launch and the next: nothing
 * old is shown under it, and nothing is asked of the account. A lost or stolen device's holder reads the same words and can do no more.
 *
 * `SignedOutView` is a plain view of its words, so a render can draw it at any width and text size (signed-out.render.test.ts).
 */
import { type Href, router } from "expo-router";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/updates";
import { deviceStore } from "../../core/platform/storage";
import {
  clearLockedOut,
  LOCKED_OUT_KEY,
  loadLockedOut,
  lockedOutNotice,
  onLockedOut,
  readLockedOut,
  seedLockedOut,
  writeLockedOut,
} from "../../core/rotation/locked-out.ts";
import { SIGNED_OUT_WORDS } from "../../core/rotation/words.ts";
import { useTheme } from "../../design/theme";
import { signedOutRoute } from "../../session/session";
import { kv } from "../../state/storage";
import { Button } from "../../ui/Button";
import { Text } from "../../ui/Text";

// The note is read before the first frame from the app's own synchronous copy, so a launch never shows sign-in for a moment before the
// cover; the device's store stays what is kept, and the copy follows it. It holds a time and whether the erase finished, nothing else.
seedLockedOut(readLockedOut(kv.getString(LOCKED_OUT_KEY)));
onLockedOut(() => {
  const notice = lockedOutNotice();
  if (notice === undefined) kv.remove(LOCKED_OUT_KEY);
  else kv.set(LOCKED_OUT_KEY, writeLockedOut({ at: notice.at, erased: notice.erased }));
});

/** `no`: not signed out that way. `erasing`: signed out, with what this device kept still going. `erased`: gone, and the way on is open. */
export type SignedOutState = "no" | "erasing" | "erased";

/** Whether this device was signed out by a rotation on another one and the person hasn't gone on yet, and whether its erase finished. */
export function useSignedOut(): SignedOutState {
  const read = (): SignedOutState => {
    const notice = lockedOutNotice();
    if (notice === undefined) return "no";
    return notice.erased ? "erased" : "erasing";
  };
  return useSyncExternalStore(onLockedOut, read, read);
}

export function SignedOutView({ canPair, onPair }: { canPair: boolean; onPair: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    // a scroll, so the largest text sizes push the button down rather than off the screen
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg.canvas }} contentContainerStyle={styles.scroll}>
      <View style={styles.column} testID="signed-out">
        <Text variant="title.1" accessibilityRole="header" wholeWords testID="signed-out-title">
          {SIGNED_OUT_WORDS.title}
        </Text>
        <Text variant="body" color="secondary" testID="signed-out-body">
          {SIGNED_OUT_WORDS.body}
        </Text>
        <Text variant="body" color="secondary">
          {SIGNED_OUT_WORDS.pair}
        </Text>
        <Text variant="body" color="secondary">
          {SIGNED_OUT_WORDS.stolen}
        </Text>
        <View style={styles.action}>
          {/* until what this device kept is erased the old session may still stand: the way on waits for it */}
          <Button
            label={SIGNED_OUT_WORDS.action}
            accessibilityHint={SIGNED_OUT_WORDS.actionHint}
            onPress={onPair}
            loading={!canPair}
            busyLabel={SIGNED_OUT_WORDS.erasing}
            testID="signed-out-action"
          />
        </View>
      </View>
    </ScrollView>
  );
}

/** Puts the note away and opens where a signed-out device starts: sign-in, then its own code for a device on the account to approve. */
async function pairAgain(): Promise<void> {
  // only once the erase finished: the note stays, and the cover with it, while anything of the account is still here
  if (await clearLockedOut(deviceStore())) {
    router.replace(signedOutRoute() as Href);
  }
}

/**
 * The app under the signed-out screen: drawn as it is until this device is signed out that way, then hidden from screen readers and
 * covered whole. The app's tree stays the same either way, so nothing under it mounts again.
 */
export function SignedOutGate({ children }: { readonly children: ReactNode }) {
  const state = useSignedOut();
  const signedOut = state !== "no";
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  // what the device kept from a launch before: a device signed out this way says so again until the person goes on
  useEffect(() => {
    void loadLockedOut(deviceStore());
  }, []);
  return (
    <>
      <View style={styles.fill} aria-hidden={signedOut} importantForAccessibility={signedOut ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {signedOut ? (
        <View
          style={[StyleSheet.absoluteFill, styles.cover, { paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: colors.bg.canvas }]}
          accessibilityViewIsModal
          aria-modal
        >
          <SignedOutView canPair={state === "erased"} onPair={() => void pairAgain()} />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // under the update-required screen: a build that can't follow the chain says that first
  cover: { zIndex: 9_000 },
  scroll: { flexGrow: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 28, paddingVertical: 40 },
  // a reading column on a wide window, the whole width on a phone
  column: { width: "100%", maxWidth: 480, gap: 14 },
  action: { marginTop: 12 },
});
