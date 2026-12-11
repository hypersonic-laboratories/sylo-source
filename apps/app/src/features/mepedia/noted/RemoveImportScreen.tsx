/**
 * Remove an import (/mepedia/remove?batch=…): the page that forgets every note one import brought in. It says how many there are,
 * where and when they came from, and what forgetting them does, offers Export first, and takes a hold. There is no put-back, and the
 * page says so before the hold.
 *
 *   Remove an import
 *   Sylo will forget the 9 notes brought in from ChatGPT on Mon, Oct 12.
 *   Their words leave Sylo at once. They leave the stored history kept apart from Sylo as soon as Sylo reaches it, and aren’t sent
 *   there again. Backups can hold a copy for a limited time. There’s no put-back for this.
 *   ┌ Export notes ………………………… [ Markdown ] [ JSON ] ┐
 *   ( Hold to remove 9 notes )
 *   [ Keep them ]
 *
 * - Which notes: the ones that carry this import's id, and no others. Every note brought in carries the id its import shares, your
 *   Sylo removes by that id, and the page counts the notes listed with it, every page of the list read first. A note of the import
 *   that was corrected since is still one of them, and the page says so.
 * - The hold is for the number it shows. If the notes change while the page is open, the hold starts over on the new number and rests a
 *   moment first, and a hold that completes for a list that has moved removes nothing and says so (./live `removeImport`).
 * - "Removing…" until your Sylo says how many went; then that number, never the one asked for.
 * - Nothing here is a swipe or a default: leaving the page removes nothing.
 * - Reached only where the source can forget; anywhere else the route leads back to the list.
 */
import { router, Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { announce } from "@/design";
import { REST_MS } from "@/features/chat/cards/rest";
import { Group, SettingsPage } from "@/features/settings/parts";
import { useNow } from "@/features/things/useNow";
import { useAgentName } from "@/state/onboarding";
import { Button, HoldToForget, lastWordsTogether, Text } from "@/ui";

import { ExportPanel } from "./ExportPanel";
import { removeImportView } from "./import-view";
import type { NotedSource } from "./source";
import { useNotedState } from "./use-noted";

export function RemoveImportScreen({ source, batch }: { source: NotedSource; batch: string }) {
  const name = useAgentName();
  const now = useNow();
  const state = useNotedState(source);
  const does = source.does;
  const view = removeImportView(state, batch, name, now);

  // every page of the list, before the page states a number
  const needsAll = state.more && state.status === "ready" && !state.readingAll && state.removingImport === undefined;
  useEffect(() => {
    if (needsAll) does?.readAll();
  }, [needsAll, does]);

  // what the last visit left (a removal's outcome nobody dismissed) is let go on the way in and on the way out
  useEffect(() => {
    does?.settleRemoveImport();
    return () => does?.settleRemoveImport();
  }, [does]);

  // what the page says is said aloud when it changes (iOS; Android and the web hear the live region). Not on arriving.
  const said = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (said.current !== undefined && said.current !== view.lead)
      announce(view.lead, { assertive: state.removingImport?.kind === "failed", shownIn: "live-region" });
    said.current = view.lead;
  }, [view.lead, state.removingImport?.kind]);

  // the hold rests after the number it is for changes: a finger already down was holding for another number
  const count = view.hold?.count;
  const [rested, setRested] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    since.current = Date.now();
    setRested(false);
    if (count === undefined) return;
    const t = setTimeout(() => setRested(true), REST_MS);
    return () => clearTimeout(t);
  }, [count]);

  const leave = () => {
    if (view.settled) does?.settleRemoveImport();
    if (router.canGoBack()) router.back();
    else router.replace("/mepedia");
  };

  return (
    <SettingsPage title={view.title}>
      <Stack.Screen options={{ title: view.title }} />
      <Group>
        <View style={styles.block}>
          <Text variant="headline" accessibilityLiveRegion="polite" aria-live="polite" style={styles.tabular}>
            {view.lead}
          </Text>
          {view.body.map((line) => (
            <Text key={line} variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
              {lastWordsTogether(line)}
            </Text>
          ))}
        </View>
      </Group>
      {view.offersExport && does ? (
        <Group>
          <View style={styles.block}>
            <ExportPanel state={state} does={does} name={name} />
          </View>
        </Group>
      ) : null}
      <View style={styles.acts}>
        {view.hold && does ? (
          <HoldToForget
            // a hold begun for one number completes nothing for another: the control starts over when the number changes
            key={view.hold.count}
            label={view.hold.label}
            action={view.hold.action}
            hint={view.hold.hint}
            disabled={!rested}
            onConfirm={() => {
              const hold = view.hold;
              if (hold === undefined || Date.now() - since.current < REST_MS) return;
              does.removeImport({ batch: hold.batch, count: hold.count, newest: hold.newest });
            }}
          />
        ) : null}
        <Button
          variant={view.hold ? "secondary" : "ink"}
          label={view.keep}
          haptic={null}
          disabled={view.busy && state.removingImport?.kind === "removing"}
          onPress={leave}
        />
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  block: { paddingHorizontal: 16, paddingVertical: 14, gap: 8 },
  acts: { gap: 12, marginTop: 24 },
  tabular: { fontVariant: ["tabular-nums"] },
});
