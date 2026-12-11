import { useLingui } from "@lingui/react/macro";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { Text } from "../ui/text.tsx";
import { startAgain } from "./chunk-failure.ts";
import { reportError } from "./reporting.ts";

interface BoundaryState {
  readonly hasFailed: boolean;
  /** What was caught: a chunk that failed to load is started again by loading the page afresh (./chunk-failure.ts). */
  readonly error?: unknown;
}

interface BoundaryProps {
  readonly children: ReactNode;
  /** What stands where the failed part was, instead of the default words: given the way to try again (the part is drawn afresh). */
  readonly fallback?: (retry: () => void) => ReactNode;
}

/** Catches what the screens throw while rendering: reports it, content-free, and offers to start over instead of a blank screen. */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { hasFailed: false };

  static getDerivedStateFromError(error?: unknown): BoundaryState {
    return { hasFailed: true, error };
  }

  /** React hands the component stack here and nowhere else: expo-router's own boundary gets only `error` and `retry`, so it cannot name the component. */
  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportError(error, "app.render", { componentStack: info.componentStack });
  }

  private readonly retry = (): void => startAgain(this.state.error, () => this.setState({ hasFailed: false, error: undefined }));

  override render(): ReactNode {
    if (!this.state.hasFailed) {
      return this.props.children;
    }
    if (this.props.fallback) {
      return this.props.fallback(this.retry);
    }
    return <Failed retry={this.retry} />;
  }
}

function Failed({ retry }: { readonly retry: () => void }) {
  const { t } = useLingui();
  return (
    <View style={styles.screen}>
      <Text variant="heading">{t`Something went wrong`}</Text>
      <Text color="muted" style={styles.note}>
        {t`Your messages are safe. Start again to pick up where you were.`}
      </Text>
      <Button label={t`Start again`} onPress={retry} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: "center", justifyContent: "center", padding: SPACE.xl, gap: SPACE.md },
  note: { textAlign: "center", maxWidth: 320 },
});
