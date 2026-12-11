/**
 * Keys and sign-ins: where the person types in a key an app uses (an API token, a login) on this device. For each key the app declares: its label and help, where it is sent
 * ("Sent only to api.example.com"), whether it is set (and when, with the last four characters where the pod tells them), a masked field, Save and Clear. A saved key is never
 * shown again: the field starts empty and a new value replaces the old. The typed value goes to the pod in one frame and is held nowhere else; it is cleared from the field the
 * moment Save is pressed.
 *
 *   <AppSecretsSheet app="Usage" keys={decls} state={byName} outcome={outcomes} focus="claude" onSave={…} onClear={…} onClose={…} />
 */

import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { radius, useTheme } from "@/design";
import { dayOnly } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Field, Text } from "@/ui";
import { secretField } from "@/ui/secret-field";

export interface KeyDecl {
  readonly name: string;
  readonly label: string;
  readonly help?: string | undefined;
  readonly origins: readonly string[];
}

export interface KeyState {
  readonly set: boolean;
  readonly at?: number | undefined;
  readonly tail?: string | undefined;
}

export type KeyOutcome = "saving" | "clearing" | "failed" | undefined;

export interface AppSecretsSheetProps {
  /** The app's name. */
  app: string;
  keys: readonly KeyDecl[];
  state: Readonly<Record<string, KeyState | undefined>>;
  outcome: Readonly<Record<string, KeyOutcome>>;
  /** The key the app asked for with `secrets.ask`: its row is the first and its field takes the focus. */
  focus?: string | undefined;
  /** False where this connection cannot take a key (an older Sylo, or a companion): the sheet says so and offers nothing to type. */
  available: boolean;
  onSave: (name: string, value: string) => void;
  onClear: (name: string) => void;
  onClose: () => void;
}

const DATE = { day: "numeric", month: "short" } as const;

/** "Not set", or "Set · ends in …abcd · 3 Nov". */
export function stateWords(state: KeyState | undefined): string {
  if (state?.set !== true) return t`Not set`;
  const parts = [t`Set`];
  if (state.tail !== undefined && state.tail !== "") {
    const tail = state.tail;
    parts.push(t`ends in …${tail}`);
  }
  if (state.at !== undefined && state.at > 0) {
    const at = state.at;
    parts.push(dayOnly(at, () => new Date(at).toLocaleDateString(undefined, DATE)));
  }
  return parts.join(" · ");
}

/** "Sent only to api.example.com" (several: "Sent only to a.com and b.com"). */
export function sentWords(origins: readonly string[]): string {
  const hosts = origins.map((origin) => origin.replace(/^https:\/\//u, ""));
  if (hosts.length > 1) {
    const head = hosts.slice(0, -1).join(", ");
    const last = hosts.at(-1) ?? "";
    return t`Sent only to ${head} and ${last}`;
  }
  const [host] = hosts;
  if (host === undefined) return t`Sent only to the sites it names`;
  return t`Sent only to ${host}`;
}

function KeyRow({
  decl,
  state,
  outcome,
  autoFocus,
  onSave,
  onClear,
}: {
  decl: KeyDecl;
  state: KeyState | undefined;
  outcome: KeyOutcome;
  autoFocus: boolean;
  onSave: (value: string) => void;
  onClear: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [value, setValue] = useState("");
  const busy = outcome === "saving" || outcome === "clearing";
  const set = state?.set === true;
  const save = () => {
    if (value === "" || busy) return;
    onSave(value);
    setValue("");
  };
  return (
    <View style={[styles.card, { borderColor: colors.border.subtle }]} testID={`key-${decl.name}`}>
      <View style={styles.top}>
        <Text variant="subheadline.strong" style={{ color: colors.text.primary }}>
          {decl.label}
        </Text>
        <Text variant="footnote" style={{ color: set ? colors.status.successText : colors.text.secondary }} testID={`key-state-${decl.name}`}>
          {stateWords(state)}
        </Text>
      </View>
      {decl.help === undefined ? null : (
        <Text variant="subheadline" style={{ color: colors.text.secondary }}>
          {decl.help}
        </Text>
      )}
      <Text variant="footnote" style={{ color: colors.text.secondary }}>
        {sentWords(decl.origins)}
      </Text>
      <Field
        {...secretField(Platform.OS)}
        label={set ? t`Replace it` : t`Paste it here`}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={save}
        autoFocus={autoFocus}
        editable={!busy}
        error={outcome === "failed" ? t`Couldn't save it. Try again in a moment.` : null}
        testID={`key-field-${decl.name}`}
      />
      <View style={styles.actions}>
        <Button
          label={t`Save`}
          variant="accent"
          block={false}
          loading={outcome === "saving"}
          dimmed={value === ""}
          onPress={save}
          testID={`key-save-${decl.name}`}
        />
        {set ? (
          <Button
            label={t`Clear`}
            variant="danger"
            block={false}
            loading={outcome === "clearing"}
            disabled={busy}
            onPress={onClear}
            testID={`key-clear-${decl.name}`}
          />
        ) : null}
      </View>
    </View>
  );
}

export function AppSecretsSheet({ app, keys, state, outcome, focus, available, onSave, onClear, onClose }: AppSecretsSheetProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  // the asked-for key first, the rest as the manifest lists them
  const ordered = [...keys.filter((each) => each.name === focus), ...keys.filter((each) => each.name !== focus)];
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(true), []);
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]} testID="app-secrets-sheet" accessibilityViewIsModal>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: 16 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.head}>
          <Text variant="title.2" accessibilityRole="header" style={{ color: colors.text.primary }}>
            {t`Keys and sign-ins`}
          </Text>
          <Text variant="subheadline" style={{ color: colors.text.secondary }}>
            {t`What ${app} uses to reach other services for you. You type each one here, on this device. It is sealed on your Sylo and never shown again, not in this sheet, in your chat or to any model.`}
          </Text>
        </View>
        {!available ? (
          <Text variant="body" style={{ color: colors.text.secondary }} testID="keys-unavailable">
            {t`Your Sylo can’t take keys from this device right now. Try again once it is connected and up to date.`}
          </Text>
        ) : keys.length === 0 ? (
          <Text variant="body" style={{ color: colors.text.secondary }}>
            {t`This app doesn’t need any keys.`}
          </Text>
        ) : (
          ordered.map((decl) => (
            <KeyRow
              key={decl.name}
              decl={decl}
              state={state[decl.name]}
              outcome={outcome[decl.name]}
              autoFocus={shown && decl.name === focus}
              onSave={(value) => onSave(decl.name, value)}
              onClear={() => onClear(decl.name)}
            />
          ))
        )}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: insets.bottom + 16, borderTopColor: colors.border.subtle }]}>
        <Button label={t`Done`} variant="soft" onPress={onClose} testID="keys-done" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: 20, gap: 16, width: "100%", maxWidth: 520, alignSelf: "center" },
  head: { gap: 8 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: 14, gap: 8 },
  top: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
  actions: { flexDirection: "row", gap: 8, alignItems: "center" },
  footer: { paddingHorizontal: 20, paddingTop: 12, width: "100%", maxWidth: 520, alignSelf: "center" },
});
