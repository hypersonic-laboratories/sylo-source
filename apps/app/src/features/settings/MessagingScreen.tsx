/**
 * Messaging channels (the founder's tab): text Sylo from the apps you already use. Designed in the
 * Connectors' language, since it is one: a plate, the name, what it covers, Connect or Disconnect.
 *
 *   Text Sylo from the apps you already use. It answers there, and anything that needs your yes still
 *   comes to this app.
 *   ┌ [M] Messages   iMessage and texts, from your number      Connect ┐
 *   │ [W] WhatsApp   Connected · +1 ···0132                 Disconnect │
 *   │ [T] Telegram   Chats on Telegram                         Connect │
 *   └────────────────────────────────────────────────────────────────┘
 *   Prototype: nothing is connected yet.
 *
 * - Connect opens the setup sheet (Sylo's number and a code to send; /settings/channel). While the
 *   pod looks for the code the row says "Connecting…" and holds its place.
 * - Disconnect is at once, with Undo, and no guilt.
 *
 * Dev: /settings/messaging?state=none|whatsapp|connecting · ?autoplay=disconnect (the Undo toast, held).
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { CHANNELS, type ChannelId, type ChannelsSeed, useChannels } from "./messaging";
import { LetterPlate } from "./Plate";
import { LEDE } from "./page-air";
import { Group, PLATE_INSET, Row, SettingsPage } from "./parts";

const SEEDS: Record<string, ChannelsSeed> = { none: "none", whatsapp: "whatsapp", connecting: "linking" };

export function MessagingScreen() {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string }>();
  // dev: seeded before the first paint (a layout effect: never a store write during a render)
  useLayoutEffect(() => {
    if (__DEV__ && params.state && SEEDS[params.state]) useChannels.getState().seed(SEEDS[params.state]);
    if (__DEV__ && params.autoplay === "disconnect") useChannels.getState().seed("whatsapp");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!__DEV__ || params.autoplay !== "disconnect") return;
    const t = setTimeout(() => useChannels.getState().unlink("whatsapp"), 1600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const links = useChannels((s) => s.links);
  const pending = useChannels((s) => s.pending);
  const undoable = useChannels((s) => s.undoable);

  const sentenceName = sentenceCase(name);
  const connect = (id: ChannelId) => {
    useChannels.getState().begin(id);
    router.push(`/settings/channel?id=${id}` as Href);
  };

  return (
    <View style={styles.fill}>
      <SettingsPage title={t`Messaging channels`} footer={t`Prototype: nothing is connected yet.`}>
        <Text variant="body" color="secondary" style={styles.lede}>
          {lastWordsTogether(
            t`Text ${name} from the apps you already use. ${sentenceName} answers there. Anything that needs your yes still comes to this app.`,
          )}
        </Text>
        <Group inset={PLATE_INSET}>
          {CHANNELS.map((c) => {
            const link = links[c.id];
            const connecting = pending?.channel === c.id && pending.phase === "linking";
            const channelName = c.name;
            const handle = link?.handle ?? "";
            return (
              <Row
                key={c.id}
                leading={<LetterPlate letter={c.letter} ink={c.ink} />}
                title={c.name}
                line={link ? t`Connected · ${handle}` : connecting ? t`Connecting…` : c.covers}
                action={
                  link
                    ? {
                        label: t`Disconnect`,
                        onPress: () => useChannels.getState().unlink(c.id),
                        hint: t`${sentenceName} stops answering you on ${channelName}. You can undo it.`,
                      }
                    : {
                        label: t`Connect`,
                        onPress: () => connect(c.id),
                        busy: connecting,
                        disabled: !!pending && !connecting,
                        hint: t`Shows ${name}’s number and a code to send from ${channelName}`,
                      }
                }
              />
            );
          })}
        </Group>
      </SettingsPage>
      <Toast
        message={undoable?.message ?? null}
        onDone={() => useChannels.getState().dismissUndo()}
        action={{ label: t`Undo`, onPress: () => useChannels.getState().undo() }}
        bottom={insets.bottom + 16}
        // dev: the disconnect's toast holds for a headless look
        life={__DEV__ && params.autoplay === "disconnect" ? 20_000 : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  lede: LEDE,
});
