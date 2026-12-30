/**
 * The box under a group: the chat's own capsule (./PersonComposer), "Message Cottage crew", and over it what a person needs of the group as they write:
 *
 *   ( (KO) Kim Ortega        )       typing "@" offers the members, filtered by what follows it; a pick writes "@Kim "
 *   ( (◌)  ~Priya            )
 *   The group couldn’t be renamed.   a step of the person's own that didn't go, with OK to let it go
 *   Only an admin can do that.  OK
 *   ( Message Cottage crew   (↑) )
 */
import { t } from "@lingui/core/macro";
import { type RefObject, useMemo } from "react";
import { Platform, StyleSheet, View } from "react-native";

import type { OpenGroupView } from "@/core/chats/face";
import { radius, space } from "@/design";
import { useDraftFact } from "@/features/chat/draft";
import { PersonDisc } from "@/features/people/PersonDisc";
import { useLanguageUpdates } from "@/i18n/updates";
import { Glass, PressableScale, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { Lines } from "./ChatParts";
import type { GroupDraft } from "./group-draft";
import { discName, type MemberFace, memberName, memberShort, memberSpoken } from "./group-people";
import type { GroupWordsRow } from "./group-rows";
import { stepWords } from "./group-words";
import { mentionQuery, pickable, withMention } from "./mentions";
import { PersonComposer } from "./PersonComposer";

/** The most members the picker offers at once: the rest come as more is typed. */
const MOST_OFFERED = 5;
const PICK_FACE = 28;

/** What `useDraftFact` keeps of the words: the query after a trailing "@", with the "@" so that an empty query is told from none. */
const queryFact = (words: string): string => {
  const query = mentionQuery(words);
  return query === undefined ? "" : `@${query}`;
};

export function GroupComposer({
  name,
  draft,
  answers,
  answerer,
  notes,
  members,
  steps,
  field,
  onSend,
  onDropAnswer,
  onDismiss,
}: {
  name: string;
  draft: GroupDraft;
  answers: GroupWordsRow | undefined;
  /** Who wrote the message the next one answers. */
  answerer: string | undefined;
  notes: readonly string[];
  /** Who may be mentioned: the members but the person, and none who are gone. */
  members: readonly MemberFace[];
  steps: OpenGroupView["steps"];
  field: RefObject<TextInputInstance | null>;
  onSend: (words: string) => boolean;
  onDropAnswer: () => void;
  onDismiss: (step: string) => void;
}) {
  useLanguageUpdates();
  const group = name;
  const fact = useDraftFact(queryFact, draft.words);
  const query = fact === "" ? undefined : fact.slice(1);
  const offered = useMemo(() => (query === undefined ? [] : pickable(members, query).slice(0, MOST_OFFERED)), [members, query]);
  const pick = (face: MemberFace) => {
    const token = memberShort(face).replace(/^~/u, "");
    draft.picked = [...draft.picked.filter((each) => each.account !== face.account), { account: face.account, token }];
    draft.words.set((words) => withMention(words, token), { focus: true });
  };
  return (
    <PersonComposer
      name={name}
      hint={t`Message ${group}`}
      answerer={answerer}
      draft={draft}
      answers={answers}
      notes={notes}
      field={field}
      onSend={onSend}
      onDropAnswer={onDropAnswer}
      above={
        <>
          <FailedSteps steps={steps} onDismiss={onDismiss} />
          {offered.length === 0 ? null : <MentionPicker offered={offered} onPick={pick} />}
        </>
      }
    />
  );
}

/** The members to mention, over the capsule, in the capsule's glass. */
function MentionPicker({ offered, onPick }: { offered: readonly MemberFace[]; onPick: (face: MemberFace) => void }) {
  return (
    <Glass style={styles.picker} testID="mention-picker">
      {offered.map((face) => (
        <PressableScale
          key={face.account}
          onPress={() => onPick(face)}
          pressScale="pressSmall"
          haptic="select"
          accessibilityRole="button"
          accessibilityLabel={t`Mention ${memberSpoken(face)}`}
          style={styles.pick}
          testID="mention-pick"
        >
          <PersonDisc name={discName(face)} account={face.account} photo={face.photo} size={PICK_FACE} />
          <Text variant="body" numberOfLines={1} style={styles.pickName}>
            {memberName(face)}
          </Text>
        </PressableScale>
      ))}
    </Glass>
  );
}

/** What of the person's own didn't go, a step at a time, each with OK to let it go. */
export function FailedSteps({ steps, onDismiss }: { steps: OpenGroupView["steps"]; onDismiss: (step: string) => void }) {
  const failed = steps.filter((step) => step.failed !== undefined);
  if (failed.length === 0) return null;
  return (
    <View style={styles.steps} accessibilityLiveRegion="polite" testID="failed-steps">
      {failed.map((step) => (
        <View key={step.id} style={styles.step}>
          <Lines of={stepWords(step.kind, step.failed as string)} />
          <PressableScale
            onPress={() => onDismiss(step.id)}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`OK, let it go`}
            hitSlop={8}
            testID="step-ok"
          >
            <Text variant="subheadline.strong" color="accent">
              {t({ message: "OK", context: "a step that didn't go, let go" })}
            </Text>
          </PressableScale>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  picker: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden", paddingVertical: 4, marginBottom: 8 },
  pick: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 12 },
  pickName: { flex: 1, minWidth: 0 },
  steps: { alignItems: "center", gap: 12, paddingHorizontal: space[24], paddingBottom: 12 },
  step: { alignItems: "center", gap: 4, ...(Platform.OS === "web" ? ({ userSelect: "none" } as object) : null) },
});
