/**
 * Wallet and Logins (the founder's tabs): the Vault's cards and the Vault's logins, each its own
 * page (VaultSection: the claim, the empty state, the items, Add, and the prototype line), with
 * Undo for a delete over the page. Logins is the list of logins, one separate "Add a login", and one
 * quiet way to the sites never signed in to (NeverFillScreen).
 *
 *   Wallet                                      Logins
 *   Your cards, for paying on sites when        The logins your Sylo can sign in to sites with.
 *   an errand needs to.
 *   🔒 Filled from your Vault. …                🔒 Filled from your Vault. …
 *   [ the cards, as a wallet ]                  (T) torontohydro.com …
 *   ⊕ Add a card                                ⊕ Add a login
 *
 * Dev: /settings/wallet?state=empty|one · /settings/logins?state=empty|one|many (the Vault's seeds) · /settings/wallet?stop=1 (payments stopped)
 * · /settings/logins?tab=codes&check=dismiss|once (the sample's pretend check is dismissed every time, or after its first pass: the locked Codes tab).
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useLayoutEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { radius, useTheme } from "@/design";
import { NeverFillGroup } from "@/features/vault/NeverFill";
import { payStopDev } from "@/features/vault/pay-stop";
import { samplePasses, useVault, type VaultSeed, type VaultSource } from "@/features/vault/store";
import { VaultLoginsPage, type VaultPart, VaultSection, VaultUndoToast } from "@/features/vault/VaultScreen";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import { LEDE } from "./page-air";
import { SettingsPage } from "./parts";
import { SOON_PAGES, type SoonPart } from "./soon";

const SEEDS: Record<string, VaultSeed> = { empty: "empty", one: "one", many: "many", sample: "sample" };
const SOURCES: Record<VaultSource, true> = { sample: true, loading: true, ready: true, offline: true, unavailable: true, update: true };

function vaultPage(part: VaultPart): { title: string; lede?: string } {
  return part === "cards" ? { title: t`Wallet`, lede: t`Your cards, for paying on sites when an errand needs to.` } : { title: t`Logins` };
}

function VaultTab({ part }: { part: VaultPart }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ state?: string; source?: string; stop?: string; check?: string }>();
  // dev: seeded before the first paint (a layout effect: never a store write during a render)
  useLayoutEffect(() => {
    if (__DEV__ && params.state && SEEDS[params.state]) useVault.getState().seed(SEEDS[params.state]);
    if (__DEV__ && params.source && params.source in SOURCES) {
      useVault.setState(part === "cards" ? { cardSource: params.source as VaultSource } : { source: params.source as VaultSource });
    }
    if (__DEV__ && params.stop === "1") payStopDev.set(true);
    if (__DEV__ && (params.check === "dismiss" || params.check === "once")) samplePasses(params.check === "once" ? 1 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const page = vaultPage(part);
  return (
    <View style={styles.fill}>
      {part === "logins" ? (
        // the logins are a long list: the page draws a window of them (VaultLoginsPage)
        <VaultLoginsPage title={page.title} />
      ) : (
        <SettingsPage title={page.title}>
          {page.lede ? (
            <Text variant="body" color="secondary" style={styles.lede}>
              {lastWordsTogether(page.lede)}
            </Text>
          ) : null}
          <VaultSection />
        </SettingsPage>
      )}
      <VaultUndoToast bottom={insets.bottom + 16} />
    </View>
  );
}

/** Where the real page is out of the cut: its title, what it will be, and one sentence that nothing is asked of you yet. No samples, no Add. */
function SoonTab({ part }: { part: SoonPart }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const page = SOON_PAGES[part];
  return (
    <SettingsPage title={page.title}>
      <Text variant="body" color="secondary" style={styles.lede}>
        {lastWordsTogether(page.lede)}
      </Text>
      <View style={[styles.soon, { backgroundColor: colors.bg.surface }]}>
        <SymbolView name={{ ios: "clock", android: "schedule", web: "schedule" }} size={20} tintColor={colors.text.secondary} />
        <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.soonText}>
          {lastWordsTogether(page.note)}
        </Text>
      </View>
    </SettingsPage>
  );
}

export function WalletScreen() {
  return <VaultTab part="cards" />;
}

/** The sites your Sylo never signs in to, on a page of their own: reached from Logins by one quiet row. */
export function NeverFillScreen() {
  useLanguageUpdates();
  const name = sentenceCase(useAgentName());
  return (
    <SettingsPage title={t`Sites never signed in to`}>
      <NeverFillGroup name={name} />
    </SettingsPage>
  );
}

export function LoginsScreen() {
  return RELEASE.settings.logins ? <VaultTab part="logins" /> : <SoonTab part="logins" />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  lede: LEDE,
  soon: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 24, padding: 16, borderRadius: radius.card, borderCurve: "continuous" },
  soonText: { flex: 1 },
});
