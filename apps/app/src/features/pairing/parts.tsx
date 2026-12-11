/**
 * The pairing screens' shared parts, on one look: the code shown (its QR on a light square, the code under it), the field a code is typed
 * into, a wait, and an ending with a way to start again. Every page is drawn on PairShell; the hooks (src/core/pairing/use-pairing.ts) hold
 * everything they show.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useEffect } from "react";
import { ActivityIndicator, Keyboard, StyleSheet, View } from "react-native";
import { codeLabel } from "@/core/pairing/words";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, Field, Text } from "@/ui";
import { PairingQr } from "./PairingQr";
import { PairShell } from "./PairShell";
import { PAIR } from "./pair-words";

/** A page of the pairing screens: its title, a line, and what goes under, on the shell (`PairingPage` is what routes outside the flow use). */
export function PairingPage({ title, lede, children, onBack }: { title: string; lede?: string; children?: ReactNode; onBack?: () => void }) {
  return (
    <PairShell title={title} {...(lede ? { line: lede } : {})} {...(onBack ? { onBack } : {})}>
      {children}
    </PairShell>
  );
}

/** The code shown: its pairing link's QR where the build has a link host, then the code as the person reads it out or types it. */
export function CodeShown({ code, link, size }: { code: string; link?: string; size?: number }) {
  return (
    <View style={styles.shown}>
      {link ? (
        <View style={[styles.qr, { backgroundColor: "#FFFFFF", boxShadow: "0 0 0 1px rgba(0,0,0,.06)" }]}>
          <PairingQr link={link} {...(size ? { size } : {})} />
        </View>
      ) : null}
      {/* no live region and no countdown: a new code replaces this one by itself, and a screen reader would say each second over the code */}
      <View accessible accessibilityLabel={codeLabel(code)}>
        <Text variant={link ? "mono.code" : "title.large"} color={link ? "tertiary" : "primary"} align="center" selectable>
          {code}
        </Text>
      </View>
    </View>
  );
}

/** The field a code is typed into, the problem with it once there is one, and (unless the page holds its own) Continue. */
export function TypeCode({
  typed,
  problem,
  onType,
  onSubmit,
  focus = false,
  button = true,
}: {
  typed: string;
  problem: string | undefined;
  onType: (text: string) => void;
  onSubmit: () => void;
  /** The pairing pages are this one field: it takes focus on arrival. */
  focus?: boolean;
  /** Continue under the field; the pairing pages put it in their footer. */
  button?: boolean;
}) {
  useLanguageUpdates();
  // the field goes when the page does (the sheet, the wait): the keyboard goes with it
  useEffect(() => () => Keyboard.dismiss(), []);
  return (
    <View style={styles.type}>
      <Field
        accessibilityLabel={t`Code`}
        placeholder={t`K7MPQ-9WX4J`}
        value={typed}
        autoFocus={focus}
        onChangeText={onType}
        onSubmitEditing={onSubmit}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        returnKeyType="done"
        error={problem ?? null}
      />
      {button ? <Button label={t`Continue`} onPress={onSubmit} dimmed={typed.trim() === ""} /> : null}
    </View>
  );
}

/** A wait, with what it waits for. */
export function Waiting({ line }: { line: string }) {
  return (
    <View style={styles.wait} accessibilityLiveRegion="polite">
      <ActivityIndicator />
      <Text variant="body" color="secondary" align="center">
        {line}
      </Text>
    </View>
  );
}

/** It worked: a mark, where the page's title says what. */
export function DoneMark() {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.mark} accessible accessibilityRole="image" accessibilityLabel={t`Done`}>
      <SymbolView name={{ ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" }} size={56} tintColor={colors.status.successSolid} />
    </View>
  );
}

/** How it ended, and a new pairing offered. */
export function Ended({ line, onRetry, onLeave }: { line: string; onRetry: () => void; onLeave: () => void }) {
  return (
    <View style={styles.type}>
      <Text variant="body" color="danger" align="center" accessibilityRole="alert">
        {line}
      </Text>
      <Button label={PAIR.tryAgain} onPress={onRetry} />
      <DeclineButton label={PAIR.notNow} onPress={onLeave} />
    </View>
  );
}

const styles = StyleSheet.create({
  shown: { alignItems: "center", gap: 16, paddingVertical: 8 },
  qr: { padding: 14, borderRadius: radius.panel, borderCurve: "continuous" },
  type: { gap: 12 },
  wait: { alignItems: "center", gap: 12, paddingVertical: 24 },
  mark: { alignItems: "center", paddingVertical: 24 },
});
