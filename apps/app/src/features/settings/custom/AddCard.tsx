/**
 * The Add card in the chat: what your Sylo proposed with `sylo app add`, drawn from the proposal this device was told of (a Connect card's name is
 * `add-` and the proposal's id). Its one button is the person's tap, and nothing is connected before it; the card shows the server's host and the host
 * the person signs in at, which the sign-in page's check holds to.
 */
import { t } from "@lingui/core/macro";
import { useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { UiPanel } from "@/features/chat/ui/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { type AddCardProgress, addCardView } from "./custom-connectors";
import { useCustomSource } from "./use-custom";

export function UiAddCard({ proposalId }: { proposalId: string }) {
  useLanguageUpdates();
  const source = useCustomSource();
  const proposal = useSyncExternalStore(
    source.subscribe,
    () => source.proposed(proposalId),
    () => source.proposed(proposalId),
  );
  const [progress, setProgress] = useState<AddCardProgress>({ step: "ask" });
  // the proposal stays in view once the tap took it, so the card keeps its words until the end
  const [shown, setShown] = useState(proposal);
  if (proposal !== undefined && shown === undefined) setShown(proposal);
  const view = addCardView(proposal ?? shown, progress);
  const connect = (): void => {
    setProgress({ step: "working", phase: "preparing" });
    void source
      .connect({ proposalId }, (phase) => setProgress({ step: "working", phase }))
      .then((end) => setProgress(end.kind === "connected" ? { step: "done", tools: end.tools } : { step: "failed", code: end.code }));
  };
  const again = (): void => setProgress({ step: "ask" });
  const label = view.phase === "ask" ? `${view.line}. ${view.by}` : view.line;
  return (
    <UiPanel style={styles.card} accessibilityLabel={label}>
      <Text variant="headline" accessibilityRole="header" accessibilityLiveRegion="polite">
        {view.line}
      </Text>
      {view.phase === "ask" ? (
        <>
          <Text variant="footnote" color="secondary">
            {view.by}
          </Text>
          <View style={styles.facts}>
            {view.facts.map((fact) => (
              <View key={fact.name} style={styles.fact}>
                <Text variant="footnote" color="secondary">
                  {fact.name}
                </Text>
                <Text variant="body" wholeWords>
                  {fact.value}
                </Text>
              </View>
            ))}
          </View>
          <Button size="card" label={view.connect} onPress={connect} testID="custom-add-card" />
        </>
      ) : view.phase === "failed" ? (
        <>
          <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
            {t`Nothing was added.`}
          </Text>
          {view.retry ? <Button size="card" label={t`Try again`} onPress={again} /> : null}
        </>
      ) : (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
          {view.detail}
        </Text>
      )}
    </UiPanel>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  facts: { gap: 8 },
  fact: { gap: 2 },
});
