/**
 * One session's row in Remote's list: the chat list's own row (features/sidechats `ChatRow`) with the session's mark, how it stands and how long ago.
 *
 * Put away from the row's menu, the main chat list's way: press and hold on the phone, a right-click or the ⋯ on the web and the desktop (`onHold`, which
 * lifts the row and opens the menu with Archive; Unarchive in the archive). There is no button on hover: it sat over the time and was one pointer slip from a
 * session put away. A phone also swipes the row (a gesture, never a hover), and VoiceOver and TalkBack get the act as an action on the row.
 */

import { t } from "@lingui/core/macro";
import { memo } from "react";
import { Platform } from "react-native";
import { useTheme } from "@/design";
import { ChatRow } from "@/features/sidechats/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, SwipeRow, Text } from "@/ui";
import { harnessOf } from "./harness";
import { activeAt, ago, continuedWords, folderName, needsYou, stateWords, unread, unreadableStatus } from "./model";
import { icons, Mark } from "./Parts";
import { awayOf, awayWords } from "./presence";
import { type RowProps, sameRow } from "./sessionRowSame";

export const SessionRow = memo(function SessionRow({
  session,
  host,
  off,
  away,
  selected,
  now,
  seenAt,
  name,
  menuOpen,
  onOpen,
  onArchive,
  onUnarchive,
  onHold,
}: RowProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const isUnread = unread(session, seenAt, selected);
  const words = stateWords(session.state);
  const program = harnessOf(session.harness).label;
  const hostName = host?.label ?? t`Your computer`;
  const where = `${hostName} · ${folderName(session.folder)}`;
  // a session the computer lists and does not read says why in place of how it stands: it opens to what to do, and shows no lines
  const unreadable = session.readable === false;
  // its computer is off or not answering: the row stays, and says so in place of how the session stood (./presence.ts)
  const gone = awayOf(host);
  const status = unreadable
    ? unreadableStatus(session, off, hostName)
    : gone !== undefined
      ? awayWords(gone, hostName, host?.asleep === true)
      : isUnread
        ? t`New reply`
        : words.line;
  const spoken = unreadable ? unreadableStatus(session, off, hostName) : gone !== undefined ? awayWords(gone, hostName, host?.asleep === true) : words.line;
  // a session that waits on the person is never put away from the list (marks.ts `partition`), so it has no act here either
  const act = away
    ? { key: "unarchive", label: t`Unarchive`, icon: icons.unarchive, run: onUnarchive }
    : needsYou(session.state)
      ? undefined
      : { key: "archive", label: t`Archive`, icon: icons.archive, run: onArchive };
  // a put-away row says how to bring it back in plain sight: the swipe and the row's action are there too, but no one finds them unprompted
  // (it is the row's `end`, a sibling of the row's press: a button inside the row's press lost its press to the row)
  const back = away ? (
    <Button
      label={t`Unarchive`}
      accessibilityLabel={t`Unarchive ${name}`}
      variant="soft"
      size="compact"
      block={false}
      onPress={act?.run}
      testID="code-unarchive"
    />
  ) : undefined;
  const age = away ? undefined : (
    <Text variant="footnote" style={{ color: colors.text.tertiary }}>
      {ago(activeAt(session, now), now)}
    </Text>
  );
  // the web has no swipe and no hover act: its way to Archive is the row's menu, as the main chat's (the phone's swipe stays)
  const swipe = act && Platform.OS !== "web";
  return (
    <SwipeRow {...(swipe ? { trailing: act } : { enabled: false })}>
      <ChatRow
        label={name}
        icon={<Mark state={session.state} unread={isUnread} />}
        // an off computer's row reads "On Bison · folder": the computer is already in the first words
        // the computer is already in the first words of an off computer's row and of an away one's
        detail={
          (unreadable && off) || gone !== undefined
            ? `${status} · ${folderName(session.folder)}`
            : session.continued
              ? // a copy of a session another program runs: where it came from, the computer included, in place of the place
                `${status} · ${continuedWords(session.continued)}`
              : `${status} · ${where}`
        }
        status={t`${program}, ${spoken}`}
        selected={selected}
        disabled={host?.online === false && host.unheard !== true}
        // a session on a computer that is away is still put away from its menu
        menuStays
        trailing={age}
        end={back}
        menuOpen={menuOpen}
        // no menu for a row with no act (a session that waits on you)
        {...(act ? { extra: { name: act.key, label: act.label, run: act.run }, onLongPress: onHold } : null)}
        onPress={onOpen}
      />
    </SwipeRow>
  );
}, sameRow);
