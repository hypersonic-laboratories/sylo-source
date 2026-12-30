/**
 * A new group, in the app's one sheet: the faces picked so far, its name, the person's own name in it, and their contacts to pick, up to 19 (20 people with
 * the person). Only contacts are offered: an admin invites only their own (rule 40). A contact whose app never made keys for chats is there too, dimmed,
 * and says so. Create group makes it and the group takes the sheet's place.
 *
 *              (K(S(P)))
 *   ( Cottage crew                 )   the group's name
 *   ( Hamed                        )   your name in it: everyone in it sees it; your contacts see the name they gave you
 *   Who's in it                3 of 19
 *   (JT) Jo Tan                   ( )
 *   (KO) Kim Ortega               (✓)
 *   [          Create group         ]
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Chats, Groups } from "@/core/chats/face";
import { layout, useTheme } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Button, DetailSheet, Field, Text, useSheetClose } from "@/ui";
import { ChatSearch } from "./ChatSearch";
import { didNotGo } from "./chat-acts";
import { CHATS_HREF } from "./chat-address";
import { finds } from "./chat-list";
import { type ChatPeople, useChatPeople } from "./chat-people";
import { fullName, notYetWords } from "./chat-words";
import { FacesPlate } from "./GroupFaces";
import { PickRow, Problem } from "./GroupParts";
import { groupHref, seededContacts } from "./group-address";
import { MOST_NAME, memberFace } from "./group-people";
import { groupToMake, MOST_PICKED, toggled } from "./new-group";
import { useOwnName } from "./own-name";

const PLATE = 72;
const SEARCHED_FROM = 8;

export function NewGroupScreen() {
  const chats = useSession((s) => s.chats);
  const groups = chats?.groups;
  const people = useChatPeople();
  const seed = useLocalSearchParams<{ name?: string; with?: string }>();
  // a browser makes no group (the chats spec, rule 55.4): an address that leads here goes to the list, which says where one is made
  const isBrowser = chats?.isBrowser === true;
  useEffect(() => {
    if (groups === undefined) router.replace("/chat" as Href);
    else if (isBrowser) router.replace(CHATS_HREF);
  }, [groups, isBrowser]);
  if (chats === undefined || groups === undefined || isBrowser) return null;
  return <NewGroup chats={chats} groups={groups} people={people} seedName={seed.name} seedWith={seededContacts(seed.with)} />;
}

export function NewGroup({
  chats,
  groups,
  people,
  seedName,
  seedWith = [],
}: {
  chats: Pick<Chats, "reach">;
  groups: Pick<Groups, "make">;
  people: ChatPeople;
  seedName?: string | undefined;
  /** Contact ids to start picked: "Start a new group with these people". */
  seedWith?: readonly string[];
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { leaving, close } = useSheetClose();
  const ownName = useOwnName();
  const [name, setName] = useState(seedName ?? "");
  const [me, setMe] = useState<string | undefined>(undefined);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  // the seed's contacts are picked once they are read, and only those who can get messages
  const [isSeeded, setSeeded] = useState(seedWith.length === 0);
  useEffect(() => {
    if (isSeeded || !people.isRead) return;
    const accounts = seedWith.flatMap((id) => {
      const person = people.byId(id);
      return person === undefined || chats.reach(person.account) === "not_yet" ? [] : [person.account];
    });
    setPicked(accounts.slice(0, MOST_PICKED));
    setSeeded(true);
  }, [isSeeded, people, seedWith, chats]);
  const myName = me ?? ownName;
  const looked = search.trim();
  const shown = useMemo(() => (looked === "" ? people.all : people.all.filter((each) => finds(looked, fullName(each.name)))), [people, looked]);
  const faces = picked.flatMap((account) => {
    const face = memberFace(account, undefined, people);
    return face.contact === undefined ? [] : [face];
  });
  const toMake = groupToMake({ name, me: myName, picked });
  const isFull = picked.length >= MOST_PICKED;
  const create = () => {
    if (toMake === undefined) return;
    const chat = groups.make(toMake.name, toMake.me, toMake.invite);
    if (chat === undefined) {
      setProblem(didNotGo());
      return;
    }
    router.dismissTo(groupHref(chat));
  };
  return (
    <DetailSheet
      label={t`New group`}
      leaving={leaving}
      onDismiss={() => close()}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {t`New group`}
        </Text>
      }
      foot={
        <View style={{ paddingBottom: insets.bottom }}>
          {problem === undefined ? null : <Problem words={problem} />}
          <Button label={t`Create group`} onPress={create} disabled={toMake === undefined} testID="create-group" />
        </View>
      }
    >
      <View style={styles.plate}>
        <FacesPlate ground={colors.bg.sheet} chat="new" faces={faces.slice(0, 3)} size={PLATE} />
      </View>
      <Field
        label={t`Group name`}
        value={name}
        onChangeText={setName}
        maxLength={MOST_NAME * 2}
        autoCapitalize="sentences"
        returnKeyType="next"
        testID="group-name"
      />
      <Field
        label={t`Your name in it`}
        value={myName}
        onChangeText={setMe}
        maxLength={MOST_NAME * 2}
        autoCapitalize="words"
        helper={t`Everyone in the group sees this name. Your contacts see the name they gave you.`}
        testID="own-name"
      />
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text variant="subheadline.strong" accessibilityRole="header" style={styles.sectionTitle}>
            {t`Who’s in it`}
          </Text>
          <Text variant="footnote" color="secondary" style={styles.count}>
            {t`${picked.length} of ${MOST_PICKED}`}
          </Text>
        </View>
        {people.all.length < SEARCHED_FROM ? null : <ChatSearch words={search} onChange={setSearch} isInSheet />}
        {people.isRead && people.all.length === 0 ? (
          <View style={styles.none} testID="no-contacts">
            <Text variant="body" color="secondary">
              {t`Your contacts show up here. Invite someone to start.`}
            </Text>
            <Button label={t`Invite someone`} variant="secondary" onPress={() => close(() => openSettingsPage("people"))} />
          </View>
        ) : (
          <View style={styles.list}>
            {shown.map((person) => {
              const isPicked = picked.includes(person.account);
              const isNotYet = chats.reach(person.account) === "not_yet";
              const line = isNotYet ? notYetWords(person.name) : !isPicked && isFull ? t`A group can have 20 people at most.` : undefined;
              return (
                <PickRow
                  key={person.account}
                  account={person.account}
                  name={fullName(person.name)}
                  photo={person.photo}
                  line={line}
                  isPicked={isPicked}
                  onToggle={isNotYet || (!isPicked && isFull) ? undefined : () => setPicked((was) => toggled(was, person.account))}
                />
              );
            })}
            {looked !== "" && shown.length === 0 ? (
              <Text variant="body" color="tertiary" style={styles.nothing}>
                {t`Nothing found`}
              </Text>
            ) : null}
          </View>
        )}
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  plate: { alignItems: "center", paddingVertical: 4 },
  section: { gap: 8 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  sectionTitle: { flex: 1 },
  count: { fontVariant: ["tabular-nums"] },
  // the rows bring the sheet's own padding: they run to its edges
  list: { marginHorizontal: -layout.sheetPad },
  none: { gap: 16 },
  nothing: { paddingTop: 12 },
});
