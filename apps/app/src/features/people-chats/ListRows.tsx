/**
 * The rows of the Chats page and of the sidebar's People: a face, a name with its time, the last line with the number of what is new. A held row opens its
 * menu where it is; a screen reader has that as an action of the row, and hears the whole row as one sentence.
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, memo, type ReactNode, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { ListedChat } from "@/core/chats/face";
import { layout, radius, useTheme } from "@/design";
import { PersonDisc } from "@/features/people/PersonDisc";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { SyloPresence } from "@/presence";
import { PressableScale, Text } from "@/ui";
import type { SideRow, SyloRow } from "./chat-list";
import type { PersonFace } from "./chat-people";
import { countShown, fullName, lastWords, listedSpoken, listTime } from "./chat-words";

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
  spoken: string;
  hint?: string | undefined;
  /** None: the row is there to be read, dimmed, and takes no press. */
  onPress: (() => void) | undefined;
  onHold?: ((frame: RowFrame) => void) | undefined;
  isInSheet?: boolean;
  testID?: string;
};

function FaceRow({ face, title, time, line, isNew = false, end, isSmall = false, spoken, hint, onPress, onHold, isInSheet = false, testID }: RowProps) {
  const box = useRef<ComponentRef<typeof View>>(null);
  const isOff = onPress === undefined;
  const hold = onHold === undefined ? undefined : () => box.current?.measureInWindow((x, y, width, height) => onHold({ x, y, width, height }));
  return (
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
      {...(hold === undefined ? {} : { accessibilityActions: [{ name: "menu", label: t`More options` }], onAccessibilityAction: hold })}
      {...(Platform.OS === "web" && hold !== undefined
        ? ({
            onContextMenu: (event: { preventDefault(): void }) => {
              event.preventDefault();
              hold();
            },
          } as object)
        : null)}
      style={[styles.row, isSmall ? styles.small : null, isInSheet ? styles.inSheet : null]}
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
  onOpen,
  onHold,
}: {
  chat: ListedChat;
  person: PersonFace | undefined;
  now: number;
  isSmall?: boolean;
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
      end={chat.unread > 0 ? <Count unread={chat.unread} muted={chat.muted} /> : undefined}
      spoken={listedSpoken(chat, name, now)}
      hint={onHold === undefined ? undefined : t`Press and hold for options`}
      onPress={() => onOpen(chat.account)}
      onHold={onHold === undefined ? undefined : (frame) => onHold(chat.account, frame)}
      testID="chat-row"
    />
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
  small: { minHeight: SMALL_FACE + 12, paddingVertical: 6, paddingHorizontal: 12 },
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
});
