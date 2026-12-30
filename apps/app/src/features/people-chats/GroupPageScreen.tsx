/**
 * A group's page, in the app's one sheet, opened from its head:
 *
 *            (K(S(P)))
 *          Cottage crew        Rename      an admin renames it
 *   Alerts       [ All | Mentions | Off ]
 *   5 people
 *   (+)  Add someone                       an admin invites their own contacts, while there is room
 *   (HA) You                       Admin
 *   (KO) Kim Ortega                        an admin's press: Make admin, Take out
 *   (◌)  ~Priya                            a name that is only their own word
 *   (JT) Jo Tan                  Invited   an open invite: an admin takes it back
 *   Your name here               Hamed  ›
 *   Hide group
 *   Leave group                            the last admin names who is next: the one in it longest is proposed
 *
 * With no admin left: one more line, and "Start a new group with these people" (rule 47). Closed: a line, and nothing that changes it.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Chats, GroupAlerts, GroupMemberView, Groups, OpenGroupView } from "@/core/chats/face";
import { useGroupList, useOneGroup } from "@/core/chats/use-chats";
import { layout, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Button, DetailSheet, Field, PressableScale, Segmented, SheetCard, SheetSection, Text, useSheetClose } from "@/ui";
import { didNotGo } from "./chat-acts";
import { CHATS_HREF } from "./chat-address";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { fullName, notYetWords } from "./chat-words";
import { FacesPlate } from "./GroupFaces";
import { Choose, Confirm, MemberRow, PickRow, Problem } from "./GroupParts";
import { groupOf, inviteHref, newGroupHref } from "./group-address";
import { groupListActs } from "./group-menu";
import {
  asksNextAdmin,
  hasRoom,
  MOST_NAME,
  MOST_PEOPLE,
  mayManage,
  memberFace,
  memberName,
  memberShort,
  memberSpoken,
  nameTaken,
  peopleCount,
  plateOf,
  proposedAdmin,
} from "./group-people";
import {
  alertsLabel,
  groupElsewhereWords,
  groupName,
  leaveWords,
  memberNote,
  noAdminWords,
  notInvitedWords,
  peopleWords,
  sendsNotWords,
  takeOutWords,
} from "./group-words";
import { useOwnFace } from "./own-name";

const PLATE = 72;
const ALERTS: readonly GroupAlerts[] = ["all", "mentions", "off"];

export function GroupPageScreen() {
  const { id = "" } = useLocalSearchParams<{ id?: string }>();
  const chats = useSession((s) => s.chats);
  const groups = chats?.groups;
  const chat = groupOf(id);
  const people = useChatPeople();
  useEffect(() => {
    if (groups === undefined || chat === undefined) router.replace(groups === undefined ? ("/chat" as Href) : CHATS_HREF);
  }, [groups, chat]);
  if (chats === undefined || groups === undefined || chat === undefined) return null;
  return <GroupPage chats={chats} groups={groups} chat={chat} people={people} />;
}

type Mode = "main" | "rename" | "own" | "add" | "next";

export function GroupPage({ chats, groups, chat, people }: { chats: Pick<Chats, "reach" | "isBrowser">; groups: Groups; chat: string; people: ChatPeople }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { leaving, close } = useSheetClose();
  const open = useOneGroup(groups, chat);
  const list = useGroupList(groups);
  const listed = list.groups.find((each) => each.chat === chat);
  const [mode, setMode] = useState<Mode>("main");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [asking, setAsking] = useState<
    { readonly is: "member"; readonly member: GroupMemberView } | { readonly is: "invite"; readonly account: string } | { readonly is: "leave" } | undefined
  >(undefined);
  const say = (words: string) => setProblem(words);
  const acts = groupListActs(groups, chat, say);
  if (open === undefined) {
    return (
      <DetailSheet label={t`Group page`} leaving={leaving} onDismiss={() => close()}>
        {null}
      </DetailSheet>
    );
  }
  const { view, group } = open;
  const name = groupName(view.name);
  if (view.stand === "invited") {
    // an invite isn't a member's page: the invite says what it may
    return <ToInvite chat={chat} />;
  }
  const did = (isTaken: boolean) => {
    if (isTaken) {
      setProblem(undefined);
      setMode("main");
    } else {
      setProblem(didNotGo());
    }
  };
  const leave = (next?: string) => {
    if (!group.leave(next)) {
      setProblem(didNotGo());
      return;
    }
    close();
  };
  const startNew = () => {
    const contacts = view.members.flatMap((member) => {
      const contact = member.mine ? undefined : people.of(member.account);
      return contact === undefined ? [] : [contact.id];
    });
    close(() => router.push(newGroupHref({ name: view.name, contacts })));
  };
  const body =
    mode === "rename" ? (
      <NameForm label={t`Group name`} start={view.name ?? ""} onCancel={() => setMode("main")} onSave={(next) => did(group.rename(next))} />
    ) : mode === "own" ? (
      <NameForm
        label={t`Your name here`}
        start={view.members.find((member) => member.mine)?.ownName ?? ""}
        helper={t`Everyone in the group sees this name. Your contacts see the name they gave you.`}
        onCancel={() => setMode("main")}
        onSave={(next) => did(group.setOwnName(next))}
      />
    ) : mode === "add" ? (
      <AddPeople
        chats={chats}
        view={view}
        people={people}
        onCancel={() => setMode("main")}
        onInvite={(accounts) => {
          // each is invited, and each that isn't taken is named
          const refused = accounts.filter((each) => !group.invite(each));
          if (refused.length === 0) {
            did(true);
          } else {
            setProblem(notInvitedWords(refused.map((each) => fullName(people.of(each)?.name))));
          }
        }}
      />
    ) : mode === "next" ? (
      <NextAdmin view={view} people={people} onCancel={() => setMode("main")} onLeave={(next) => leave(next)} />
    ) : (
      <Main
        chat={chat}
        view={view}
        people={people}
        name={name}
        alerts={listed?.alerts ?? "all"}
        isHidden={listed?.hidden === true}
        onAlerts={acts.alerts}
        onHide={acts.hide}
        onMode={setMode}
        onAsk={setAsking}
        onStartNew={startNew}
        onLeave={() => (asksNextAdmin(view) ? setMode("next") : setAsking({ is: "leave" }))}
        isBrowser={chats.isBrowser === true}
      />
    );
  const asked = asking;
  return (
    <DetailSheet
      label={t`Group page`}
      leaving={leaving}
      onDismiss={() => close()}
      foot={
        problem === undefined ? undefined : (
          <View style={{ paddingBottom: insets.bottom }}>
            <Problem words={problem} />
          </View>
        )
      }
    >
      {body}
      {asked?.is === "leave" ? (
        <Confirm
          {...leaveWords(name)}
          act={t`Leave`}
          onCancel={() => setAsking(undefined)}
          onConfirm={() => {
            setAsking(undefined);
            leave();
          }}
        />
      ) : null}
      {asked?.is === "invite" ? (
        <Confirm
          {...takeOutWords(memberShort(memberFace(asked.account, undefined, people)), true)}
          act={t`Take back`}
          onCancel={() => setAsking(undefined)}
          onConfirm={() => {
            setAsking(undefined);
            did(group.takeOut(asked.account));
          }}
        />
      ) : null}
      {asked?.is === "member" ? (
        <MemberChoices
          member={asked.member}
          people={people}
          onCancel={() => setAsking(undefined)}
          onAdmin={() => {
            setAsking(undefined);
            did(group.makeAdmin(asked.member.account));
          }}
          onTakeOut={() => {
            setAsking(undefined);
            did(group.takeOut(asked.member.account));
          }}
        />
      ) : null}
    </DetailSheet>
  );
}

function Main({
  chat,
  view,
  people,
  name,
  alerts,
  isHidden,
  onAlerts,
  onHide,
  onMode,
  onAsk,
  onStartNew,
  onLeave,
  isBrowser,
}: {
  chat: string;
  view: OpenGroupView;
  people: ChatPeople;
  name: string;
  alerts: GroupAlerts;
  isHidden: boolean;
  onAlerts: (alerts: GroupAlerts) => void;
  onHide: (on: boolean) => void;
  onMode: (mode: Mode) => void;
  onAsk: (asking: { readonly is: "member"; readonly member: GroupMemberView } | { readonly is: "invite"; readonly account: string }) => void;
  onStartNew: () => void;
  onLeave: () => void;
  /** A browser reads and writes in the group and keeps its own alerts, and changes nothing of who is in it or what it is called (rule 55.4). */
  isBrowser: boolean;
}) {
  const { colors } = useTheme();
  const own = useOwnFace();
  const manages = !isBrowser && mayManage(view);
  const isIn = view.stand === "member";
  const changes = isIn && !isBrowser;
  const mine = view.members.find((member) => member.mine);
  const others = view.members.filter((member) => !member.mine);
  return (
    <>
      <View style={styles.top}>
        <FacesPlate ground={colors.bg.sheet} chat={chat} faces={plateOf(view, people)} size={PLATE} />
        <Text variant="title.2" align="center" accessibilityRole="header" testID="group-page-name">
          {name}
        </Text>
        {manages ? <Button label={t`Rename`} variant="ghost" size="compact" block={false} onPress={() => onMode("rename")} /> : null}
      </View>
      {view.closed || !isIn ? (
        <Text variant="subheadline" color="secondary" align="center">
          {sendsNotWords(view.closed ? "closed" : "out").join(" ")}
        </Text>
      ) : null}
      {view.noAdmin && changes ? (
        <SheetSection>
          <Text variant="subheadline" color="secondary" testID="no-admin">
            {noAdminWords()}
          </Text>
          <Button label={t`Start a new group with these people`} variant="secondary" onPress={onStartNew} />
        </SheetSection>
      ) : null}
      {isIn ? (
        <SheetSection title={t`Alerts`}>
          <Segmented label={t`Alerts`} options={ALERTS.map((id) => ({ id, label: alertsLabel(id) }))} value={alerts} onChange={onAlerts} />
        </SheetSection>
      ) : null}
      <SheetSection title={peopleWords(peopleCount(view))}>
        <SheetCard rows>
          {manages && hasRoom(view) ? (
            <PressableScale onPress={() => onMode("add")} pressScale="pressLarge" accessibilityRole="button" style={styles.add} testID="add-someone">
              <Text variant="body" color="accent">
                {t`Add someone`}
              </Text>
            </PressableScale>
          ) : null}
          {mine === undefined ? null : (
            <MemberRow
              key={mine.account}
              account={mine.account}
              name={t`You`}
              face={own.name ?? mine.ownName}
              photo={own.photo}
              note={memberNote(mine)}
              spoken={t`You`}
            />
          )}
          {others.map((member) => {
            const face = memberFace(member.account, member.ownName, people);
            const canAct = manages && (!member.admin || member.gone);
            return (
              <MemberRow
                key={member.account}
                account={member.account}
                name={memberName(face)}
                face={face.isOwnWord ? null : undefined}
                photo={face.photo}
                note={memberNote(member)}
                spoken={memberSpoken(face)}
                onPress={canAct ? () => onAsk({ is: "member", member }) : undefined}
                hint={canAct ? t`Make them an admin, or take them out` : undefined}
              />
            );
          })}
          {view.invited.map((invited) => {
            const face = memberFace(invited.account, undefined, people);
            return (
              <MemberRow
                key={`invited:${invited.account}`}
                account={invited.account}
                name={memberName(face)}
                photo={face.photo}
                note={t`Invited`}
                spoken={memberSpoken(face)}
                onPress={manages ? () => onAsk({ is: "invite", account: invited.account }) : undefined}
                hint={manages ? t`Takes back the invite` : undefined}
              />
            );
          })}
        </SheetCard>
      </SheetSection>
      {changes ? (
        <SheetCard rows>
          <PressableScale onPress={() => onMode("own")} pressScale="pressLarge" accessibilityRole="button" style={styles.line} testID="own-name-row">
            <Text variant="body" style={styles.lineTitle}>
              {t`Your name here`}
            </Text>
            <Text variant="body" color="secondary" numberOfLines={1} style={styles.lineEnd}>
              {mine?.ownName ?? ""}
            </Text>
          </PressableScale>
        </SheetCard>
      ) : null}
      <SheetCard rows>
        <PressableScale onPress={() => onHide(!isHidden)} pressScale="pressLarge" accessibilityRole="button" style={styles.line} testID="hide-group">
          <Text variant="body">{isHidden ? t({ message: "Put back", context: "a chat taken off the list" }) : t`Hide group`}</Text>
        </PressableScale>
        {changes ? (
          <PressableScale onPress={onLeave} pressScale="pressLarge" accessibilityRole="button" style={styles.line} testID="leave-group">
            <Text variant="body" color="danger">
              {t`Leave group`}
            </Text>
          </PressableScale>
        ) : null}
      </SheetCard>
      {isIn && isBrowser ? (
        <Text variant="footnote" color="secondary" style={styles.elsewhere} testID="group-elsewhere">
          {groupElsewhereWords()}
        </Text>
      ) : null}
    </>
  );
}

/** Takes the page's place with the invite's sheet. */
function ToInvite({ chat }: { chat: string }) {
  useEffect(() => {
    router.replace(inviteHref(chat));
  }, [chat]);
  return null;
}

/** What an admin may do about a member: make them one, take them out. A gone member can only be taken out, to make room (rule 43). */
function MemberChoices({
  member,
  people,
  onCancel,
  onAdmin,
  onTakeOut,
}: {
  member: GroupMemberView;
  people: ChatPeople;
  onCancel: () => void;
  onAdmin: () => void;
  onTakeOut: () => void;
}) {
  const face = memberFace(member.account, member.ownName, people);
  const [isTakingOut, setTakingOut] = useState(false);
  if (isTakingOut) {
    return <Confirm {...takeOutWords(memberShort(face), false)} act={t`Take out`} onCancel={onCancel} onConfirm={onTakeOut} />;
  }
  return (
    <Choose
      title={memberName(face)}
      acts={[
        ...(member.admin || member.gone ? [] : [{ label: t`Make admin`, run: onAdmin }]),
        { label: t`Take out`, isDanger: true, run: () => setTakingOut(true) },
      ]}
      onCancel={onCancel}
    />
  );
}

/** A name to give: the group's, or the person's own in it. */
function NameForm({
  label,
  start,
  helper,
  onCancel,
  onSave,
}: {
  label: string;
  start: string;
  helper?: string | undefined;
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(start);
  const taken = nameTaken(name);
  return (
    <SheetSection>
      <Field label={label} value={name} onChangeText={setName} maxLength={MOST_NAME * 2} autoFocus helper={helper} testID="name-form" />
      <View style={styles.pair}>
        <Button label={t`Cancel`} variant="secondary" block={false} even onPress={onCancel} />
        <Button label={t`Save`} block={false} even disabled={taken === undefined || taken === start.trim()} onPress={() => taken && onSave(taken)} />
      </View>
    </SheetSection>
  );
}

/** The person's contacts who aren't in it or invited, to invite: as many as there is room for. */
function AddPeople({
  chats,
  view,
  people,
  onCancel,
  onInvite,
}: {
  chats: Pick<Chats, "reach">;
  view: OpenGroupView;
  people: ChatPeople;
  onCancel: () => void;
  onInvite: (accounts: readonly string[]) => void;
}) {
  const [picked, setPicked] = useState<readonly string[]>([]);
  const inIt = useMemo(() => new Set([...view.members.map((member) => member.account), ...view.invited.map((each) => each.account)]), [view]);
  const room = MOST_PEOPLE - view.members.length - view.invited.length;
  const offered = people.all.filter((person) => !inIt.has(person.account));
  return (
    <SheetSection title={t`Add someone`}>
      {offered.length === 0 ? (
        <Text variant="body" color="secondary">
          {t`All your contacts are in it already.`}
        </Text>
      ) : (
        <View style={styles.list}>
          {offered.map((person) => {
            const isPicked = picked.includes(person.account);
            const isNotYet = chats.reach(person.account) === "not_yet";
            const isFull = !isPicked && picked.length >= room;
            return (
              <PickRow
                key={person.account}
                account={person.account}
                name={fullName(person.name)}
                photo={person.photo}
                line={isNotYet ? notYetWords(person.name) : isFull ? t`A group can have 20 people at most.` : undefined}
                isPicked={isPicked}
                onToggle={
                  isNotYet || isFull
                    ? undefined
                    : () => setPicked((was) => (was.includes(person.account) ? was.filter((each) => each !== person.account) : [...was, person.account]))
                }
              />
            );
          })}
        </View>
      )}
      <View style={styles.pair}>
        <Button label={t`Cancel`} variant="secondary" block={false} even onPress={onCancel} />
        <Button label={t`Invite`} block={false} even disabled={picked.length === 0} onPress={() => onInvite(picked)} testID="invite" />
      </View>
    </SheetSection>
  );
}

/** The last admin leaving names who is next (rule 47): the one in it longest is picked to start with. */
function NextAdmin({ view, people, onCancel, onLeave }: { view: OpenGroupView; people: ChatPeople; onCancel: () => void; onLeave: (next: string) => void }) {
  const proposed = proposedAdmin(view.members);
  const [next, setNext] = useState<string | undefined>(proposed?.account);
  const others = view.members.filter((member) => !member.mine && !member.gone).toSorted((one, two) => one.since - two.since);
  return (
    <SheetSection title={t`Pick the next admin`} note={t`Someone has to look after the group once you go.`}>
      <View style={styles.list}>
        {others.map((member) => {
          const face = memberFace(member.account, member.ownName, people);
          return (
            <PickRow
              key={member.account}
              account={member.account}
              name={memberName(face)}
              face={face.isOwnWord ? null : undefined}
              spoken={memberSpoken(face)}
              photo={face.photo}
              isPicked={next === member.account}
              onToggle={() => setNext(member.account)}
            />
          );
        })}
      </View>
      <View style={styles.pair}>
        <Button label={t`Cancel`} variant="secondary" block={false} even onPress={onCancel} />
        <Button
          label={t`Leave group`}
          variant="danger"
          block={false}
          even
          disabled={next === undefined}
          onPress={() => next && onLeave(next)}
          testID="leave-next"
        />
      </View>
    </SheetSection>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4 },
  add: { minHeight: layout.hit, justifyContent: "center", paddingHorizontal: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, paddingHorizontal: 14 },
  lineTitle: { flex: 1 },
  lineEnd: { flexShrink: 1 },
  pair: { flexDirection: "row", gap: 10 },
  list: { marginHorizontal: -layout.sheetPad },
  elsewhere: { paddingHorizontal: 14 },
});
