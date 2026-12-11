/**
 * Computers: where you watch your Sylo use the web for you, and take control. The tasks open now are tiles at the top, each with the latest still of its
 * page, the task, how it stands and where it runs ("Dex’s Browser", "Chrome on Bison"); a task that needs you says so on its picture. Under them, the
 * linked computers and browsers your Sylo can use, each once and grouped by computer, with a dot and a word for how it stands; then the tasks that
 * ended. With nothing open, the linked computers come first (computers.ts).
 *
 *   Tasks
 *   [ page ]   [ page ]
 *   Hold seat…  Flights…
 *   ● Needs you ● Working
 *   ☁ Dex’s Browser  ◎ Chrome on Bison
 *   Linked computers
 *   ┌──────────────────────────────────────────┐
 *   │ (▭) Bison                     ● Connected │
 *   │     ◎ Chrome                  ● Connected │
 *   └──────────────────────────────────────────┘
 *   Earlier
 *   (o) Check in for AC 881
 *       Done · aircanada.com                       Yesterday  ›
 *
 * - A tile opens the task's live view (Chat's `/browser`), where you watch and take over; an earlier row opens a calm record of what happened
 *   (the task detail, features/background/TaskDetail.tsx), never a live view of a browser that has gone.
 * - The list is the chat's browser rows (what this device watched) and the Sylo's own record of tasks that ended (browserRecords.ts), so a
 *   finished task is still here after a reload or a relaunch. Nothing is a sample, and the words are the task's own, never a page's.
 * - A task's picture is the still the box sent (taskThumbs.ts), asked for while this tab shows (useThumbsWatch.ts) and drawn again as each new one comes;
 *   until one arrives a tile shows the bones of a page with the light across them for a few seconds, then its place. A task that has handed you its browser
 *   keeps the last still from before, marked "Needs you": the box takes none of a page you may be typing on. The phone fetches no favicon and draws no
 *   site's name, so it never contacts the sites your Sylo visited.
 * - On the desktop app, a link to Settings › Computer use, so the two computers are told apart: this one is your Sylo's, that one is your Mac's (or PC's).
 */

import { t } from "@lingui/core/macro";
import { router, useGlobalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import { browserName } from "@/core/browser/names";
import { useLinkedHosts } from "@/core/chat/use-chat";
import { useComputerNames } from "@/core/devices/use-computer-names";
import { useDevices } from "@/core/devices/use-devices";
import { useTheme } from "@/design";
import { taskHref } from "@/features/background/task";
import { liveBrowser } from "@/features/chat/browser/live/live";
import { useChat } from "@/features/chat/store";
import { ChromeCard } from "@/features/chrome/ChromeCard";
import { PC_HERE } from "@/features/hands/here";
import { HANDS_HERE, useHands } from "@/features/hands/store";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useThumbsWatch } from "@/features/sylo/useThumbsWatch";
import { short } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { useAgentName } from "@/state/onboarding";
import { Button, Text } from "@/ui";
import { useBrowserRecords } from "./browserRecords";
import { earlierTitle, isOpen, type TaskRow, taskRows } from "./browserRows";
import { awaitsStill, computersOf, gridWidth, rememberNames, type SeenNames, sameTile, TILE_GAP, type Tile, tileGrid, toneOf } from "./computers";
import { SAMPLE_LOOKS, seedComputersSample, useSampleHosts } from "./devComputers";
import { LinkedComputers } from "./LinkedComputers";
import { Heading, ListRow, leaveTo } from "./parts";
import { StillImage, useStill } from "./StillImage";
import { TaskTile } from "./TaskTile";
import { staleAfter } from "./taskThumbs";

export function ComputersTab({ now }: { now: number }) {
  useLanguageUpdates();
  const name = useAgentName();
  const items = useChat((s) => s.items);
  const records = useBrowserRecords((s) => s.records);
  const load = useBrowserRecords((s) => s.load);
  const linked = useLinkedHosts(useSession((s) => s.chat));
  const sample = useSampleHosts((s) => s.hosts);
  // this computer's own id, once its app is linked: the row that says it is marked "This device" (never guessed, never by name)
  const handsState = useHands((s) => s.state);
  const machine = handsState?.linked === true ? handsState.machine : undefined;
  // dev: `?computers=sample` fills the tab with the sample states (devComputers.ts), in the page and in the web's sidebar alike
  const { computers: dev } = useGlobalSearchParams<{ computers?: string }>();
  useEffect(() => {
    const look = SAMPLE_LOOKS.find((each) => each === dev);
    if (__DEV__ && look) seedComputersSample(Date.now(), look);
  }, [dev]);
  const hosts = sample ?? linked;
  const rows = useMemo(() => taskRows(items, records), [items, records]);
  const devicesState = useDevices(useSession((s) => s.devices));
  const logins = devicesState.logins;
  // the names the person gave their computers in Devices (a rename lands in the device's record): the one name every screen reads
  const names = useComputerNames(devicesState.devices);
  const named = useMemo(() => new Map(logins.filter((l) => l.isChrome === true && l.label !== undefined).map((l) => [l.grant, l.label as string])), [logins]);
  // a Mac's name is the person's content, which the server lists only while it is connected: kept here for as long as this tab is, so a Mac that went offline since keeps its name
  const seen = useRef<SeenNames>(new Map()).current;
  // the names are kept as the hosts change, before they are read: an idempotent update of a map no one else reads
  const { tiles, devices, earlier } = useMemo(() => {
    rememberNames(seen, hosts);
    return computersOf({ name, rows, hosts, named, seen, names, ...(machine === undefined ? {} : { machine }) });
  }, [name, rows, hosts, named, seen, names, machine]);
  // the cloud box's tasks have stills (a task in the person's own Chrome has none: its view is sealed already); asked for while this tab shows
  useThumbsWatch(rows.some((r) => r.hostId === undefined));
  // the earlier tasks are read when the tab shows, and again when one ends here, so a finished task is in the record at once
  const ended = useMemo(() => rows.filter((r) => r.inChat && !isOpen(r)).length, [rows]);
  useEffect(() => {
    void load();
  }, [load, ended]);

  // Sylo's Computer, with Sylo's Browser inside, is always here (computers.ts): a new account has the same first row as an old one, and says what comes next
  const nothingYet = rows.length === 0 && hosts.length === 0;
  const computers = (
    <View>
      <Heading title={t`Linked computers`} first={tiles.length === 0} />
      <LinkedComputers devices={devices} />
      {nothingYet ? (
        <Text variant="subheadline" color="secondary" style={styles.nothing}>
          {t`No browser tasks yet. When ${name} uses a website for you, you can watch it here and take control.`}
        </Text>
      ) : null}
    </View>
  );
  return (
    <View>
      {tiles.length > 0 ? (
        <View>
          <Heading title={t`Tasks`} first />
          <TileGrid tiles={tiles} />
        </View>
      ) : null}
      {computers}
      {earlier.length > 0 ? (
        <View>
          <Heading title={t`Earlier`} />
          {earlier.map((r) => (
            <EarlierRow key={r.runId} row={r} now={now} />
          ))}
        </View>
      ) : null}
      <ChromeCard hideWhenConnected />
      <MacLink />
    </View>
  );
}

function MacLink() {
  useLanguageUpdates();
  if (!HANDS_HERE) return null;
  const label = PC_HERE ? t`Your PC’s apps are in Settings` : t`Your Mac’s apps are in Settings`;
  return <Button label={label} variant="secondary" onPress={() => openSettingsPage("computer")} style={styles.link} />;
}

/** The open tasks as tiles, in rows of two (three where the column is wide), each asked for its still and opening its live view. */
function TileGrid({ tiles }: { tiles: readonly Tile[] }) {
  useLanguageUpdates();
  const name = useAgentName();
  const [width, setWidth] = useState(0);
  // rounded down: a column of 411.43 dp holds two tiles of 199, where 411 + 1 would have wrapped the second
  const onLayout = useCallback((event: LayoutChangeEvent) => setWidth(gridWidth(event.nativeEvent.layout.width)), []);
  const { tile } = tileGrid(width);
  // the box takes its turns task by task, so a working tile's still ages the slower the more tasks work
  const staleMs = staleAfter(tiles.filter(({ row }) => awaitsStill(row) && toneOf(row) === "working").length);
  const hint = `Opens ${browserName(name)}`;
  return (
    <View style={styles.tiles} onLayout={onLayout}>
      {width > 0
        ? tiles.map(({ row, place }) => (
            <StilledTile
              key={row.runId}
              row={row}
              place={place}
              width={tile}
              onPress={openLive}
              onHold={warmLive}
              staleMs={staleMs}
              hint={place.kind === "cloud" ? hint : t`Opens the live view`}
            />
          ))
        : null}
    </View>
  );
}

/**
 * The finger has stayed down on an open task's tile: its live view is asked for now, so it is further along when the full view opens.
 */
function warmLive(r: TaskRow) {
  liveBrowser()?.views.warm(r.runId);
}

/** A tile with the task's still, when the box sent one. Drawn again only when its task, place, size or still changes, never for another task's update. */
const StilledTile = memo(
  StilledTileView,
  (a, b) => sameTile(a, b) && a.width === b.width && a.onPress === b.onPress && a.onHold === b.onHold && a.staleMs === b.staleMs && a.hint === b.hint,
);

function StilledTileView({
  row,
  place,
  width,
  onPress,
  onHold,
  staleMs,
  hint,
}: {
  row: TaskRow;
  place: Tile["place"];
  width: number;
  onPress: (row: TaskRow) => void;
  onHold?: (row: TaskRow) => void;
  staleMs: number;
  hint: string;
}) {
  const still = useStill(row.runId, isOpen(row), undefined, undefined, staleMs);
  // a task in the cloud's browser gets its still from the box, so its tile waits for it, unless none will come (own Chrome, or the browser is the person's now)
  return (
    <TaskTile
      row={row}
      place={place}
      width={width}
      uri={still.uri}
      stale={still.stale}
      loading={awaitsStill(row)}
      onPress={onPress}
      onHold={onHold}
      hint={hint}
    />
  );
}

/** An open task is always one the chat holds (a record is of a task that ended), so its live view is Chat's `/browser`. */
function openLive(r: TaskRow) {
  router.push({ pathname: "/browser", params: { turn: r.id } });
}

function EarlierRow({ row, now }: { row: TaskRow; now: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // the last frame the task showed, when the box kept one (24 hours); else the globe, in a box of the same size
  const still = useStill(row.runId, false);
  const globe = (
    <View style={[styles.globe, { backgroundColor: colors.bg.sunken }, still.uri ? styles.stilled : null]}>
      {still.uri ? (
        <StillImage uri={still.uri} />
      ) : (
        <SymbolView name={{ ios: "globe", android: "public", web: "public" }} size={18} weight="regular" tintColor={colors.text.secondary} />
      )}
    </View>
  );
  return (
    <ListRow
      leading={globe}
      title={earlierTitle(row)}
      line={row.line}
      meta={short(row.at, now)}
      chevron
      onPress={() => leaveTo(taskHref(row.runId))}
      accessibilityHint={t`Opens what I did there`}
    />
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: "row", flexWrap: "wrap", columnGap: TILE_GAP, rowGap: 18, marginTop: 8 },
  globe: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  stilled: { borderRadius: 10 },
  link: { marginTop: 24 },
  nothing: { marginTop: 14, paddingHorizontal: 4 },
});
