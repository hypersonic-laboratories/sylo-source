/** What stands in a chat besides its messages: the invitation of an empty one, and what is in the box's place when nothing may be written. */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Modal, StyleSheet, View } from "react-native";

import type { WhyNot, WordsRow } from "@/core/chats/face";
import { FloatScope, haptic, layout, radius, space } from "@/design";
import { PersonDisc } from "@/features/people/PersonDisc";
import { Dialog } from "@/features/sidechats/ThreadMenu";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Text } from "@/ui";
import { Skeleton, SkeletonBlock } from "@/ui/Skeleton";
import { PEOPLE_WORDS } from "../people/people-words";
import type { ChatsLock } from "./browser-lock";
import { blockWords, noKeyWords, notYetWords, removeWords, shortName, whyWords } from "./chat-words";
import { LockedPlace } from "./LockedPlace";
import type { HeadPerson } from "./PersonHeader";

/** The person in the middle of a chat nobody has written in (pt). */
const FIRST_DISC = 96;

export function FirstMessage({ person, isBrowser = false }: { person: HeadPerson; isBrowser?: boolean }) {
  useLanguageUpdates();
  const first = shortName(person.name);
  return (
    <View style={styles.first} testID="first-message">
      <PersonDisc name={person.name} account={person.account} photo={person.photo} size={FIRST_DISC} />
      <Text variant="title.large" align="center" accessibilityRole="header" style={styles.title}>
        <Trans>Say hi to {first}</Trans>
      </Text>
      <Text variant="body" color="secondary" align="center" style={styles.noKey} testID="no-key">
        {noKeyWords(isBrowser)}
      </Text>
    </View>
  );
}

/** A line or two over the box, or in its place: each sentence from a line's start, and none so wide that a word is left alone under it. */
export function Lines({ of }: { of: readonly string[] }) {
  return of.map((line) => (
    <Text key={line} variant="subheadline" color="secondary" align="center" style={styles.line}>
      {line}
    </Text>
  ));
}

/**
 * Why nothing can be written, where the box was. A new link is the one thing a person can do about most of it here; a browser whose key page is locked
 * (`lock`) is unlocked instead.
 */
export function InBoxPlace({ why, name, onInvite, lock }: { why: WhyNot; name: string | undefined; onInvite: () => void; lock?: ChatsLock | undefined }) {
  useLanguageUpdates();
  if (why === "shut" && lock !== undefined) return <LockedPlace lock={lock} />;
  return (
    <View style={styles.place} testID={`no-box-${why}`}>
      <View style={styles.why} accessibilityLiveRegion="polite">
        <Lines of={whyWords(why, name)} />
      </View>
      {why === "link_again" ? <Button label={t`Send a new invite`} onPress={onInvite} /> : null}
    </View>
  );
}

/** Where the box was, for a contact whose app never made keys for chats: "Kim can't get messages yet", and nothing to press. */
export function NotYetPlace({ name }: { name: string | undefined }) {
  useLanguageUpdates();
  return (
    <View style={styles.place} testID="no-box-not-yet">
      <View style={styles.why} accessibilityLiveRegion="polite">
        <Lines of={[notYetWords(name)]} />
      </View>
    </View>
  );
}

/** The confirm over Remove: the side chats' alert, as the Sylo chat's Delete has it, with what removing does to a message that went and to one that didn't. */
export function RemoveConfirm({ row, name, onCancel, onConfirm }: { row: WordsRow; name: string | undefined; onCancel: () => void; onConfirm: () => void }) {
  useLanguageUpdates();
  const words = removeWords(row.state, name);
  return (
    <Modal transparent visible animationType="none" onRequestClose={onCancel} statusBarTranslucent>
      <FloatScope>
        <Dialog
          title={words.title}
          body={words.body}
          onEscape={onCancel}
          actions={[
            { label: t`Cancel`, onPress: onCancel },
            {
              label: t({ message: "Remove", context: "take back a message of your own" }),
              danger: true,
              onPress: () => {
                haptic("heavy");
                onConfirm();
              },
            },
          ]}
        />
      </FloatScope>
    </Modal>
  );
}

/** Asked once before a block from the chat (the people spec, rule 58): Cancel, and Block, which stays while it is under way. */
export function BlockConfirm({ name, busy, onCancel, onConfirm }: { name: string | undefined; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  useLanguageUpdates();
  const words = blockWords(name);
  return (
    <Modal transparent visible animationType="none" onRequestClose={onCancel} statusBarTranslucent>
      <FloatScope>
        <Dialog
          title={words.title}
          body={words.body}
          onEscape={onCancel}
          actions={[
            { label: t`Cancel`, onPress: onCancel },
            {
              label: PEOPLE_WORDS.block(),
              danger: true,
              onPress: () => {
                if (busy) return;
                haptic("heavy");
                onConfirm();
              },
            },
          ]}
        />
      </FloatScope>
    </Modal>
  );
}

/** The messages while they are read from this phone: a few bubbles of both, at the foot where the newest one lands. */
export function Bones() {
  useLanguageUpdates();
  return (
    <View style={styles.foot}>
      <Skeleton
        loading
        label={t`Loading this chat`}
        bones={
          <View style={styles.bones}>
            <SkeletonBlock width="46%" height={BUBBLE_H} radius={radius.bubble} />
            <SkeletonBlock width="62%" height={BUBBLE_H} radius={radius.bubble} style={styles.mine} />
            <SkeletonBlock width="54%" height={BUBBLE_H} radius={radius.bubble} />
            <SkeletonBlock width="38%" height={BUBBLE_H} radius={radius.bubble} style={styles.mine} />
          </View>
        }
      />
    </View>
  );
}

/** The widest a line over the box runs (pt). */
const LINE_W = 290;
/** A bubble of one line (pt). */
const BUBBLE_H = 40;

const styles = StyleSheet.create({
  first: { alignItems: "center", paddingHorizontal: space[24] },
  title: { marginTop: 20, marginBottom: 6 },
  // a browser's line runs two: no wider than the lines over the box, so it breaks as a sentence and not under one word
  noKey: { maxWidth: LINE_W },
  place: { gap: 16, paddingTop: 12, paddingBottom: 8 },
  why: { alignItems: "center", paddingHorizontal: space[24] },
  // the empty view centres what is in it: these fill it, to stand at its foot
  foot: { flex: 1, alignSelf: "stretch", justifyContent: "flex-end", paddingHorizontal: layout.gutter.compact },
  line: { maxWidth: LINE_W },
  bones: { gap: 16 },
  mine: { alignSelf: "flex-end" },
});
