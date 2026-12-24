/**
 * Settings › Privacy › Sharing (multiplayer phase 1, design §3; the people spec's rule 58): what the person shares and with whom, and Stop all
 * sharing. Behind `RELEASE.people`: off, Privacy has no row and the route turns away (features/settings/shell/tabs.ts).
 *
 *   Sharing
 *   Your card
 *   ┌ (🦔) Hamed                                  Edit ┐   what contacts see; Edit opens My card (a phone)
 *   │      What your contacts see                      │
 *   └──────────────────────────────────────────────────┘
 *   Contacts
 *   ┌ (🐻) Jack                             [Family] › ┐   each opens their page
 *   └──────────────────────────────────────────────────┘
 *   Open invites
 *   ┌ Made Dec 16 · Runs out Dec 23              Cancel ┐
 *   └──────────────────────────────────────────────────┘
 *   ┌ ⊘ Stop all sharing                               ┐   asks in a sheet first
 *   └──────────────────────────────────────────────────┘
 *   Removes every contact and cancels your open invites. Nobody is told.
 *
 * The sheet: "Remove all 12 contacts and cancel 2 invites?", what stays, Stop all sharing (red) and Keep sharing; while the stop runs its
 * button waits and the sheet stays. Then: done ("Sharing stopped. Nobody was told."), waiting ("Some of it will finish when your Sylo is
 * back."), or a part that didn't finish, with Try again. Also: the first read, a problem with Try again, nobody to share with, and a web
 * device's read-only page. The desktop app cancels nothing it can't see (it reads no invites) but may stop all sharing.
 */
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { MyCard, OpenInvite, People, PeopleContact, PeoplePlace, PeopleView } from "@/core/people/people";
import { announce, duration, useTheme } from "@/design";
import { LOADING_BLOCK } from "@/features/settings/activity/layout";
import { PageNote, PROBLEM_ICON } from "@/features/settings/PageNote";
import { NOTE } from "@/features/settings/page-air";
import { ErrorLine, Group, QuietLine, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, DeclineButton, DetailSheet, Skeleton, SkeletonText, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { BLOCK_GLYPH, LabelBadge } from "./PeopleParts";
import { PEOPLE_GLYPH } from "./PeopleRow";
import { PersonDisc } from "./PersonDisc";
import { type PeopleProblem, problemOf } from "./people-model";
import { cancelInviteName, inviteLine, labelChipName, PEOPLE_WORDS } from "./people-words";
import { NO_DECK } from "./requests/request-deck";
import { createSharingPage, type StopPhase } from "./sharing-stores";
import { SHARING_WORDS, stopQuestion } from "./sharing-words";

const CARD_HREF = "/settings/people/card" as Href;
const contactHref = (id: string): Href => `/settings/people/${encodeURIComponent(id)}` as Href;

/** What the page draws, from a read of the People object (`undefined` while the first read is out). */
export type SharingPage =
  | { readonly kind: "loading" }
  | { readonly kind: "problem"; readonly problem: PeopleProblem }
  | {
      readonly kind: "ready";
      readonly place: PeoplePlace;
      readonly myCard: MyCard | undefined;
      readonly contacts: readonly PeopleContact[];
      /** Read on a phone only: `undefined` elsewhere. */
      readonly invites: readonly OpenInvite[] | undefined;
      /** A stop an earlier visit left under way. */
      readonly stopping: boolean;
      /** Whether Stop all sharing is offered: a device that changes things, with something to stop or a stop to finish. */
      readonly canStop: boolean;
    };

export function sharingPage(view: PeopleView | undefined): SharingPage {
  if (view === undefined) return { kind: "loading" };
  if (view.state === "problem") return { kind: "problem", problem: problemOf(view.code) };
  const invites = view.place === "phone" ? view.invites : undefined;
  const something = view.contacts.length > 0 || (invites?.length ?? 0) > 0;
  return {
    kind: "ready",
    place: view.place,
    myCard: view.myCard,
    contacts: view.contacts,
    invites,
    stopping: view.stopping,
    canStop: view.canChange && (something || view.stopping),
  };
}

export interface SharingHandlers {
  readonly onEditCard: () => void;
  readonly onCancelInvite: (id: string) => void;
  readonly onAsk: (open: boolean) => void;
  readonly onConfirm: () => void;
  readonly onAgain: () => void;
}

export interface SharingActs {
  readonly busy: string | undefined;
  readonly failed: { readonly id: string; readonly text: string } | undefined;
  readonly stop: StopPhase;
}

export function SharingScreen() {
  useLanguageUpdates();
  const links = useSession((s) => s.links);
  if (links === undefined) {
    return (
      <SettingsPage title={SHARING_WORDS.title()}>
        <QuietLine first text={PEOPLE_WORDS.notHere()} />
      </SettingsPage>
    );
  }
  return <SharingLive people={links} />;
}

function SharingLive({ people }: { people: People }) {
  const store = useMemo(() => createSharingPage(people, { say: speak }), [people]);
  useEffect(() => store.getState().start(), [store]);
  const view = useStore(store, (s) => s.view);
  const busy = useStore(store, (s) => s.busy);
  const failed = useStore(store, (s) => s.failed);
  const stop = useStore(store, (s) => s.stop);
  const keeps = useStore(useSession((s) => s.requests?.state) ?? NO_DECK, (s) => s.told);
  const page = store.getState();
  return (
    <SharingView
      page={sharingPage(view)}
      keeps={keeps}
      acts={{ busy, failed, stop }}
      onEditCard={() => router.push(CARD_HREF)}
      onCancelInvite={(id) => void page.cancelInvite(id)}
      onAsk={page.ask}
      onConfirm={() => void page.confirm()}
      onAgain={page.again}
    />
  );
}

function speak(text: string, options?: { readonly assertive?: boolean }) {
  announce(text, options?.assertive ? { assertive: true } : { shownIn: "live-region" });
}

/** The page as drawn, from its state alone (the render tests draw every state through it). `keeps`: this Sylo keeps what contacts sent, as on a contact's page. */
export function SharingView({ page, acts, keeps, ...on }: { page: SharingPage; acts: SharingActs; keeps?: boolean } & SharingHandlers) {
  useLanguageUpdates();
  const open = acts.stop.phase === "asking" || acts.stop.phase === "running";
  // the stop finished: the sheet slides off as it would on Keep sharing, then goes (Keep sharing plays its own slide before the phase is idle)
  const closing = useClosing(open && acts.stop.phase === "running", acts.stop.phase);
  // the question's counts as asked: the lists empty under the sheet as the stop lands, and its words don't change while it slides away
  const counts = useRef({ contacts: 0, invites: undefined as number | undefined });
  if (open && page.kind === "ready") counts.current = { contacts: page.contacts.length, invites: page.invites?.length };
  return (
    <SettingsPage title={SHARING_WORDS.title()}>
      {page.kind === "loading" ? <Loading /> : null}
      {page.kind === "problem" ? (
        <Problem text={page.problem === "offline" ? PEOPLE_WORDS.offline() : PEOPLE_WORDS.unavailable()} onAgain={on.onAgain} />
      ) : null}
      {page.kind === "ready" ? <Ready page={page} acts={acts} on={on} /> : null}
      {page.kind === "ready" && (open || closing) ? (
        <StopSheet
          contacts={counts.current.contacts}
          invites={counts.current.invites}
          running={acts.stop.phase === "running" || closing}
          closing={closing}
          keeps={keeps === true && counts.current.contacts > 0}
          on={on}
        />
      ) : null}
    </SettingsPage>
  );
}

/** True for the sheet's slide-off once a running stop came to an answer, then false. */
function useClosing(running: boolean, phase: StopPhase["phase"]): boolean {
  const [closing, setClosing] = useState(false);
  const was = useRef(running);
  useEffect(() => {
    const ended = was.current && !running && phase !== "idle" && phase !== "asking";
    was.current = running;
    if (!ended) return;
    setClosing(true);
    const timer = setTimeout(() => setClosing(false), duration.quick);
    return () => clearTimeout(timer);
  }, [running, phase]);
  return closing;
}

function Ready({ page, acts, on }: { page: SharingPage & { kind: "ready" }; acts: SharingActs; on: SharingHandlers }) {
  const canChange = page.place !== "web";
  const running = acts.stop.phase === "running";
  const card = page.myCard;
  return (
    <>
      {canChange ? null : <QuietLine first text={PEOPLE_WORDS.changesOnPhone()} />}
      <Outcome stop={acts.stop} stopping={page.stopping} onAgain={on.onConfirm} />
      <Group title={SHARING_WORDS.yourCard()}>
        {card === undefined ? (
          <Row icon={PEOPLE_GLYPH} title={SHARING_WORDS.noCard()} line={PEOPLE_WORDS.makeCardLine()} href={CARD_HREF} />
        ) : page.place === "phone" ? (
          <Row
            leading={<PersonDisc name={card.name} account={card.account} photo={card.photo} />}
            title={card.name}
            line={SHARING_WORDS.cardLine()}
            action={{ label: SHARING_WORDS.edit(), name: SHARING_WORDS.editName(), onPress: on.onEditCard }}
          />
        ) : (
          // a computer or a browser reads the card and changes it on the phone: the row opens it, with no Edit
          <Row
            leading={<PersonDisc name={card.name} account={card.account} photo={card.photo} />}
            title={card.name}
            line={SHARING_WORDS.cardLine()}
            href={CARD_HREF}
          />
        )}
      </Group>
      {page.contacts.length > 0 ? (
        <Group title={PEOPLE_WORDS.contacts()} note={PEOPLE_WORDS.contactsNote()}>
          {page.contacts.map((contact) => {
            const name = contact.name ?? PEOPLE_WORDS.someone();
            return (
              <Row
                key={contact.id}
                leading={<PersonDisc name={contact.name} account={contact.account} photo={contact.photo} />}
                title={name}
                trailing={<LabelBadge label={contact.label} />}
                href={contactHref(contact.id)}
                accessibilityLabel={`${name}, ${labelChipName(contact.label)}`}
              />
            );
          })}
        </Group>
      ) : null}
      {page.invites !== undefined && page.invites.length > 0 ? (
        <Group title={PEOPLE_WORDS.openInvites()}>
          {page.invites.map((invite) => (
            <Row
              key={invite.id}
              title={inviteLine(invite)}
              line={acts.failed?.id === invite.id ? acts.failed.text : undefined}
              lineTone={acts.failed?.id === invite.id ? "warning" : undefined}
              action={{
                label: PEOPLE_WORDS.cancel(),
                name: cancelInviteName(invite),
                onPress: () => on.onCancelInvite(invite.id),
                busy: acts.busy === invite.id,
                disabled: acts.busy !== undefined || running || !canChange,
              }}
            />
          ))}
        </Group>
      ) : null}
      {page.contacts.length === 0 && (page.invites?.length ?? 0) === 0 ? (
        <View style={styles.block} testID="sharing-nothing">
          <Text variant="subheadline" color="secondary">
            <Trans>You’re not sharing with anyone.</Trans>
          </Text>
        </View>
      ) : null}
      {page.canStop ? (
        <Group note={SHARING_WORDS.stopNote()}>
          <Row
            icon={BLOCK_GLYPH}
            title={SHARING_WORDS.stop()}
            tone="danger"
            onPress={() => on.onAsk(true)}
            busy={running}
            disabled={running || acts.busy !== undefined}
            accessibilityHint={SHARING_WORDS.stopHint()}
          />
        </Group>
      ) : null}
    </>
  );
}

/** What the last stop came to, or a stop an earlier visit left under way: said once, in place, above the lists. */
function Outcome({ stop, stopping, onAgain }: { stop: StopPhase; stopping: boolean; onAgain: () => void }) {
  if (stop.phase === "done") {
    return <QuietLine first text={SHARING_WORDS.done()} />;
  }
  if (stop.phase === "waiting") {
    return <QuietLine first text={SHARING_WORDS.waiting()} />;
  }
  const text = stop.phase === "unfinished" ? stop.text : stop.phase === "idle" && stopping ? SHARING_WORDS.unfinished() : undefined;
  if (text === undefined) {
    return null;
  }
  return (
    <View style={styles.outcome} testID="sharing-unfinished">
      <ErrorLine text={text} />
      <Button variant="secondary" block={false} label={SHARING_WORDS.again()} onPress={onAgain} />
    </View>
  );
}

/** The one ask before a stop: what goes, in counts, what stays, and the two answers. A sheet on the phone, a dialog on the web. */
function StopSheet({
  contacts,
  invites,
  running,
  closing,
  keeps,
  on,
}: {
  contacts: number;
  invites: number | undefined;
  running: boolean;
  closing: boolean;
  keeps: boolean;
  on: SharingHandlers;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [leaving, setLeaving] = useState(false);
  // put away (never while the stop runs): the sheet slides off, then the page forgets it
  const later = () => {
    if (running || leaving) return;
    setLeaving(true);
    setTimeout(() => on.onAsk(false), duration.quick);
  };
  useEscape(true, later);
  const question = stopQuestion(contacts, invites);
  return (
    <DetailSheet label={SHARING_WORDS.stopTitle()} leaving={leaving || closing} onDismiss={later} avoidKeyboard={false} maxWidth={440}>
      <View style={styles.top}>
        <View
          style={[styles.disc, { backgroundColor: colors.status.dangerSubtle }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <SymbolView name={BLOCK_GLYPH} size={26} tintColor={colors.status.dangerText} />
        </View>
        <Text variant="title.3" align="center" accessibilityRole="header">
          {question}
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {SHARING_WORDS.stopKeeps()}
        </Text>
        {keeps ? (
          <Text variant="subheadline" color="secondary" align="center">
            {SHARING_WORDS.stopReport()}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button variant="danger" label={SHARING_WORDS.stop()} onPress={on.onConfirm} loading={running} testID="sharing-stop-confirm" />
        <DeclineButton label={SHARING_WORDS.keep()} onPress={later} disabled={running} style={styles.later} testID="sharing-stop-keep" />
      </View>
      {running ? (
        <Text variant="footnote" color="secondary" align="center" accessibilityLiveRegion="polite" style={styles.running}>
          {SHARING_WORDS.stopping()}
        </Text>
      ) : null}
    </DetailSheet>
  );
}

function Loading() {
  return (
    <View style={styles.loading}>
      <Skeleton
        loading
        label={SHARING_WORDS.loading()}
        bones={
          <View style={styles.bones}>
            <SkeletonText variant="body" widths={["58%"]} />
            <SkeletonText variant="body" widths={["44%"]} />
            <SkeletonText variant="body" widths={["66%"]} />
          </View>
        }
      >
        {null}
      </Skeleton>
    </View>
  );
}

function Problem({ text, onAgain }: { text: string; onAgain: () => void }) {
  useEffect(() => announce(text, { shownIn: "live-region" }), [text]);
  return <PageNote icon={PROBLEM_ICON} line={text} alert action={{ label: PEOPLE_WORDS.again(), onPress: onAgain }} testID="sharing-problem" />;
}

const styles = StyleSheet.create({
  block: NOTE,
  outcome: { ...NOTE, gap: 10, alignItems: "flex-start" },
  loading: LOADING_BLOCK,
  bones: { gap: 18, alignSelf: "stretch" },
  top: { alignItems: "center", gap: 8, paddingTop: 4, marginBottom: 20 },
  disc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  actions: { gap: 8 },
  later: { alignSelf: "center" },
  running: { marginTop: 12 },
});
