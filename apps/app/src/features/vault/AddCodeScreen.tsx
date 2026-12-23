/**
 * Add an authenticator code (Settings → Logins → Add an authenticator code): a site's two-factor key, kept in the Vault so the sign-in card
 * can fill its code, after Face ID, without your Sylo or the model ever seeing the key or a code.
 *
 *   Site                 [ github.com               ]
 *   [ Scan the QR code ]                              the camera, on a phone
 *   Key                  [ JBSW Y3DP EHPK 3PXP …    ]  or the otpauth:// link
 *   Example · ana@example.com: a 6-digit code that changes every 30 seconds.
 *   🔒 Your key goes only into your Vault. Sylo never reads it.
 *   [ Save code ]
 *
 * - The key lives in this form's state until Save hands it to your Vault, which seals it on this phone; then it's cleared, and leaving the
 *   page drops it. What the key says (who issued it, the account) is read back for you to check, never the key itself.
 * - A scanned QR fills the key at once and closes the camera.
 *
 * Dev: ?state=filled · ?state=invalid.
 */

import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce, haptic } from "@/design";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, Text } from "@/ui";
import { ClaimNote, goesCode } from "./parts";
import { CAN_SCAN_KEY, ScanKey } from "./ScanKey";
import { useVault } from "./store";

type Errors = { site?: string; key?: string; form?: string };

/** A made-up key (RFC 4648's own example's letters), never a real account's. */
const SAMPLE = { site: "example.com", key: "otpauth://totp/Example:you@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example" };

export function AddCodeScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string }>();
  const filled = __DEV__ && params.state === "filled";
  const [site, setSite] = useState(filled ? SAMPLE.site : "");
  const [key, setKey] = useState(filled ? SAMPLE.key : __DEV__ && params.state === "invalid" ? "not a key" : "");
  const [title, setTitle] = useState("");
  const [scanning, setScanning] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const preview = key.trim() ? useVault.getState().previewCode(key) : undefined;
  const complete = site.trim().length > 0 && preview?.ok === true;

  const save = async () => {
    if (saving) return;
    const e: Errors = {};
    if (!site.trim()) e.site = t`Type the site this code is for.`;
    if (!key.trim()) e.key = t`Scan the site’s QR code, or type the key it shows.`;
    setErrors(e);
    if (e.site || e.key) {
      announce(e.site ?? e.key, { assertive: true, shownIn: "live-region" });
      return;
    }
    setSaving(true);
    const kept = await useVault.getState().keepCode({ site, key, ...(title.trim() ? { title } : {}) });
    setSaving(false);
    if (!kept.ok) {
      setErrors({ [kept.field]: kept.message });
      announce(kept.message, { assertive: true, shownIn: kept.field === "form" ? "alert" : "live-region" });
      return;
    }
    // handed to your Vault: this form forgets the key now
    setKey("");
    haptic("success");
    const domain = kept.code.site.domain;
    announce(t`Saved your ${domain} authenticator code.`);
    if (router.canGoBack()) router.back();
  };

  return (
    <SettingsPage title={t`Add an authenticator code`}>
      <View style={styles.form}>
        <Field
          label={t`Site`}
          value={site}
          onChangeText={(t) => {
            setSite(t);
            if (errors.site) setErrors({ ...errors, site: undefined });
          }}
          error={errors.site}
          placeholder={t`github.com`}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
        />
        {CAN_SCAN_KEY ? (
          scanning ? (
            <ScanKey
              onKey={(scanned) => {
                setKey(scanned);
                setScanning(false);
                haptic("select");
              }}
            />
          ) : (
            <Button variant="secondary" label={t`Scan the QR code`} onPress={() => setScanning(true)} haptic="select" accessibilityHint={t`Opens the camera`} />
          )
        ) : null}
        <Field
          label={t`Key`}
          value={key}
          onChangeText={(t) => {
            setKey(t);
            if (errors.key) setErrors({ ...errors, key: undefined });
          }}
          error={errors.key ?? (preview && !preview.ok ? preview.message : undefined)}
          placeholder={t`The key the site shows, or its otpauth:// link`}
          secureTextEntry
          autoCapitalize="characters"
          autoCorrect={false}
          spellCheck={false}
        />
        {preview?.ok ? (
          <Text variant="footnote" color="secondary" style={styles.preview} accessibilityLiveRegion="polite">
            {preview.line}
          </Text>
        ) : null}
        <Field label={t`Name (optional)`} value={title} onChangeText={setTitle} placeholder={t`Work GitHub`} autoCorrect={false} />
        <ClaimNote text={goesCode()} />
        {errors.form ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.preview}>
            {errors.form}
          </Text>
        ) : null}
        <Button
          label={t`Save code`}
          onPress={() => void save()}
          haptic={null}
          loading={saving}
          dimmed={!complete}
          accessibilityHint={t`Saves it to your Vault`}
        />
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: BLOCK_AIR, gap: 16 },
  preview: { marginHorizontal: 16 },
});
