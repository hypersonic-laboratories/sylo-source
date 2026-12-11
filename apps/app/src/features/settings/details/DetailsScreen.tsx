/**
 * Settings → Personal Info: the emails, phone numbers, addresses, names, birthday and ids the person keeps for their Sylo to fill into forms and
 * bookings. A plain list grouped by type; each row shows the value and under it the label and "Primary"; a tap opens the editor (./DetailEditor).
 *
 *   Personal Info
 *   ┌ ＋ Add a detail                    ┐
 *   Email
 *   ┌ ana@example.com                  › ┐
 *   │ Personal · Primary                  │
 *   └─────────────────────────────────────┘
 *   Passwords stay in Logins, and cards in Wallet.
 *
 * States, each in the page's own words (./model): the first read on its way (a quiet skeleton), nothing yet (one line and Add), offline, a locked
 * Sylo, busy or unavailable with Try again, an older Sylo that needs an update. A list already read stays through a refresh that fails.
 *
 * Dev, in the sample-data build only: ?state=list|empty|loading|sealed|busy|unavailable|offline|unsupported (./store DevState).
 */

import { t } from "@lingui/core/macro";
import { slugify } from "@sylo/mepedia/address";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce } from "@/design";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, Skeleton, SkeletonText, Text } from "@/ui";
import { pageIdFor } from "../../chat/ui/blocks";
import { useMepediaSource } from "../../mepedia/noted/use-noted";
import { usePages } from "../../mepedia/pages/use-pages";
import { LOADING_BLOCK, NOTE_BLOCK } from "../activity/layout";
import { Group, GroupTitle, Row, SettingsPage } from "../parts";
import { useOpenPlace } from "../shell/context";
import { detailGroups, detailsWords, isFull, type PersonCard, type Problem, peopleCards, problemWords } from "./model";
import { useDetails } from "./store";

/** The header's "+" (its act: a header takes plain names, no font-specific type). */
const ADD_ICON = { ios: "plus", android: "add", web: "add" };

/** Opens the editor: for a detail of the list, or (without an id) to add one. */
export const openDetail = (id?: string) =>
  router.push(id === undefined ? ("/settings/detail" as never) : ({ pathname: "/settings/detail", params: { id } } as never));

export function DetailsScreen() {
  useLanguageUpdates();
  const { state } = useLocalSearchParams<{ state?: string }>();
  // dev: the page on a pretend session, stood up before the first paint
  useLayoutEffect(() => useDetails.getState().setDev(state), [state]);
  const name = useAgentName();
  const locale = i18n.locale;
  // the words are made once per name and language: a change of language makes them again
  const words = useMemo(() => detailsWords(name), [name, locale]);
  const details = useDetails((s) => s.kept);
  const status = useDetails((s) => s.status);
  const problem = useDetails((s) => s.problem);
  const load = useDetails((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  const people = useDetails((s) => s.people);
  const groups = useMemo(() => detailGroups(details), [details]);
  const cards = useMemo(() => peopleCards(people, details), [people, details]);
  const full = isFull(details);

  // the page's own act, at its header's end: "+" adds a detail (the empty page keeps its own button, and a full list takes no more)
  const empty = groups.length === 0 && cards.length === 0;
  const add = status === "ready" && !empty && !full ? { icon: ADD_ICON, label: words.add, onPress: () => openDetail(), testID: "details-add" } : undefined;
  return (
    <SettingsPage title={words.title} {...(add ? { action: add } : null)}>
      {status === "ready" ? (
        <>
          {empty ? (
            <View style={styles.block} accessibilityLiveRegion="polite">
              <Text variant="subheadline" color="secondary">
                {words.empty}
              </Text>
              <Button variant="secondary" block={false} label={words.add} onPress={() => openDetail()} />
            </View>
          ) : (
            <>
              {groups.map((group) => (
                <Group key={group.type} title={group.title} plain>
                  {group.rows.map((row) => (
                    <Row
                      key={row.id}
                      title={row.value}
                      titleLines={{ max: 3, reserve: false }}
                      line={row.line}
                      chevron
                      onPress={() => openDetail(row.id)}
                      accessibilityHint={t`Edit or delete this detail`}
                    />
                  ))}
                </Group>
              ))}
              {cards.length > 0 ? <People cards={cards} words={words} /> : null}
            </>
          )}
          {full ? (
            <Text variant="footnote" color="secondary" style={styles.note}>
              {words.full}
            </Text>
          ) : null}
          {problem !== undefined ? (
            <Text variant="footnote" color="danger" style={styles.note}>
              {problemWords(name)[problem].title}
            </Text>
          ) : null}
          <Text variant="footnote" color="tertiary" style={styles.note}>
            {words.footer}
          </Text>
        </>
      ) : status === "problem" && problem !== undefined ? (
        <ProblemNote why={problem} name={name} onAgain={() => void load()} />
      ) : (
        <View style={styles.loading}>
          <Skeleton
            loading
            label={words.loading}
            bones={
              <View style={styles.bones}>
                <SkeletonText variant="body" widths={["56%"]} />
                <SkeletonText variant="body" widths={["72%"]} />
                <SkeletonText variant="body" widths={["48%"]} />
              </View>
            }
          >
            {null}
          </Skeleton>
        </View>
      )}
    </SettingsPage>
  );
}

/**
 * The people they book for: a card each, with their name and who they are to the person as its heading, their details under it (a tap opens the
 * editor, which keeps whose it is) and the link to their Mepedia page when this device holds it. A row to take them away asks twice.
 */
function People({ cards, words }: { cards: readonly PersonCard[]; words: ReturnType<typeof detailsWords> }) {
  useLanguageUpdates();
  const mepedia = useMepediaSource();
  const { pages } = usePages(mepedia.pages);
  const open = useOpenPlace();
  return (
    <>
      <GroupTitle>{words.peopleTitle}</GroupTitle>
      {cards.map((card) => {
        const page = card.page === undefined ? undefined : pageIdFor(card.page, pages, slugify);
        return (
          <Group key={card.id} title={words.personHeading(card)} plain>
            {card.rows.map((row) => (
              <Row
                key={row.id}
                title={row.value}
                titleLines={{ max: 3, reserve: false }}
                line={row.line}
                chevron
                onPress={() => openDetail(row.id)}
                accessibilityHint={t`Edit or delete this detail`}
              />
            ))}
            {card.rows.length === 0 ? <Row key="empty" title={words.personEmpty(card.name)} /> : null}
            {page === undefined ? null : (
              <Row
                key="page"
                title={words.pageRow(card.name)}
                tone="action"
                chevron
                onPress={() => open(`/mepedia/${page}` as Href)}
                accessibilityHint={words.pageHint}
              />
            )}
            <RemovePerson key="remove" card={card} words={words} />
          </Group>
        );
      })}
      <Text variant="footnote" color="tertiary" style={styles.note}>
        {words.peopleNote}
      </Text>
    </>
  );
}

/** Taking someone away is two taps, the second saying what goes with them: they are gone with every detail kept for them. */
function RemovePerson({ card, words }: { card: PersonCard; words: ReturnType<typeof detailsWords> }) {
  const removePerson = useDetails((s) => s.removePerson);
  const busy = useDetails((s) => s.busy);
  const [sure, setSure] = useState(false);
  return (
    <Row
      title={sure ? words.removeSure(card.name) : words.removePerson(card.name)}
      tone="danger"
      disabled={busy}
      onPress={() => {
        if (!sure) return setSure(true);
        setSure(false);
        void removePerson(card.id);
      }}
    />
  );
}

function ProblemNote({ why, name, onAgain }: { why: Problem; name: string; onAgain: () => void }) {
  useLanguageUpdates();
  const words = problemWords(name)[why];
  const { title, line } = words;
  useEffect(() => announce(t`${title}. ${line}`, { shownIn: "live-region" }), [words]);
  return (
    <View style={styles.block} accessibilityLiveRegion="polite">
      <Text variant="headline" accessibilityRole="header">
        {words.title}
      </Text>
      <Text variant="subheadline" color="secondary">
        {words.line}
      </Text>
      {words.again ? <Button variant="secondary" block={false} label={t`Try again`} onPress={onAgain} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: 16, marginBottom: 20 },
  block: NOTE_BLOCK,
  loading: LOADING_BLOCK,
  bones: { gap: 18, alignSelf: "stretch" },
});
