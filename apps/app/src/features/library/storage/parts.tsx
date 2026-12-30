/**
 * The storage breakdown's parts, shared by the phone's pages (./pages.tsx) and the wide web's inspector (./Inspector.tsx), in the Settings look (Group and Row):
 *
 *   14.2 GB of 25 GB used            the number in the Plan screen's words
 *   Plus plan
 *   ▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱         the five parts as one bar, against the room
 *   ● Files                3.1 GB    one row per part, Apps opens its list
 *   ● Photos and video     5.8 GB
 *   ● Apps              3.4 GB  ›
 *   ○ Free                10.8 GB
 *   Make room                        only when the Drive is nearly full or full: the three biggest things
 *
 * Every figure comes from the one reading (./model.ts), so the parts add up to the used number beside them.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, type TextStyle, View } from "react-native";
import { radius, useTheme } from "@/design";
import { Group, Row } from "@/features/settings/parts";
import { dayLabel } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, siteFill, Text } from "@/ui";
import type { LibraryItem } from "../types";
import { itemCount, nameAndSize, sizeOf } from "../words";
import type { AppFolder } from "./folder";
import {
  type AppRow,
  freeWords,
  givenByWords,
  makeRoom,
  type Notice,
  overageWords,
  partLabel,
  planWords,
  type StorageView,
  type Thing,
  usedWords,
} from "./model";
import { PlacesGroup } from "./Places";

const tabular: TextStyle = { fontVariant: ["tabular-nums"] };

// ───────────────────────────────────────── the bar

export type Segment = { key: string; bytes: number; color: string };

/** Segments as one bar against `total`: each is as wide as its share (never under a hairline while it holds anything), parted by the track's own colour. */
export function SegmentBar({
  segments,
  total,
  height = 8,
  label,
  gap,
}: {
  segments: readonly Segment[];
  total: number;
  height?: number;
  label: string;
  gap?: string;
}) {
  const { colors } = useTheme();
  const apart = gap ?? colors.bg.canvas;
  const shown = segments.filter((s) => s.bytes > 0);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={[styles.track, { height, borderRadius: height / 2, backgroundColor: colors.bg.sunken }]}
    >
      {shown.map((s, i) => (
        <View
          key={s.key}
          style={{
            width: `${total > 0 ? Math.max((s.bytes / total) * 100, 0.6) : 0}%`,
            backgroundColor: s.color,
            borderEndWidth: i < shown.length - 1 ? 1.5 : 0,
            borderEndColor: apart,
          }}
        />
      ))}
    </View>
  );
}

/** The five parts as one bar against the room. */
export function StorageBar({ view, height = 8, gap }: { view: StorageView; height?: number; gap?: string }) {
  const { colors } = useTheme();
  // no limit to measure against: a bar would say a share of nothing
  if (view.unbounded) {
    return null;
  }
  if (!view.parts) {
    return (
      <SegmentBar
        segments={[{ key: "used", bytes: view.used, color: colors.accent.solid }]}
        total={view.limit}
        height={height}
        label={usedWords(view)}
        {...(gap ? { gap } : {})}
      />
    );
  }
  return (
    <SegmentBar
      segments={view.parts.map((p) => ({ key: p.id, bytes: p.bytes, color: colors.storage[p.id] }))}
      total={view.limit}
      height={height}
      label={usedWords(view)}
      {...(gap ? { gap } : {})}
    />
  );
}

export function Dot({ color, size: d = 12 }: { color: string; size?: number }) {
  return <View accessible={false} style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: color }} />;
}

function FreeDot() {
  const { colors } = useTheme();
  return <View accessible={false} style={[styles.free, { borderColor: colors.border.strong }]} />;
}

// ───────────────────────────────────────── the breakdown

/** The room left, as a screen reader says it ("Free, 10.8 GB"). */
const freeAloud = (bytes: number) => {
  const left = freeWords(bytes);
  return t`Free, ${left}`;
};

/** What a part or an app holds, as a screen reader says it ("Files, 3.1 GB"). */
const said = (name: string, bytes: number) => `${name}, ${sizeOf(bytes)}`;

export function UsedHeading({ view, inspector = false }: { view: StorageView; inspector?: boolean }) {
  useLanguageUpdates();
  const limit = sizeOf(view.limit);
  const given = view.givenBy !== undefined ? givenByWords(view.givenBy) : undefined;
  return (
    <View>
      <Text variant={inspector ? "title.3" : "numeric.display"} style={tabular} accessibilityRole="header" accessibilityLabel={usedWords(view)}>
        {inspector ? usedWords(view) : sizeOf(view.used)}
      </Text>
      {inspector ? null : (
        <Text variant="subheadline" color="secondary" style={tabular}>
          {view.unbounded ? t({ message: "used", context: "space, after a size" }) : t`of ${limit} used`}
        </Text>
      )}
      {given !== undefined || view.plan ? (
        <Text variant="footnote" color="secondary" style={styles.caption}>
          {given !== undefined ? t`Given by ${given}` : planWords(view.plan ?? "")}
        </Text>
      ) : null}
      {view.overage ? (
        <Text variant="footnote" color="secondary" style={styles.caption}>
          {overageWords(view.overage)}
        </Text>
      ) : null}
    </View>
  );
}

/** Near the limit or at it: the typed words, in the status colour, as an alert. */
export function RoomNotice({ notice }: { notice: Notice }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const words = notice;
  const full = notice.room === "full";
  const ink = full ? colors.status.dangerText : colors.status.warningText;
  return (
    <View accessibilityRole="alert" style={[styles.notice, { backgroundColor: full ? colors.status.dangerSubtle : colors.status.warningSubtle }]}>
      <SymbolView
        name={{
          ios: full ? "exclamationmark.circle.fill" : "exclamationmark.triangle.fill",
          android: full ? "error" : "warning",
          web: full ? "error" : "warning",
        }}
        size={18}
        tintColor={ink}
      />
      <Text variant="subheadline" style={[styles.flex, { color: ink }]}>
        <Text variant="subheadline.strong" style={{ color: ink }}>{`${words.title} `}</Text>
        {words.body}
      </Text>
    </View>
  );
}

/** One row per part, Apps leading to its list, and what is left. Without a breakdown (an older Sylo) there is only what is left. */
export function PartsGroup({ view, onApps }: { view: StorageView; onApps?: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <Group>
      {(view.parts ?? []).map((p) => (
        <Row
          key={p.id}
          leading={<Dot color={colors.storage[p.id]} />}
          title={partLabel(p.id)}
          detail={sizeOf(p.bytes)}
          accessibilityLabel={said(partLabel(p.id), p.bytes)}
          {...(p.id === "apps" && onApps ? { chevron: true, onPress: onApps, accessibilityHint: t`Shows each app's share` } : {})}
        />
      ))}
      {view.unbounded ? null : <Row leading={<FreeDot />} title={t`Free`} detail={freeWords(view.free)} accessibilityLabel={freeAloud(view.free)} />}
    </Group>
  );
}

/** The biggest things, apps and files together: where to look first to make room. */
export function MakeRoomGroup({ view, items, onThing }: { view: StorageView; items: readonly LibraryItem[]; onThing: (thing: Thing) => void }) {
  useLanguageUpdates();
  const things = makeRoom(view, items);
  if (things.length === 0) return null;
  return (
    <Group title={t`Make room`} note={t`The biggest things in your Drive. Open one to see what you can let go of.`}>
      {things.map((thing) => (
        <Row
          key={`${thing.kind}:${thing.id}`}
          title={thing.name}
          line={thing.note}
          detail={sizeOf(thing.bytes)}
          chevron
          onPress={() => onThing(thing)}
          accessibilityLabel={said(thing.name, thing.bytes)}
          accessibilityHint={thing.kind === "app" ? t`Opens the app's folder` : t`Opens it`}
        />
      ))}
    </Group>
  );
}

/** The whole breakdown, in the order a person reads it. `notice` says which limit is near (./model.ts `noticeOf`). */
export function Breakdown({
  view,
  notice,
  items,
  inspector = false,
  onApps,
  onThing,
  onNote,
  plan,
}: {
  view: StorageView;
  notice: Notice | undefined;
  items: readonly LibraryItem[];
  inspector?: boolean;
  onApps?: () => void;
  onThing: (thing: Thing) => void;
  /** Says a short note on the page (a bucket was added). */
  onNote?: (note: string) => void;
  /** The way to Plan and Sparks, where plans and storage are bought. */
  plan?: () => void;
}) {
  useLanguageUpdates();
  const pod = view.givenBy !== undefined;
  return (
    <View style={styles.stack}>
      <UsedHeading view={view} inspector={inspector} />
      <StorageBar view={view} height={inspector ? 10 : 12} />
      {notice ? <RoomNotice notice={notice} /> : null}
      {view.parts ? <PartsGroup view={view} {...(onApps ? { onApps } : {})} /> : <NoParts view={view} />}
      {notice ? <MakeRoomGroup view={view} items={items} onThing={onThing} /> : null}
      <PlacesGroup view={view} {...(onNote ? { onNote } : {})} />
      {plan && !pod && !view.unbounded ? (
        <Group>
          <Row
            title={t`Plan and Sparks`}
            line={view.plan ? `${planWords(view.plan)}, ${sizeOf(view.limit)}` : undefined}
            chevron
            onPress={plan}
            accessibilityHint={t`Opens Plan and Sparks`}
          />
        </Group>
      ) : null}
    </View>
  );
}

/** The reading keeps missing (the Library list's own count): said plainly, in the list's own words, and the reader goes on trying. */
export function Unreadable() {
  useLanguageUpdates();
  return (
    <View style={styles.stack} accessibilityRole="alert">
      <Text variant="title.3">
        <Trans>Taking longer than usual</Trans>
      </Text>
      <Text variant="subheadline" color="secondary">
        <Trans>Your Sylo has not answered yet. What is using your space will show here when it does.</Trans>
      </Text>
    </View>
  );
}

/** An app page for an id that is none of the person's apps: said plainly, with nothing made up from the id. */
export function AppNotFound() {
  useLanguageUpdates();
  return (
    <View style={styles.stack} accessibilityRole="alert">
      <Text variant="title.3">
        <Trans>App not found</Trans>
      </Text>
      <Text variant="subheadline" color="secondary">
        <Trans>Your Drive has nothing from an app with that name.</Trans>
      </Text>
    </View>
  );
}

/** A Sylo that sends the two numbers only: the one bar and what is left (nothing to update: the split comes with the Sylo's own reading). */
function NoParts({ view }: { view: StorageView }) {
  useLanguageUpdates();
  return (
    <Group note={t`A breakdown of what is using your space will show here.`}>
      <Row title={t`Used`} detail={sizeOf(view.used)} />
      {view.unbounded ? null : <Row leading={<FreeDot />} title={t`Free`} detail={freeWords(view.free)} />}
    </Group>
  );
}

// ───────────────────────────────────────── apps

/** An app's tile: its first letter on its own colour (an app has no picture here), as a site's is. */
export function AppTile({ name, id, size: s = 40 }: { name: string; id: string; size?: number }) {
  return (
    <View accessible={false} style={[styles.tile, { width: s, height: s, borderRadius: Math.round(s * 0.27), backgroundColor: siteFill(id) }]}>
      <Text variant={s >= 48 ? "title.3" : "headline"} style={styles.tileInk}>
        {name.charAt(0).toUpperCase()}
      </Text>
    </View>
  );
}

export function AppsGroup({ view, onApp }: { view: StorageView; onApp: (app: AppRow) => void }) {
  useLanguageUpdates();
  const total = sizeOf(view.apps.reduce((n, a) => n + a.total, 0));
  return (
    <View style={styles.stack}>
      <Text variant="subheadline" color="secondary" style={tabular}>
        {view.apps.length === 0
          ? t`No app keeps anything in your Drive.`
          : plural(view.apps.length, { one: `# app uses ${total}`, other: `# apps use ${total}` })}
      </Text>
      {view.apps.length === 0 ? null : (
        <Group note={t`Each app keeps its own folder. You can look and save a copy. Clear deletes it; Remove can save it to your Drive first.`}>
          {view.apps.map((a) => (
            <Row
              key={a.id}
              leading={<AppTile name={a.name} id={a.id} />}
              title={a.name}
              line={itemCount(a.count)}
              detail={sizeOf(a.total)}
              chevron
              onPress={() => onApp(a)}
              accessibilityLabel={said(a.name, a.total)}
              accessibilityHint={t`Opens its folder`}
            />
          ))}
        </Group>
      )}
    </View>
  );
}

const FILE_GLYPH = {
  image: { ios: "photo", web: "image" },
  pdf: { ios: "doc.richtext", web: "picture_as_pdf" },
  text: { ios: "doc.text", web: "description" },
  sheet: { ios: "tablecells", web: "table_chart" },
  audio: { ios: "waveform", web: "graphic_eq" },
  html: { ios: "globe", web: "language" },
  other: { ios: "doc", web: "draft" },
} as const;

function FileTile({ kind }: { kind: keyof typeof FILE_GLYPH }) {
  const { colors } = useTheme();
  const g = FILE_GLYPH[kind];
  return (
    <View accessible={false} style={[styles.fileTile, { backgroundColor: colors.bg.sunken }]}>
      <SymbolView name={{ ios: g.ios, android: g.web, web: g.web } as never} size={17} weight="medium" tintColor={colors.text.secondary} />
    </View>
  );
}

/**
 * An app's sealed folder: who it is and what it uses, split into its files and its saved items and settings, then the files themselves (each opens to look at) and the data as a size. Clear is `clear` where the page has it inline; the inspector pins its own at the foot.
 */
export function AppFolderView({
  row,
  folder,
  now,
  clear,
  onOpenFile,
}: {
  row: AppRow;
  folder: AppFolder | undefined;
  now: number;
  /** Inline Clear (the phone's page): the button and its words under the folder. */
  clear?: ReactNode;
  /** Opens one of the folder's files in the viewer (read only). Where it is absent a row is only listed. */
  onOpenFile?: (id: string) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const empty = row.total === 0;
  const name = row.name;
  const used = sizeOf(row.total);
  const kept = sizeOf(row.files);
  const data = sizeOf(row.data);
  const hidden = folder ? folder.count - folder.files.length : 0;
  return (
    <View style={styles.stack}>
      <View style={styles.folderHead}>
        <AppTile name={row.name} id={row.id} size={52} />
        <View style={styles.flex}>
          <Text variant="title.3" numberOfLines={1} accessibilityRole="header">
            {row.name}
          </Text>
          <Text variant="subheadline" color="secondary" style={tabular}>
            {empty ? t`Uses nothing` : t`Uses ${used}`}
          </Text>
        </View>
      </View>
      {empty ? (
        <Text variant="body" color="secondary">
          {t`${name} keeps nothing in your Drive. It starts empty the next time it runs.`}
        </Text>
      ) : (
        <View style={styles.split}>
          <SegmentBar
            segments={[
              { key: "files", bytes: row.files, color: colors.storage.files },
              { key: "data", bytes: row.data, color: colors.storage.other },
            ]}
            total={row.total}
            label={t`${name}: kept ${kept}, data ${data}`}
          />
          <View style={styles.legend}>
            <Legend color={colors.storage.files} name={t`Files`} bytes={row.files} />
            <Legend color={colors.storage.other} name={t`Data`} bytes={row.data} />
          </View>
        </View>
      )}
      {empty ? null : (
        <Group title={t`Files`} note={t`${name} keeps these in its own folder, so its files can't be edited or deleted one by one.`}>
          {folder && folder.files.length > 0 ? (
            [
              ...folder.files.map((f) => (
                <Row
                  key={f.id ?? f.name}
                  leading={<FileTile kind={f.kind} />}
                  title={f.name}
                  titleLines={{ max: 1, reserve: false }}
                  line={nameAndSize(sizeOf(f.bytes), dayLabel(f.at, now))}
                  accessibilityLabel={nameAndSize(f.name, nameAndSize(sizeOf(f.bytes), dayLabel(f.at, now)))}
                  {...(onOpenFile && f.id !== undefined
                    ? { chevron: true, onPress: () => onOpenFile(f.id as string), accessibilityHint: t`Opens it to look at` }
                    : {})}
                />
              )),
              ...(folder.count > folder.files.length
                ? [<Row key="more" title={t`${hidden} more`} detail={sizeOf(Math.max(0, row.files - folder.files.reduce((n, f) => n + f.bytes, 0)))} />]
                : []),
            ]
          ) : (
            <Row title={t`Files`} detail={sizeOf(row.files)} />
          )}
        </Group>
      )}
      {empty ? null : (
        <Group title={t`Data`}>
          <Row
            icon={{ ios: "lock", android: "lock", web: "lock" }}
            title={t`Saved items and settings`}
            line={t`Only ${name} can read these. Sylo shows the size, never what is inside.`}
            detail={sizeOf(row.data)}
          />
        </Group>
      )}
      {clear}
    </View>
  );
}

function Legend({ color, name, bytes }: { color: string; name: string; bytes: number }) {
  return (
    <View style={styles.legendItem}>
      <Dot color={color} size={10} />
      <Text variant="footnote" color="secondary">
        {name}
      </Text>
      <Text variant="footnote" style={tabular}>
        {sizeOf(bytes)}
      </Text>
    </View>
  );
}

/** Clear this app's data: a red act, and what it frees in words. */
export function ClearAction({ row, onPress }: { row: AppRow; onPress: () => void }) {
  useLanguageUpdates();
  const freed = sizeOf(row.total);
  const name = row.name;
  return (
    <View style={styles.clear}>
      <Button label={t`Clear this app's data`} variant="danger" onPress={onPress} accessibilityHint={t`Asks first. Frees ${freed}`} />
      <Text variant="footnote" color="tertiary" style={styles.clearNote}>
        {t`Frees ${freed}. ${name} starts empty the next time it runs.`}
      </Text>
    </View>
  );
}

/** A breadcrumb run: Storage / Apps / Price Watch. */
export function Crumbs({ trail }: { trail: readonly { label: string; go?: () => void }[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.crumbs} accessibilityRole="header">
      {trail.map((t, i) => (
        <View key={t.label} style={styles.crumbs}>
          {i > 0 ? (
            <SymbolView
              name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
              size={11}
              weight="semibold"
              tintColor={colors.text.tertiary}
            />
          ) : null}
          {t.go ? (
            <Text variant="subheadline.strong" style={{ color: colors.accent.text }} onPress={t.go} accessibilityRole="link" numberOfLines={1}>
              {t.label}
            </Text>
          ) : (
            <Text variant="subheadline.strong" numberOfLines={1} style={styles.flexShrink}>
              {t.label}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  flexShrink: { flexShrink: 1 },
  stack: { gap: 16 },
  track: { flexDirection: "row", overflow: "hidden" },
  caption: { marginTop: 2 },
  free: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderStyle: "dashed" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 12, borderRadius: radius.row, borderCurve: "continuous" },
  tile: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  // the ink of every pastel disc (ui/LetterDisc.tsx)
  tileInk: { color: "#111217" },
  fileTile: { width: 36, height: 36, borderRadius: radius.tile - 2, alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  folderHead: { flexDirection: "row", alignItems: "center", gap: 14 },
  split: { gap: 8 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 6 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  clear: { gap: 8 },
  clearNote: { textAlign: "center" },
  crumbs: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
});
