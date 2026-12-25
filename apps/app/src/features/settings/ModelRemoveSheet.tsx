/**
 * Remove a connection (from its row's swipe, or Remove at the row's end on the web). It asks first: your Sylo forgets the key, and only adding it
 * again brings it back. A sheet on the phone, a dialog on a wide window; Not now is the same size and the safer answer.
 *
 *   Remove Claude?
 *   Sylo forgets this key and answers with its own model instead. To use Claude again, you add it again.
 *   [ Remove ]
 *   [ Not now ]
 */

import { t } from "@lingui/core/macro";
import { type ModelProvider, modelProviders } from "@sylo/protocol/client/model";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { windowLocalModel } from "@/core/desktop/local-model";
import { haptic } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DESKTOP } from "@/nav/desktop";
import { Button, DeclineButton, lastWordsTogether, Text, useSheetClose } from "@/ui";
import { connectionsOf, removeWords } from "./model-connections";
import { MODEL_PAGE } from "./model-routes";
import { useSampleModelRoute } from "./model-sample-dev";
import { canChange } from "./model-settings";
import { useModel } from "./model-store";
import { ProviderLogo } from "./ProviderLogo";
import { SettingsDialog } from "./shell/dialog";

const mac = windowLocalModel(DESKTOP);

const isProvider = (value: string | undefined): value is ModelProvider => (modelProviders as readonly string[]).includes(value ?? "");

export function ModelRemoveSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ provider?: string; model?: string }>();
  useSampleModelRoute(params.model);
  const provider = params.provider;
  const { leaving, close } = useSheetClose(MODEL_PAGE);
  const flow = useModel((s) => s.flow);
  const driven = useModel((s) => s.driver !== null);
  const takes = useModel((s) => s.takes);
  const names = useModel((s) => s.names);
  const answered = useRef(false);
  const connection = isProvider(provider) ? connectionsOf(flow.held, names).find((c) => c.id === provider) : undefined;
  // one change at a time: while another is on its way a Remove would send nothing
  const editable = canChange({ driven, takes, held: flow.held }) && flow.pending === undefined;

  // nothing to ask about (a link straight here, or the connection went meanwhile): back to the page
  const nothing = connection === undefined;
  useEffect(() => {
    if (nothing && !answered.current) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nothing]);
  // the safer answer has focus first on the web
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => (document.querySelector('[data-testid="model-remove-keep"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  if (connection === undefined || !isProvider(provider)) return null;
  const words = removeWords(connection);
  const keep = () => {
    if (answered.current) return;
    answered.current = true;
    close();
  };
  const remove = () => {
    if (answered.current || !editable) return;
    haptic("warning");
    // closes only when the change went out: otherwise the row would stay with no word why
    if (!useModel.getState().remove(provider)) return;
    // the Mac stops calling the model app (the desktop writes nothing for a phone or a browser, which have no such file)
    if (provider === "local") {
      void mac.forget();
    }
    answered.current = true;
    close();
  };
  return (
    <SettingsDialog label={words.title} leaving={leaving} onDismiss={keep}>
      <View style={styles.head}>
        <ProviderLogo id={provider} size={44} />
        <Text variant="title.1" accessibilityRole="header">
          {words.title}
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(words.body)}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button
          label={words.confirm}
          variant="danger"
          onPress={remove}
          disabled={!editable}
          accessibilityHint={provider === "local" ? t`Removes this model. It can’t be undone.` : t`Removes this key. It can’t be undone.`}
          testID="model-remove-confirm"
        />
        <DeclineButton
          label={t`Not now`}
          onPress={keep}
          accessibilityHint={provider === "local" ? t`The model stays` : t`The key stays`}
          testID="model-remove-keep"
        />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  head: { gap: 10 },
  actions: { gap: 10, marginTop: 4 },
});
