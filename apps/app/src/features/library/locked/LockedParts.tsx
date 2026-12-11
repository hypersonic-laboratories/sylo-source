/**
 * The small Locked pieces the Drive screen and the Locked view share: the card that opens Locked (closed: a lock, no faces, no names, no counts) or offers its
 * set-up, the set-up sheet, and the password sheets (open with it, set or change it, remove it). Words come from ./lock-rules.ts.
 */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { Button, DetailSheet, Field, PressableScale, Text } from "@/ui";
import { Glyph } from "../DriveFolders";
import { lockWords, PASSWORD_MIN, passwordProblem, passwordSetupLine, passwordWords, setupLine, waitWords } from "./lock-rules";
import type { LockSession } from "./lock-session";
import type { LockedWorld } from "./locked-world";

/** Locked in the folder list: closed, with a lock; before it exists, the offer to set it up with its one line. Shown first among the folders. */
export function LockedCard({
  setUp,
  elsewhere = false,
  check,
  said,
  onPress,
}: {
  setUp: boolean;
  elsewhere?: boolean;
  check: string;
  /** Why this device has no check, in words: the card says it in place of its line. */
  said?: string | undefined;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={setUp || elsewhere ? lockWords.name : `${lockWords.setupTitle}. ${setupLine(check)}`}
      style={[styles.card, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
    >
      <View style={[styles.glyph, { backgroundColor: colors.bg.inverse }]}>
        <Glyph ios="lock" web="lock" size={20} tint={colors.text.inverse} weight="regular" />
      </View>
      <View style={styles.fill}>
        <Text variant="headline">{setUp || elsewhere ? lockWords.name : lockWords.setupTitle}</Text>
        <Text variant="footnote" color="secondary">
          {said ?? (setUp ? t`Closed` : elsewhere ? lockWords.phone : setupLine(check))}
        </Text>
      </View>
      <Glyph ios="chevron.right" web="chevron_right" size={16} tint={colors.text.tertiary} weight="semibold" />
    </PressableScale>
  );
}

/** Set up Locked: the one line, then a fresh check on this device and the lock's set-up. */
export function SetupSheet({ world, onDone, onDismiss }: { world: LockedWorld; onDone: () => void; onDismiss: () => void }) {
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    const answer = await world.setUp();
    setBusy(false);
    if (answer.ok) onDone();
    else setError(answer.words);
  };
  return (
    <DetailSheet label={lockWords.setupTitle} onDismiss={onDismiss} maxWidth={400}>
      <View style={styles.center}>
        <View style={[styles.disc, { backgroundColor: colors.bg.sunken }]}>
          <Glyph ios="lock" web="lock" size={36} tint={colors.text.primary} weight="regular" />
        </View>
        <Text variant="title.2" align="center" accessibilityRole="header">
          {lockWords.setupTitle}
        </Text>
        <Text variant="callout" color="secondary" align="center" style={styles.line}>
          {setupLine(world.checkName())}
        </Text>
        {world.hasCheck() || world.platform() !== "web" ? null : (
          <Text variant="footnote" color="secondary" align="center" style={styles.line}>
            <Trans>This browser has no Face ID, Touch ID or screen lock check. Set it up on your phone or computer app first.</Trans>
          </Text>
        )}
        {error ? (
          <Text variant="footnote" color="danger" align="center" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        <View style={styles.acts}>
          <Button label={t`Set up with ${world.checkName()}`} variant="ink" loading={busy} onPress={go} />
          <Button label={t`Not now`} variant="ghost" onPress={onDismiss} />
        </View>
      </View>
    </DetailSheet>
  );
}

/** Open with the password: where there is no platform check, or the person chose it. A wrong try and a wait are said in plain words under the field. */
export function PasswordOpenSheet({ session, onDismiss }: { session: LockSession; onDismiss: () => void }) {
  const [text, setText] = useState("");
  const left = session.waitLeft();
  const tried = session.tried;
  const busy = session.phase === "checking";
  const go = async () => {
    if (busy || left > 0 || text === "") return;
    const typed = text;
    // the typed password leaves this sheet's state before anything is awaited
    setText("");
    await session.openWithPassword(typed);
    if (session.phase === "open") onDismiss();
  };
  const words = tried && tried.kind !== "wait" ? passwordWords(tried) : left > 0 ? t`Too many tries. Wait ${waitWords(left)} and try again.` : null;
  return (
    <DetailSheet label={t`Use password`} onDismiss={onDismiss} maxWidth={400} header={<Text variant="title.3">{t`Use password`}</Text>}>
      <View style={styles.gap}>
        <Field
          label={t`Password`}
          value={text}
          onChangeText={setText}
          secureTextEntry
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          returnKeyType="go"
          onSubmitEditing={go}
          error={words}
          maxLength={256}
        />
        <Button label={t`Open`} variant="ink" loading={busy} disabled={left > 0 || text === ""} onPress={go} />
      </View>
    </DetailSheet>
  );
}

/** Set, change or remove the password. A web passkey can't (it has no presence key for the Worker to check): the sheet says so plainly. */
export function PasswordSettingsSheet({ world, onDismiss }: { world: LockedWorld; onDismiss: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const has = world.hasPassword();
  const can = world.canChangePassword();
  const save = async () => {
    const problem = passwordProblem(text);
    if (problem) return setError(problem);
    setBusy(true);
    const answer = await world.setPassword(text);
    setBusy(false);
    if (answer.ok) onDismiss();
    else setError(answer.words);
  };
  const remove = async () => {
    setBusy(true);
    const answer = await world.removePassword();
    setBusy(false);
    if (answer.ok) onDismiss();
    else setError(answer.words);
  };
  return (
    <DetailSheet
      label={t`Password`}
      onDismiss={onDismiss}
      maxWidth={420}
      header={<Text variant="title.3">{has ? t`Change password` : t`Set a password`}</Text>}
    >
      <View style={styles.gap}>
        {can ? (
          <>
            <Text variant="callout" color="secondary">
              {passwordSetupLine(world.checkName())}
            </Text>
            <Field
              label={t`New password`}
              value={text}
              onChangeText={(v) => {
                setText(v);
                setError(null);
              }}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              helper={t`At least ${PASSWORD_MIN} characters.`}
              error={error}
              maxLength={256}
            />
            <Button label={has ? t`Change password` : t`Set password`} variant="ink" loading={busy} onPress={save} />
            {has ? <Button label={t`Remove password`} variant="danger" disabled={busy} onPress={remove} /> : null}
          </>
        ) : (
          <Text variant="callout" color="secondary">
            {lockWords.passkeyCannotChange}
          </Text>
        )}
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderCurve: "continuous",
  },
  glyph: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  fill: { flex: 1, gap: 2 },
  center: { alignItems: "center", gap: 12, paddingVertical: 12 },
  disc: { width: 84, height: 84, borderRadius: 42, alignItems: "center", justifyContent: "center" },
  line: { maxWidth: 320 },
  acts: { alignSelf: "stretch", gap: 4, marginTop: 12 },
  gap: { gap: 12 },
});
