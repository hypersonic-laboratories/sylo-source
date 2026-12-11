/**
 * Forget everything (/mepedia/forget): the page that removes every note listed. It says how many there are and what forgetting them
 * does, offers Export first, and takes a hold. There is no put-back, and the page says so.
 *
 *   Forget everything
 *   Sylo will forget all 14 notes listed in Mepedia.
 *   Their words leave Sylo at once. They leave the stored history kept apart from Sylo as soon as Sylo reaches it, and aren’t sent
 *   there again. Backups can hold a copy for a limited time. A note added after you hold stays. There’s no put-back for this.
 *   ┌ Export notes ………………………… [ Markdown ] [ JSON ] ┐
 *   ( Hold to forget 14 notes )
 *   [ Keep them ]
 *
 * - The number is of the notes this device has listed, every page of them: older ones are read first, and the hold isn't there until
 *   they are. What is sent names the newest note listed, so a note added afterwards stays (./live `forgetAll`).
 * - The hold is for the list the page was drawn for. If the notes change while the page is open (in their number, or only in which
 *   they are), the hold starts over and rests a moment first, and a hold that completes for a list that has moved forgets nothing and
 *   says so.
 * - "Forgetting…" until your Sylo says how many went; then that number, never the one asked for. A removal that didn't happen says why
 *   and what is still listed.
 * - Nothing here is a swipe or a default: leaving the page forgets nothing.
 * - Reached only where the source can forget (the list's own foot leads here); anywhere else the route leads back to the list.
 */
import { router, Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { announce } from "@/design";
import { REST_MS } from "@/features/chat/cards/rest";
import { Group, SettingsPage } from "@/features/settings/parts";
import { useAgentName } from "@/state/onboarding";
import { Button, HoldToForget, lastWordsTogether, Text } from "@/ui";

import { ExportPanel } from "./ExportPanel";
import type { NotedSource } from "./source";
import { useNotedState } from "./use-noted";
import { forgetAllView, shownList } from "./view";

export function ForgetAllScreen({ source }: { source: NotedSource }) {
  const name = useAgentName();
  const state = useNotedState(source);
  const does = source.does;
  const view = forgetAllView(state, name);

  // every page of the list, before the page states a number
  const needsAll = state.more && state.status === "ready" && !state.readingAll && state.forgetAll === undefined;
  useEffect(() => {
    if (needsAll) does?.readAll();
  }, [needsAll, does]);

  // what the last visit left (a removal's outcome nobody dismissed) is let go on the way in and on the way out: the page opens on
  // the list as it is, never on an old answer
  useEffect(() => {
    does?.settleForgetAll();
    return () => does?.settleForgetAll();
  }, [does]);

  // what the page says is said aloud when it changes (iOS; Android and the web hear the live region). Not on arriving: a screen
  // reader reads the page itself then.
  const said = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (said.current !== undefined && said.current !== view.lead)
      announce(view.lead, { assertive: state.forgetAll?.kind === "failed", shownIn: "live-region" });
    said.current = view.lead;
  }, [view.lead, state.forgetAll?.kind]);

  // the hold is for the list this page was drawn for. It rests after that list changes, in its number or only in which notes it
  // holds: a finger already down was holding for another list
  const [shown, setShown] = useState(() => shownList(undefined, state.lines));
  if (shown.lines !== state.lines) setShown(shownList(shown, state.lines));
  const holdFor = view.hold === undefined ? undefined : shown.turn;
  const [rested, setRested] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    since.current = Date.now();
    setRested(false);
    if (holdFor === undefined) return;
    const t = setTimeout(() => setRested(true), REST_MS);
    return () => clearTimeout(t);
  }, [holdFor]);

  const leave = () => {
    if (view.settled) does?.settleForgetAll();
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
            // a hold begun for one list completes nothing for another: the control starts over when the list changes
            key={holdFor}
            label={view.hold.label}
            action={view.hold.action}
            hint={view.hold.hint}
            disabled={!rested}
            onConfirm={() => {
              const hold = view.hold;
              if (hold === undefined || Date.now() - since.current < REST_MS) return;
              does.forgetAll({ count: hold.count, newest: hold.newest });
            }}
          />
        ) : null}
        <Button
          variant={view.hold ? "secondary" : "ink"}
          label={view.keep}
          haptic={null}
          disabled={view.busy && state.forgetAll?.kind === "forgetting"}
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
