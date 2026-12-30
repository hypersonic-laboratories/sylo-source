/**
 * An invite to a group, before joining (the chats spec, rule 41), in the app's one sheet. It shows exactly what the rule lets it: the group's name, who invited
 * the person, the members who are already their contacts by the names the person gave them, and how many others there are. No other name, and no message.
 *
 *            (KO)(SL)(JT)
 *         Join Cottage crew?
 *          Sam invited you.
 *    Kim, Jo and 2 others are in it.
 *   ( Hamed                        )   your name in it
 *   Everyone in it sees the name you give here.
 *   [            Join             ]
 *   [           Not now           ]
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { GroupInvitation, Groups, OpenGroupView } from "@/core/chats/face";
import { useGroupList, useOneGroup } from "@/core/chats/use-chats";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Button, DetailSheet, Field, Text, useSheetClose } from "@/ui";
import { didNotGo } from "./chat-acts";
import { CHATS_HREF } from "./chat-address";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { fullName } from "./chat-words";
import { FailedSteps } from "./GroupComposer";
import { FacesPlate } from "./GroupFaces";
import { Problem } from "./GroupParts";
import { groupHref, groupOf } from "./group-address";
import { MOST_NAME, memberFace, nameTaken } from "./group-people";
import { groupName, inviteWords } from "./group-words";
import { useOwnName } from "./own-name";

const PLATE = 72;

export function GroupInviteScreen() {
  const { id = "" } = useLocalSearchParams<{ id?: string }>();
  const chats = useSession((s) => s.chats);
  const groups = chats?.groups;
  // a browser joins nothing and turns nothing down (the chats spec, rule 55.4): the person's phone or computer answers an invite, and the list says so
  const isBrowser = chats?.isBrowser === true;
  const chat = groupOf(id);
  const people = useChatPeople();
  const view = useGroupList(groups);
  // the group, held while the sheet shows, for a join or not-now of the person's that didn't go: it says why, here
  const open = useOneGroup(groups, chat ?? "");
  const listed = chat === undefined ? undefined : view.invites.find((each) => each.chat === chat);
  // answered here, the invite leaves the list at once: the sheet keeps it while it goes, and goes the one way its answer leads
  const answered = useRef(false);
  const [held, setHeld] = useState(listed);
  useEffect(() => {
    if (listed !== undefined) setHeld(listed);
  }, [listed]);
  const invite = listed ?? (answered.current ? held : undefined);
  const isMember = chat !== undefined && view.groups.some((each) => each.chat === chat && each.state === "member");
  // no invite to show: none here, one that ended, or one already answered on another phone
  const isNowhere = groups === undefined || chat === undefined || isBrowser || (view.isRead && invite === undefined);
  useEffect(() => {
    if (!isNowhere || answered.current) return;
    if (groups === undefined) router.replace("/chat" as Href);
    else if (isMember && chat !== undefined) router.replace(groupHref(chat));
    else router.replace(CHATS_HREF);
  }, [isNowhere, groups, isMember, chat]);
  if (groups === undefined || invite === undefined || isBrowser) return null;
  return (
    <GroupInvite
      groups={groups}
      invite={invite}
      people={people}
      steps={open?.view.steps.filter((step) => step.kind === "join" || step.kind === "decline") ?? []}
      onDismiss={(step) => open?.group.dismiss(step)}
      onAnswered={() => {
        answered.current = true;
      }}
    />
  );
}

export function GroupInvite({
  groups,
  invite,
  people,
  steps = [],
  onDismiss,
  onAnswered,
}: {
  groups: Pick<Groups, "join" | "decline">;
  invite: GroupInvitation;
  people: ChatPeople;
  /** A join or not-now of the person's that didn't go, each with OK to let it go. */
  steps?: OpenGroupView["steps"];
  onDismiss?: (step: string) => void;
  /** Called once an answer was taken, before the screen draws again without the invite. */
  onAnswered?: () => void;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { leaving, close } = useSheetClose();
  const ownName = useOwnName();
  const [me, setMe] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  // one answer: Join and Not now take no second press once either was taken
  const [isAnswered, setAnswered] = useState(false);
  const myName = me ?? ownName;
  const name = groupName(invite.name);
  const by = fullName(people.of(invite.by)?.name);
  // the one who invited them is named first; the rest of their contacts in it after
  const contacts = invite.contacts.filter((account) => account !== invite.by);
  const names = contacts.map((account) => fullName(people.of(account)?.name));
  const faces = [invite.by, ...contacts].map((account) => memberFace(account, undefined, people)).slice(0, 3);
  const taken = nameTaken(myName);
  const join = () => {
    if (taken === undefined || isAnswered) return;
    if (!groups.join(invite.chat, taken)) {
      setProblem(didNotGo());
      return;
    }
    onAnswered?.();
    setAnswered(true);
    router.dismissTo(groupHref(invite.chat));
  };
  const decline = () => {
    if (isAnswered) return;
    if (!groups.decline(invite.chat)) {
      setProblem(didNotGo());
      return;
    }
    onAnswered?.();
    setAnswered(true);
    close();
  };
  return (
    <DetailSheet
      label={t`Join ${name}?`}
      leaving={leaving}
      onDismiss={() => close()}
      foot={
        <View style={[styles.foot, { paddingBottom: insets.bottom }]}>
          <FailedSteps steps={steps} onDismiss={(step) => onDismiss?.(step)} />
          {problem === undefined ? null : <Problem words={problem} />}
          <Button label={t`Join`} variant="accent" onPress={join} disabled={taken === undefined || isAnswered} testID="join" />
          <Button
            label={t({ message: "Not now", context: "an invite to a group" })}
            variant="secondary"
            onPress={decline}
            disabled={isAnswered}
            testID="not-now"
          />
        </View>
      }
    >
      <View style={styles.top}>
        <FacesPlate ground={colors.bg.sheet} chat={invite.chat} faces={faces} size={PLATE} />
        <Text variant="title.2" align="center" accessibilityRole="header">
          {t`Join ${name}?`}
        </Text>
        {inviteWords(by, names, invite.others).map((line) => (
          <Text key={line} variant="body" color="secondary" align="center">
            {line}
          </Text>
        ))}
      </View>
      <Field
        label={t`Your name in it`}
        value={myName}
        onChangeText={setMe}
        maxLength={MOST_NAME * 2}
        autoCapitalize="words"
        helper={t`Everyone in the group sees this name. Your contacts see the name they gave you.`}
        testID="own-name"
      />
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4 },
  foot: { gap: 10 },
});
