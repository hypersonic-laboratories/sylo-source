/**
 * Never signs in (Settings → Logins → Sites your Sylo never signs in to): the sites you never want a login kept, offered or
 * filled on, and their subdomains, on every one of your devices. Sylo keeps no list of its own: yours is the whole list.
 *
 *     (M) mybank.com                       Remove
 *     ⊕ Add a site                                 opens a field in place: [ mybank.com ] · Add · Cancel
 *   Sylo never signs in there: you do, in its browser.
 *
 * - Checked on Add, never by a disabled button: what's wrong is said under the field, which keeps its focus.
 * - Remove is a plain text button: taking a site off the list only lets its logins be offered again.
 *
 * Dev: /settings/never-fill?never=1 (a site listed) · ?never=add (the field open, filled).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import { announce, haptic, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, LetterDisc, PressableScale, Text } from "@/ui";
import { ActionRow, ROW_TEXT, VaultGroup } from "./parts";
import { useVault } from "./store";

export function NeverFillGroup({ name }: { name: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ never?: string }>();
  const sites = useVault((s) => s.neverFill);
  const [adding, setAdding] = useState(false);
  const [site, setSite] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const fieldRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    if (!__DEV__ || !params.never) return;
    if (params.never === "1") void useVault.getState().addNeverFill("mybank.com");
    if (params.never === "add") {
      setAdding(true);
      setSite("mybank.com");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const add = async () => {
    if (busy) return;
    setBusy(true);
    const added = await useVault.getState().addNeverFill(site);
    setBusy(false);
    if (!added.ok) {
      setError(added.message);
      announce(added.message, { assertive: true, shownIn: "live-region" });
      fieldRef.current?.focus();
      return;
    }
    haptic("success");
    const typed = site.trim();
    announce(t`${typed} is never filled now.`);
    setSite("");
    setError(undefined);
    setAdding(false);
  };
  const cancel = () => {
    setSite("");
    setError(undefined);
    setAdding(false);
  };

  return (
    <VaultGroup note={t`${name} never signs in there: you do, in its browser.`} inset={ROW_TEXT}>
      {sites.map((s) => {
        const host = s.host;
        return (
          <View key={s.id} style={styles.row} accessible accessibilityLabel={t`${host}, never filled`}>
            <LetterDisc domain={s.host} size={40} />
            <Text variant="body" wholeWords numberOfLines={1} style={styles.flex}>
              {s.host}
            </Text>
            <PressableScale
              onPress={() => void useVault.getState().removeNeverFill(s.id)}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Remove ${host}`}
              accessibilityHint={t`Its saved logins can be offered again`}
              style={styles.textButton}
            >
              <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                <Trans>Remove</Trans>
              </Text>
            </PressableScale>
          </View>
        );
      })}
      {adding ? (
        <View style={styles.form}>
          <Field
            ref={fieldRef}
            label={t`Site`}
            value={site}
            onChangeText={(t) => {
              setSite(t);
              if (error) setError(undefined);
            }}
            error={error}
            placeholder={t`mybank.com`}
            keyboardType="url"
            textContentType="URL"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void add()}
          />
          <View style={styles.buttons}>
            <Button
              label={t`Add`}
              onPress={() => void add()}
              haptic={null}
              loading={busy}
              dimmed={!site.trim()}
              accessibilityHint={t`Never fills it, on any of your devices`}
            />
            <Button variant="secondary" label={t`Cancel`} onPress={cancel} haptic={null} />
          </View>
        </View>
      ) : (
        <ActionRow title={t`Add a site`} onPress={() => setAdding(true)} hint={t`No login is kept, offered or filled there`} />
      )}
    </VaultGroup>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingStart: 16, paddingEnd: 8, paddingVertical: 12, minHeight: 64 },
  textButton: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  form: { padding: 16, gap: 12 },
  buttons: { gap: 8 },
});
