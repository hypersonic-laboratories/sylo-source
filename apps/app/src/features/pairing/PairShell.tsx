/**
 * PairShell: the one page every pairing screen is drawn on, on a phone, the web and the desktop app: the onboarding's composition (its back
 * button, its heading, its column centred on a wide window with the buttons under the words, pinned to the bottom on a phone), so a pairing
 * reads as one more step of the same walk. A title and at most one line; what goes under is the screen's own.
 *
 *   <PairShell title="Add a device" onBack={leave} footer={<Button label="Show a code" />}>…</PairShell>
 */
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, useTheme } from "@/design";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { WindowDrag } from "@/features/onboarding/WindowDrag";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { BrandHeading } from "@/ui";

export interface PairShellProps {
  readonly title?: string;
  readonly line?: string;
  /** The way back; none where there is none (a wait that can't be undone). */
  readonly onBack?: (() => void) | undefined;
  /** The buttons: pinned to the bottom on a phone, under the words on a wide window. */
  readonly footer?: ReactNode;
  /** The buttons at the end of the scrolling page, not pinned, for a page long enough that the person must read it to the end before the buttons. */
  readonly inlineFooter?: boolean;
  /** A page with no buttons to place (a wait, a done mark): its body sits in the middle of the page, not under the heading with a void below. */
  readonly centered?: boolean;
  readonly children?: ReactNode;
}

export function PairShell({ title, line, onBack, footer, inlineFooter, centered, children }: PairShellProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWideStep();
  return (
    // the pinned buttons ride the keyboard, as every other step's do (a code is typed with Continue in view)
    <KeyboardAvoidingView behavior="padding" style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top, paddingBottom: 24 }, wide && WIDE.scroll]}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="never"
      >
        <WideRoom above padded={insets.top} />
        <View style={[styles.column, wide && styles.columnWide]}>
          <StepTop {...(onBack ? { onBack } : {})} />
          {title ? <BrandHeading size="compact" align="center" title={title} {...(line ? { lede: line } : {})} /> : null}
          <View style={[styles.body, centered && !wide && styles.bodyCentered]}>{children}</View>
          {footer && (wide || inlineFooter) ? <View style={[wide && WIDE.under, styles.footer]}>{footer}</View> : null}
        </View>
        <WideRoom />
      </ScrollView>
      {wide || inlineFooter || !footer ? null : <View style={[styles.pinned, { paddingBottom: Math.max(insets.bottom, 16) }]}>{footer}</View>}
      {onBack ? <StepBack onBack={onBack} /> : null}
      {/* the Mac window: its top drags it (pairing pages are routes over the app, so the app's title row isn't drawn under them), Back's slot left clear */}
      <WindowDrag />
    </KeyboardAvoidingView>
  );
}

/** The footer's column: the buttons at the width a step's button reads at, a small gap apart. */
export function PairActions({ children }: { children: ReactNode }) {
  return <View style={styles.actions}>{children}</View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center", flexGrow: 1 },
  // a wide window centres the column in the window, so it only takes the height it needs
  columnWide: { flexGrow: 0 },
  body: { gap: 16, paddingTop: 12 },
  bodyCentered: { flex: 1, justifyContent: "center", paddingBottom: 96 },
  footer: { gap: 8, paddingTop: 8 },
  pinned: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center", paddingHorizontal: layout.gutter.compact, paddingTop: 12, gap: 8 },
  actions: { gap: 8 },
});
