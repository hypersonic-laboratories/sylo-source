/**
 * The rows of the Chats page and of the sidebar's People: a face, a name with its time, the last line with the number of what is new. A held row opens its
 * menu where it is; a screen reader has that as an action of the row, and hears the whole row as one sentence.
 */
import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, memo, type ReactNode, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { GroupInvitation, ListedChat, ListedGroup } from "@/core/chats/face";
import { cssEase, duration, layout, radius, useTheme, withAlpha } from "@/design";
import { PersonDisc } from "@/features/people/PersonDisc";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { SyloPresence } from "@/presence";
import { Button, FINE_POINTER, PressableScale, Text } from "@/ui";
import type { SideRow, SyloRow } from "./chat-list";
import type { PersonFace } from "./chat-people";
import { countShown, fullName, lastWords, listedSpoken, listTime } from "./chat-words";
import { FacesPlate, GroupDisc } from "./GroupFaces";
import type { MemberFace } from "./group-people";
import { groupName, groupSpoken, invitedBy } from "./group-words";

/** A face in the list (pt), and in the sidebar, whose rows are smaller. */
const FACE = 48;
const SMALL_FACE = 40;
const HOLD_MS = 250;

type RowProps = {
  face: ReactNode;
  title: string;
  time?: string | undefined;
  line?: string | undefined;
  isNew?: boolean;
  end?: ReactNode;
  isSmall?: boolean;
  /** The chat open in the desktop window's main column: the row is lit as the sidebar's chat on screen is. */
  isSelected?: boolean;
  /** What the ⋯ the desktop window's sidebar shows on hover is called; none, and there is no ⋯. */
  moreLabel?: string | undefined;
  spoken: string;
  hint?: string | undefined;
  /** None: the row is there to be read, dimmed, and takes no press. */
  onPress: (() => void) | undefined;
  onHold?: ((frame: RowFrame) => void) | undefined;
  isInSheet?: boolean;
  testID?: string;
};

function FaceRow({
  face,
  title,
  time,
  line,
  isNew = false,
  end,
  isSmall = false,
  isSelected = false,
  moreLabel,
  spoken,
  hint,
  onPress,
  onHold,
  isInSheet = false,
  testID,
}: RowProps) {
  const { colors } = useTheme();
  const box = useRef<ComponentRef<typeof View>>(null);
  const isOff = onPress === undefined;
  const hold = onHold === undefined ? undefined : () => box.current?.measureInWindow((x, y, width, height) => onHold({ x, y, width, height }));
  // the desktop window's sidebar: a ⋯ at the row's end on hover or keyboard focus opens its menu, as a side chat's row does (features/sidechats/parts)
  const [isHover, setHover] = useState(false);
  const [isFocused, setFocused] = useState(false);
  const hasMore = isSmall && hold !== undefined && moreLabel !== undefined && Platform.OS === "web" && FINE_POINTER;
  const row = (
    <PressableScale
      ref={box}
      onPress={onPress}
      disabled={isOff}
      onLongPress={hold}
      delayLongPress={HOLD_MS}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityHint={hint}
      accessibilityState={isSelected ? { selected: true } : undefined}
      {...(hold === undefined ? {} : { accessibilityActions: [{ name: "menu", label: t`More options` }], onAccessibilityAction: hold })}
      {...(Platform.OS === "web" && hold !== undefined
        ? ({
            onContextMenu: (event: { preventDefault(): void }) => {
              event.preventDefault();
              hold();
            },
          } as object)
        : null)}
      style={[styles.row, isSmall ? styles.small : null, isInSheet ? styles.inSheet : null, isSelected ? { backgroundColor: colors.bg.sunken } : null]}
      testID={testID}
    >
      {isOff ? <View style={styles.off}>{face}</View> : face}
      <View style={styles.words}>
        <View style={styles.line}>
          <Text
            variant={isSmall ? "body" : "headline"}
            color={isOff ? "secondary" : "primary"}
            numberOfLines={1}
            style={[styles.title, isNew ? styles.new : null]}
          >
            {title}
          </Text>
          {time === undefined ? null : (
            <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.time}>
              {time}
            </Text>
          )}
        </View>
        {line === undefined && end === undefined ? null : (
          <View style={styles.line}>
            <Text variant="subheadline" color={isNew ? "primary" : "secondary"} numberOfLines={1} style={styles.last}>
              {line ?? ""}
            </Text>
            {end}
          </View>
        )}
      </View>
    </PressableScale>
  );
  if (!hasMore) return row;
  const isShown = isHover || isFocused;
  // what the ⋯ stands on: the lit row's fill, or the sidebar's
  const under = isSelected ? colors.bg.sunken : colors.bg.surface;
  const within = {
    onPointerEnter: () => setHover(true),
    onPointerLeave: () => setHover(false),
    // keyboard focus shows it; the focus a click leaves doesn't keep it showing
    onFocus: (event: { nativeEvent: { target: unknown } }) => setFocused((event.nativeEvent.target as HTMLElement).matches?.(":focus-visible") ?? true),
    onBlur: () => setFocused(false),
  };
  return (
    <View {...(within as object)}>
      {row}
      <View pointerEvents="box-none" style={styles.moreAt}>
        {/* on the row's own ground, so the time and the count under it don't read through; a long line running under it fades out rather than ending in a
            hard edge */}
        <View pointerEvents={isShown ? "box-none" : "none"} style={[styles.moreBand, { opacity: isShown ? 1 : 0 }]}>
          <LinearGradient pointerEvents="none" colors={[withAlpha(under, 0), under]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.moreFade} />
          <View style={[styles.moreGround, { backgroundColor: under }]}>
            <PressableScale
              onPress={hold}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={moreLabel}
              style={[styles.more, { backgroundColor: colors.bg.surfaceRaised }]}
            >
              <SymbolView name={{ ios: "ellipsis", android: "more_horiz", web: "more_horiz" }} size={16} tintColor={colors.text.secondary} />
            </PressableScale>
          </View>
        </View>
      </View>
    </View>
  );
}

/** How many are new: blue, or grey for a chat that is muted. */
export function Count({ unread, muted }: { unread: number; muted: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.count, { backgroundColor: muted ? colors.bg.muted : colors.bubble.meBg }]} testID={muted ? "count-muted" : "count"}>
      <Text
        variant="caption.strong"
        maxFontSizeMultiplier={1.4}
        numberOfLines={1}
        style={[styles.number, { color: muted ? colors.text.secondary : colors.bubble.meText }]}
      >
        {countShown(unread)}
      </Text>
    </View>
  );
}

export const ListedRow = memo(function ListedRow({
  chat,
  person,
  now,
  isSmall = false,
  isSelected = false,
  onOpen,
  onHold,
}: {
  chat: ListedChat;
  person: PersonFace | undefined;
  now: number;
  isSmall?: boolean;
  /** Open in the desktop window's main column (./SidebarPeople.tsx). */
  isSelected?: boolean;
  onOpen: (account: string) => void;
  onHold?: ((account: string, frame: RowFrame) => void) | undefined;
}) {
  useLanguageUpdates();
  const name = person?.name;
  return (
    <FaceRow
      face={<PersonDisc name={name} account={chat.account} photo={person?.photo} size={isSmall ? SMALL_FACE : FACE} />}
      title={fullName(name)}
      time={listTime(chat.at, now)}
      line={lastWords(chat.last, name)}
      isNew={chat.unread > 0}
      isSmall={isSmall}
      isSelected={isSelected}
      moreLabel={t`Options for ${fullName(name)}`}
      end={chat.unread > 0 ? <Count unread={chat.unread} muted={chat.muted} /> : undefined}
      spoken={listedSpoken(chat, name, now)}
      hint={onHold === undefined ? undefined : t`Press and hold for options`}
      onPress={() => onOpen(chat.account)}
      onHold={onHold === undefined ? undefined : (frame) => onHold(chat.account, frame)}
      testID="chat-row"
    />
  );
});

/** A group in the list: its people's faces, its name and time, its newest message (or that the person is out of it), and its count. */
export const GroupListRow = memo(function GroupListRow({
  group,
  faces,
  line,
  spokenLine,
  now,
  isSmall = false,
  onOpen,
  onHold,
}: {
  group: ListedGroup;
  /** Up to three of its people, contacts first; none before this phone holds its log, and the group's own disc stands there. */
  faces: readonly MemberFace[];
  /** Its second line (./group-words `groupRowLine`), and as a screen reader hears it. */
  line: string | undefined;
  spokenLine?: string | undefined;
  now: number;
  isSmall?: boolean;
  onOpen: (chat: string) => void;
  onHold?: ((chat: string, frame: RowFrame) => void) | undefined;
}) {
  useLanguageUpdates();
  const isOut = group.state !== "member";
  return (
    <FaceRow
      face={<FacesPlate chat={group.chat} faces={faces} size={isSmall ? SMALL_FACE : FACE} />}
      title={groupName(group.name)}
      time={group.at > 0 ? listTime(group.at, now) : undefined}
      line={line}
      isNew={group.unread > 0 && !isOut}
      isSmall={isSmall}
      end={group.unread > 0 && !isOut ? <Count unread={group.unread} muted={group.alerts === "off"} /> : undefined}
      spoken={groupSpoken(group, now, spokenLine ?? line)}
      hint={onHold === undefined ? undefined : t`Press and hold for options`}
      onPress={() => onOpen(group.chat)}
      onHold={onHold === undefined ? undefined : (frame) => onHold(group.chat, frame)}
      testID="group-row"
    />
  );
});

/** An invite to a group: who invited the person, with Join and Not now under it. A press on the row opens the invite, with who else is in it. */
export const InviteRow = memo(function InviteRow({
  invite,
  by,
  onOpen,
  onJoin,
  onDecline,
}: {
  invite: GroupInvitation;
  /** What the person calls the one who invited them. */
  by: string;
  onOpen: (chat: string) => void;
  onJoin: (chat: string) => void;
  onDecline: (chat: string) => void;
}) {
  useLanguageUpdates();
  const name = groupName(invite.name);
  const line = invitedBy(by);
  return (
    <View testID="invite-row">
      <FaceRow
        face={<GroupDisc chat={invite.chat} size={FACE} />}
        title={name}
        line={line}
        isNew
        spoken={`${t`${name}, group`}, ${line}`}
        hint={t`Shows who is in it`}
        onPress={() => onOpen(invite.chat)}
      />
      <View style={styles.answers}>
        <Button label={t`Join`} size="compact" variant="accent" block={false} onPress={() => onJoin(invite.chat)} accessibilityHint={t`Joins ${name}`} />
        <Button
          label={t({ message: "Not now", context: "an invite to a group" })}
          size="compact"
          variant="secondary"
          block={false}
          onPress={() => onDecline(invite.chat)}
          accessibilityHint={t`Turns down the invite to ${name}`}
        />
      </View>
    </View>
  );
});

/** A contact, for a new chat with them; one who can't get messages yet says so and takes no press. */
export const ContactRow = memo(function ContactRow({
  person,
  line,
  onOpen,
  isInSheet = false,
}: {
  person: PersonFace;
  line?: string | undefined;
  onOpen: ((account: string) => void) | undefined;
  /** Its edges are the sheet's. */
  isInSheet?: boolean;
}) {
  const name = fullName(person.name);
  return (
    <FaceRow
      face={<PersonDisc name={person.name} account={person.account} photo={person.photo} size={FACE} />}
      title={name}
      line={line}
      spoken={line === undefined ? name : `${name}, ${line}`}
      onPress={onOpen === undefined ? undefined : () => onOpen(person.account)}
      isInSheet={isInSheet}
      testID="contact-row"
    />
  );
});

export const SyloListRow = memo(function SyloListRow({ sylo, now, onOpen }: { sylo: SyloRow; now: number; onOpen: () => void }) {
  useLanguageUpdates();
  const time = sylo.last === undefined || sylo.last.at <= 0 ? undefined : listTime(sylo.last.at, now);
  const { colors } = useTheme();
  return (
    <FaceRow
      face={<SyloPresence size={FACE} mood="idle" live={false} moving={false} glow={false} ring="none" accessibilityLabel="" />}
      title={sylo.name}
      time={time}
      line={sylo.last?.words}
      isNew={sylo.unread}
      end={sylo.unread ? <View style={[styles.dot, { backgroundColor: colors.bubble.meBg }]} /> : undefined}
      spoken={[t`${sylo.name}, main chat`, sylo.unread ? t`New reply` : undefined, sylo.last?.words, time].filter((part) => part !== undefined).join(", ")}
      onPress={onOpen}
      testID="sylo-row"
    />
  );
});

export const SideChatRow = memo(function SideChatRow({ side, now, onOpen }: { side: SideRow; now: number; onOpen: (id: string) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const time = listTime(side.at, now);
  return (
    <PressableScale
      onPress={() => onOpen(side.id)}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={[side.title, side.unread ? t`New reply` : undefined, time].filter((part) => part !== undefined).join(", ")}
      style={[styles.row, styles.side]}
      testID="side-row"
    >
      <Text variant="body" numberOfLines={1} style={[styles.title, side.unread ? styles.new : null]}>
        {side.title}
      </Text>
      {side.unread ? <View style={[styles.dot, { backgroundColor: colors.bubble.meBg }]} /> : null}
      <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.time}>
        {time}
      </Text>
    </PressableScale>
  );
});

const COUNT = 20;
const DOT = 10;

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, paddingHorizontal: layout.gutter.compact, minHeight: FACE + 16 },
  // over the time and the count, the row's height less its corner, so both lines' ends are covered
  moreAt: { position: "absolute", top: 4, bottom: 4, end: 4, flexDirection: "row" },
  moreBand: { flexDirection: "row", transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  moreFade: { width: 20 },
  moreGround: { justifyContent: "center", paddingStart: 4, paddingEnd: 4 },
  more: { width: 28, height: 28, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  // the sidebar's: its corner is a sidebar row's, which shows only when the row is lit
  small: { minHeight: SMALL_FACE + 12, paddingVertical: 6, paddingHorizontal: 12, borderRadius: radius.row, borderCurve: "continuous" },
  // a face that can't be written to; the words beside it say why, and stay readable
  off: { opacity: 0.5 },
  inSheet: { paddingHorizontal: layout.sheetPad },
  side: { minHeight: layout.hit },
  words: { flex: 1, minWidth: 0, gap: 2 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, minWidth: 0 },
  new: { fontWeight: "600" },
  last: { flex: 1, minWidth: 0 },
  time: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  count: { minWidth: COUNT, minHeight: COUNT, borderRadius: radius.full, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  number: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, marginEnd: (COUNT - DOT) / 2 },
  // under the words, from where they start: the face's width and the gap beside it
  answers: { flexDirection: "row", gap: 8, paddingStart: layout.gutter.compact + FACE + 12, paddingEnd: layout.gutter.compact, paddingBottom: 8 },
});
