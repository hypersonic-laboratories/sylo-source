/**
 * Remote's own settings: what the thread shows, and what your sessions may use of your Sylo. Plain switches in the settings style, one place for both;
 * they are yours and apply to every computer (./settings.ts says what each does and where it starts).
 *
 *   ┌──────────────────────────────────────┐
 *   │ (‹)  Code settings                   │
 *   │ CONVERSATION                         │
 *   │ Show tool calls                [off] │
 *   │ WHERE SESSIONS RUN                   │
 *   │ Computers                          › │   the app's Settings page for your computers
 *   │ JOURNAL                              │
 *   │ Add my sessions to my Journal  [on]  │
 *   │ WHAT YOUR SESSIONS CAN USE           │   drawn once something enforces them (ENFORCED)
 *   │ Memory [on]  Journal, add a line [on]│
 *   │ Journal, read [off]  Tasks [on] …    │
 *   │ Turn off coding sessions             │
 *   │ All settings                       › │   the app's own Settings
 *   └──────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { useMemo } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppsRecord } from "@/apps/record";
import { Group, Row, ToggleRow } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { PageFrame } from "@/nav/frame";
import { useSession } from "@/session/session";
import { Button } from "@/ui";
import { openComputers } from "./computersPage";
import { setRemoteJournal } from "./journalSwitch";
import { Bar } from "./Parts";
import { type Switch, setSwitch, useCodeSettings } from "./settings";
import { setup } from "./setup";
import { useCode } from "./store";

/**
 * Whether anything enforces the switches below yet. They are saved, but a session reads them only once the server side of Sylo's command tool does (#1948's
 * `sylo` tool, and the Journal's own switch): until then a switch that says "off" would promise what nothing keeps, so the page does not draw them.
 */
const ENFORCED = false;

/** Each switch's title and what it does, in the words of the page. */
const canUse = (): readonly {
  readonly key: Exclude<Switch, "tools" | "journalWrite" | "picturesInPanel">;
  readonly title: string;
  readonly line: string;
}[] => [
  { key: "memory", title: t`Memory`, line: t`Look things up in your notes and add what you say here. Private notes stay out.` },
  { key: "journalRead", title: t`Journal, read`, line: t`Read what you did on other days. Off keeps your days out of a session.` },
  { key: "tasks", title: t`Tasks`, line: t`Start tasks and keep a to-do list. It sees only the ones it started.` },
  { key: "allTasks", title: t`All of my tasks`, line: t`Let it see every task and to-do of yours, by title.` },
  { key: "browser", title: t`Browser`, line: t`Use your Chrome to look things up. Sign-ins stay with you.` },
  { key: "vault", title: t`Vault`, line: t`Fill in a login or a card. You approve every fill on your phone.` },
  { key: "pay", title: t`Payments`, line: t`Pay through Sylo. You approve every payment on your phone.` },
];

export function SettingsScreen() {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const on = useCodeSettings();
  const record = useAppsRecord();
  const chat = useSession((s) => s.chat);
  const source = useCode((s) => s.source);
  const hosts = useCode((s) => s.snapshot.hosts);
  const online = useMemo(() => hosts.filter((h) => h.online).map((h) => h.id), [hosts]);
  return (
    <View style={styles.fill}>
      <Bar title={t`Code settings`} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 96 }} showsVerticalScrollIndicator={false}>
        <PageFrame>
          <Group title={t`Conversation`}>
            <ToggleRow
              title={t`Show tool calls`}
              line={t`Show each step a session takes, in the thread. Off, you read just the conversation.`}
              value={on.tools}
              onChange={(v) => setSwitch("tools", v)}
            />
            <ToggleRow
              title={t`Open pictures in the side panel`}
              line={t`On a wide window, a picture opens beside the thread with your other files. Off, it opens full screen, where you can zoom and pan.`}
              value={on.picturesInPanel}
              onChange={(v) => setSwitch("picturesInPanel", v)}
            />
          </Group>
          <Group title={t`Where sessions run`}>
            <Row
              title={t`Computers`}
              line={t`The computers you start and read sessions on.`}
              chevron
              onPress={() => openComputers()}
              accessibilityHint={t`Opens the settings for your computers`}
            />
          </Group>
          <Group title={t`Journal`} note={t`This applies to every computer.`}>
            <ToggleRow
              title={t`Add my sessions to my Journal`}
              line={t`When a coding session ends, add a line about it to your Journal. Off, nothing of a session is added, and none leaves your computer.`}
              value={on.journalWrite}
              onChange={(v) => setRemoteJournal(chat, v)}
            />
          </Group>
          {ENFORCED ? (
            <Group title={t`What your sessions can use`} note={t`These apply to every computer. A session can only use what is on here.`}>
              {canUse().map((row) => (
                <ToggleRow
                  key={row.key}
                  title={row.title}
                  line={row.line}
                  value={row.key === "allTasks" ? on.tasks && on.allTasks : on[row.key]}
                  onChange={(v) => setSwitch(row.key, v)}
                  disabled={row.key === "allTasks" && !on.tasks}
                />
              ))}
            </Group>
          ) : null}
          {record.added("remote") ? (
            <View style={styles.off}>
              <Button
                label={t`Turn off coding sessions`}
                variant="ghost"
                block={false}
                accessibilityHint={t`You can turn them on again from Code's first screen`}
                onPress={() => {
                  // what turning it on set up on the Macs goes with it
                  if (source?.setup) void setup.disable(source, online);
                  record.uninstall("remote");
                }}
              />
            </View>
          ) : null}
          {/* the way to the rest of the app's settings, which the sidebar's gear no longer opens while Remote is on show */}
          <Group>
            <Row title={t`All settings`} chevron onPress={() => router.push("/settings")} accessibilityHint={t`Opens the app's settings`} />
          </Group>
        </PageFrame>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  off: { alignItems: "flex-start", paddingHorizontal: 12, paddingTop: 8 },
});
