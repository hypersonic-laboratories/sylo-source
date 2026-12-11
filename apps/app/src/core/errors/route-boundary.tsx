// The router's error boundary, which the root layout exports: a screen that throws while rendering is reported to our GlitchTip, content-free,
// and the person gets a way back instead of a blank screen. Expo Router renders it in place of the layout, outside the app's providers.
// It gets only `error` and `retry` from Expo Router, never React's component stack, so a report from here cannot name the component. The root layout
// therefore puts the app's own class boundary (./boundary.tsx, which has the stack) inside its providers, with this screen as its fallback: a render
// error under the app reaches that one first and this boundary is left for what throws in the layout itself.
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import type { ErrorBoundaryProps } from "expo-router";
import { type ReactNode, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { ThemeProvider, useTheme } from "../theme/theme.tsx";
import { SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { Text } from "../ui/text.tsx";
import { startAgain } from "./chunk-failure.ts";
import { reportError } from "./reporting.ts";

/** Errors already reported, so one that renders the boundary again reports once. */
const reported = new WeakSet<Error>();

/** `art`: a picture above the words, which the app passes in (its empty-screen art) where it has one. */
export function RouteErrorBoundary({ error, retry, art }: ErrorBoundaryProps & { readonly art?: ReactNode }) {
  useEffect(() => {
    if (!reported.has(error)) {
      reported.add(error);
      reportError(error, "app.render");
    }
  }, [error]);
  // a chunk that failed to load is started again by loading the page afresh (./chunk-failure.ts)
  return <ErrorScreen retry={() => startAgain(error, () => void retry())} art={art} />;
}

/** The screen that stands in place of a crashed app: the same words and Start again wherever the crash was caught. */
export function ErrorScreen({ retry, art }: { readonly retry: () => void | Promise<void>; readonly art?: ReactNode }) {
  return (
    // outside the app's providers: the words need their own language context
    <I18nProvider i18n={i18n}>
      <ThemeProvider>
        <Fallback retry={retry} art={art} />
      </ThemeProvider>
    </I18nProvider>
  );
}

function Fallback({ retry, art }: { readonly retry: () => void | Promise<void>; readonly art?: ReactNode }) {
  const { t } = useLingui();
  const { colors } = useTheme();
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      {art}
      <Text variant="heading">{t`Something went wrong`}</Text>
      <Text color="muted" style={styles.note}>
        {t`Your messages are safe. Start again to pick up where you were.`}
      </Text>
      <Button label={t`Start again`} onPress={() => void retry()} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: SPACE.xl, gap: SPACE.md },
  note: { textAlign: "center", maxWidth: 320 },
});
