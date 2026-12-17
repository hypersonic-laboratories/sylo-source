/**
 * "We've updated our terms": the app's one sheet, over whatever the person is looking at, once (./terms.ts decides who and when). It names
 * what changed (the line on abuse between people) and that continuing is the agreement, with a way to read the Terms; Continue keeps the
 * version on this device and records it at the backend. Put away without Continue (a swipe, the close, Escape), it comes back at the next
 * launch. The same in lab and in the default mode: a legal step, not one of your Sylo's gates.
 *
 *   ───
 *   (doc)
 *   We’ve updated our terms
 *   Sylo has zero tolerance for abusive or objectionable content and for people who post it.
 *   By continuing, you agree to the updated Terms and Privacy Policy.
 *   [ Continue ]
 *   [ Read the Terms ]
 *
 * Mounted at the root (app/_layout.tsx) while the app is open to a signed-in person; it asks only where this device can record the
 * agreement (the session's people backend, so not a browser logged in through a phone).
 */
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration, useTheme } from "@/design";
import { TERMS_VERSION } from "@/features/privacy/terms";
import { openSite, SITE } from "@/features/settings/links";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";
import { Button, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { acceptTerms, checkTerms, claimTermsAsk, TERMS_WORDS, type TermsLocal, ZERO_TOLERANCE_LINE } from "./terms";

/** This device's record of the agreement: the onboarding store's, which signing in writes and sign-out clears. */
const DEVICE_TERMS: TermsLocal = {
  accepted: () => useOnboarding.getState().termsVersion,
  keep: (version) => useOnboarding.getState().set({ termsVersion: version }),
};

/** Records the person's agreement to the current Terms here and at the backend: what an invite or a join refused `terms_required` asks first. */
export function agreeToTerms(): Promise<boolean> {
  return acceptTerms(useSession.getState().people, DEVICE_TERMS, TERMS_VERSION);
}

/** Settles the Terms once the session can record them, and shows the sheet when it is to be asked. */
export function TermsSheetHost() {
  const people = useSession((s) => s.people);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (people === undefined) return;
    let live = true;
    void checkTerms(people, DEVICE_TERMS, TERMS_VERSION).then(
      // the run's one ask is taken only here, where the sheet is shown: a check this effect no longer waits for leaves it to the next one
      (ask) => {
        if (live && ask && claimTermsAsk()) setShown(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [people]);
  if (!shown) return null;
  return (
    <TermsSheet
      onContinue={() => {
        setShown(false);
        void acceptTerms(useSession.getState().people, DEVICE_TERMS, TERMS_VERSION);
      }}
      onLater={() => setShown(false)}
    />
  );
}

export function TermsSheet({ onContinue, onLater }: { onContinue: () => void; onLater: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [leaving, setLeaving] = useState<"continue" | "later" | undefined>(undefined);
  const leave = (how: "continue" | "later") => {
    if (leaving !== undefined) return;
    setLeaving(how);
    setTimeout(how === "continue" ? onContinue : onLater, duration.quick);
  };
  // Escape on the web: this sheet's alone
  useEscape(true, () => leave("later"));
  return (
    <DetailSheet label={TERMS_WORDS.title()} leaving={leaving !== undefined} onDismiss={() => leave("later")} avoidKeyboard={false} maxWidth={440}>
      <View style={styles.top}>
        <View style={[styles.disc, { backgroundColor: colors.accent.subtle }]}>
          <SymbolView name={{ ios: "doc.text", android: "description", web: "description" }} size={26} weight="regular" tintColor={colors.accent.text} />
        </View>
        <Text variant="title.3" align="center" accessibilityRole="header">
          <Trans>We’ve updated our terms</Trans>
        </Text>
        <Text variant="body" align="center" testID="terms-zero-tolerance">
          {ZERO_TOLERANCE_LINE()}
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {TERMS_WORDS.agree()}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button label={TERMS_WORDS.continue()} onPress={() => leave("continue")} accessibilityHint={TERMS_WORDS.continueHint()} testID="terms-continue" />
        <Button
          variant="secondary"
          label={TERMS_WORDS.read()}
          onPress={() => openSite(SITE.terms)}
          accessibilityHint={TERMS_WORDS.readHint()}
          haptic={null}
          testID="terms-read"
        />
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4, marginBottom: 20 },
  disc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  actions: { gap: 10 },
});
