// The hidden developer screen's body: what this app is, its connection to your Sylo, this device's keys, notifications, and the two logs,
// with Copy all. Plain and functional, in the app's own text and
// buttons; the route sets it in a Settings page.
import { useFonts } from "expo-font";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Platform, StyleSheet, View } from "react-native";
import type { ChatStore } from "../chat/store.ts";
import type { Endpoints } from "../config/endpoints.ts";
import { deviceCustodyState } from "../device/custody-state.ts";
import type { NotificationsCore } from "../notifications/notifications-core.ts";
import { useNotifications } from "../notifications/use-notifications.ts";
import { copyLabel } from "../platform/copy-feedback.ts";
import { newId } from "../platform/random.ts";
import { useCopy } from "../platform/use-copy.ts";
import { FONT_FILES } from "../theme/fonts.ts";
import { useTheme } from "../theme/theme.tsx";
import { RADIUS, SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { Text } from "../ui/text.tsx";
import { appLog } from "./app-log.ts";
import { buildFacts, type Distribution } from "./build-facts.ts";
import { readBuild, readDistribution } from "./build-source.ts";
import { type ChatFacts, dateTime, developerSections, developerText, type Row, type Section } from "./developer-model.ts";
import { busyProfile, profileBusy } from "./js-busy.ts";
import { keysFacts } from "./keys-facts.ts";
import { linkWatch } from "./link-facts.ts";
import { SyloRecord, type SyloRecordView } from "./sylo-side.ts";

export interface DeveloperPanelProps {
  readonly chat: ChatStore | undefined;
  readonly endpoints: Endpoints | undefined;
  readonly notifications: NotificationsCore | undefined;
}

/** How many of the app's log entries show at first: the rest are a press away, and Copy all copies every one. */
const FIRST_ENTRIES = 100;
/** How long the busy profile watches. */
const BUSY_MS = 20_000;
const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

export function DeveloperPanel({ chat, endpoints, notifications }: DeveloperPanelProps) {
  // Loaded already wherever the session runs; a build without one (the sample data) loads them here.
  useFonts(FONT_FILES);
  const { colors } = useTheme();
  const [distribution, setDistribution] = useState<Distribution | undefined>(undefined);
  const [isAll, setIsAll] = useState(false);
  const { phase: copied, copy: copyText } = useCopy();
  const link = useSyncExternalStore(linkWatch.subscribe, linkWatch.getSnapshot, linkWatch.getSnapshot);
  const log = useSyncExternalStore(appLog.subscribe, appLog.getSnapshot, appLog.getSnapshot);
  const chatFacts = useChatFacts(chat);
  const push = useNotifications(notifications);
  const record = useSyloRecord(chat, chatFacts?.isOpen === true);
  const recordView = useSyncExternalStore(
    record?.subscribe ?? noStore,
    () => record?.getSnapshot(),
    () => record?.getSnapshot(),
  );

  useEffect(() => {
    let isLive = true;
    readDistribution().then(
      (read) => {
        if (isLive) {
          setDistribution(read);
        }
      },
      () => undefined,
    );
    return () => {
      isLive = false;
    };
  }, []);

  const build = useMemo(() => ({ ...buildFacts(readBuild(endpoints?.env, endpoints?.connectUrl)), distribution }), [endpoints, distribution]);
  const sections = developerSections({
    build,
    link,
    chat: chatFacts,
    keys: keysFacts(deviceCustodyState(), Platform.OS === "ios" || Platform.OS === "android", dateTime),
    notifications: notifications === undefined ? undefined : push,
    log,
    sylo: recordView,
  });

  const copyAll = () => {
    void copyText(developerText(sections, Date.now()));
  };

  return (
    <View style={styles.panel}>
      <Text color="muted">What this app is, what it talks to and what it did, in codes and times only. Copy all to send it to whoever is helping.</Text>
      <Button label={copyLabel(copied, "Copy all")} onPress={copyAll} />
      {build.isSyloDev && busyProfile !== undefined ? <BusyProfiler /> : null}
      {sections.map((section) => (
        <View key={section.id} style={styles.section}>
          <SectionView section={section} limit={section.id === "app-log" && !isAll ? FIRST_ENTRIES : undefined} warningBackground={colors.warn} />
          {section.id === "app-log" ? <LogActions count={log.length} isAll={isAll} onShowAll={() => setIsAll(true)} /> : null}
          {section.id === "sylo-log" && record !== undefined ? <RecordActions record={record} view={recordView} /> : null}
        </View>
      ))}
    </View>
  );
}

/** Sylo Dev only: twenty seconds of what the JavaScript thread did, by the place that asked for the work (./js-busy.ts); also in the device log as `[busy]`. */
function BusyProfiler() {
  const [lines, setLines] = useState<readonly string[] | undefined>(undefined);
  const [isRunning, setIsRunning] = useState(false);
  const run = () => {
    setIsRunning(true);
    setLines(undefined);
    void profileBusy(BUSY_MS).then((read) => {
      setLines(read);
      setIsRunning(false);
    });
  };
  return (
    <View style={styles.section}>
      <Button kind="secondary" label="Find what keeps JavaScript busy" isBusy={isRunning} isDisabled={isRunning} onPress={run} />
      {lines === undefined
        ? null
        : lines.map((line, index) => (
            <Text key={`${index}:${line}`} variant="caption" selectable style={styles.entry}>
              {line}
            </Text>
          ))}
    </View>
  );
}

/** Show every entry of the app's log, or clear it. */
function LogActions({ count, isAll, onShowAll }: { readonly count: number; readonly isAll: boolean; readonly onShowAll: () => void }) {
  return (
    <>
      {count > FIRST_ENTRIES && !isAll ? <Button kind="secondary" label={`Show all ${count} entries`} onPress={onShowAll} /> : null}
      {count === 0 ? null : <Button kind="plain" label="Clear the app's log" onPress={() => appLog.clear()} />}
    </>
  );
}

/** Ask again for your Sylo's newest entries, or for the older ones below those held. */
function RecordActions({ record, view }: { readonly record: SyloRecord; readonly view: SyloRecordView | undefined }) {
  return (
    <>
      {view?.more === true ? <Button kind="secondary" label="Show older entries" isBusy={view.isAsking} onPress={() => record.older()} /> : null}
      <Button kind="plain" label="Ask your Sylo again" isDisabled={view?.isAsking === true} onPress={() => record.refresh()} />
    </>
  );
}

/** Your Sylo's record for the screen: asked for when it opens, and again whenever the connection opens. */
function useSyloRecord(chat: ChatStore | undefined, isOpen: boolean): SyloRecord | undefined {
  const record = useMemo(() => (chat === undefined ? undefined : new SyloRecord(chat, newId)), [chat]);
  useEffect(() => () => record?.dispose(), [record]);
  useEffect(() => {
    // Asked once the connection opens; a first ask while it's closed answers at once that it couldn't be sent.
    if (record !== undefined && (isOpen || record.getSnapshot().state === "asking")) {
      record.refresh();
    }
  }, [record, isOpen]);
  return record;
}

function SectionView({
  section,
  limit,
  warningBackground,
}: {
  readonly section: Section;
  readonly limit: number | undefined;
  readonly warningBackground: string;
}) {
  const { colors } = useTheme();
  const rows = limit === undefined ? section.rows : section.rows.slice(0, limit);
  return (
    <View style={styles.section}>
      <Text variant="heading" accessibilityRole="header">
        {section.title}
      </Text>
      {rows.length === 0 ? null : (
        <View style={[styles.rows, { borderColor: colors.border }]}>
          {rows.map((row, index) => (
            <RowView key={`${index}:${row.label}`} row={row} warningBackground={warningBackground} />
          ))}
        </View>
      )}
      {section.note === undefined ? null : (
        <Text variant="footnote" color="muted">
          {section.note}
        </Text>
      )}
    </View>
  );
}

function RowView({ row, warningBackground }: { readonly row: Row; readonly warningBackground: string }) {
  if (row.label === "") {
    return (
      <Text variant="caption" selectable style={styles.entry}>
        {row.value}
      </Text>
    );
  }
  return (
    <View style={[styles.row, row.isWarning === true ? { backgroundColor: warningBackground } : null]}>
      <Text variant="footnote" color={row.isWarning === true ? "warnText" : "muted"}>
        {row.label}
      </Text>
      <Text variant="subhead" color={row.isWarning === true ? "warnText" : "text"} selectable>
        {row.value}
      </Text>
    </View>
  );
}

/** The chat's connection as the screen shows it, read again only when one of these changes, not on every frame of the conversation. */
function useChatFacts(chat: ChatStore | undefined): ChatFacts | undefined {
  const last = useRef<ChatFacts | undefined>(undefined);
  const read = (): ChatFacts | undefined => {
    if (chat === undefined) {
      return undefined;
    }
    const { status, isOpen, isOutdated } = chat.getSnapshot();
    const was = last.current;
    if (was !== undefined && was.status === status && was.isOpen === isOpen && was.isOutdated === isOutdated) {
      return was;
    }
    last.current = { status, isOpen, isOutdated };
    return last.current;
  };
  return useSyncExternalStore(chat?.subscribe ?? noStore, read, read);
}

const noStore = (): (() => void) => () => undefined;

const styles = StyleSheet.create({
  panel: { gap: SPACE.lg, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md },
  section: { gap: SPACE.sm },
  rows: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, paddingVertical: SPACE.xs, overflow: "hidden" },
  row: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs, gap: 2 },
  entry: { paddingHorizontal: SPACE.md, paddingVertical: 2, fontFamily: MONO },
});
