/**
 * Settings › People (multiplayer phase 1, design §7.1): the person's own card, Invite someone, the people who just joined through one of their
 * invites (Not them / OK), their contacts with the label only they see, and their open invites. Behind `RELEASE.people`: off, Settings has no
 * row and the route turns away (features/settings/shell/tabs.ts).
 *
 *   People
 *   ┌ (🦔) Hamed                                    › ┐   your card (or "Make your card")
 *   │      Your card                                  │
 *   └─────────────────────────────────────────────────┘
 *   ┌ ⇪ Invite someone                                ┐   a phone only: makes the link, then the share sheet
 *   └─────────────────────────────────────────────────┘
 *   An invite works once and runs out in 7 days. Only share it with someone you know.
 *   Just joined
 *   ┌ (🦊) Sam accepted                               ┐
 *   │      Is this who you invited? …                 │
 *   │      [ Not them ]  [ OK ]                       │
 *   └─────────────────────────────────────────────────┘
 *   (🦔) Is this the Jack on your Jack Smith page?      the one-time Mepedia offer, for a new contact (./PageLinkParts.tsx)
 *        [ Yes ] [ Not this one ]  Skip
 *   Contacts
 *   ┌ (🐻) Jack                            [Family] › ┐
 *   └─────────────────────────────────────────────────┘
 *   Labels are only for you. Nobody else sees them.
 *   Open invites
 *   ┌ Made Dec 16 · Runs out Dec 23            Cancel ┐
 *   └─────────────────────────────────────────────────┘
 *
 * States: the first read (bones), a problem (Try again), nobody yet ("No one yet. Invite someone you know."), a stop of all sharing still
 * finishing, the notices the People object keeps (shown once, then let go as the page closes), and a web device's read-only list ("Accept
 * invites on your phone"). The desktop app labels, removes and blocks, and makes no invites.
 */
import { Trans } from "@lingui/react/macro";
import { type Href, router, useIsFocused } from "expo-router";
import { type ReactNode, useEffect, useMemo } from "react";
import { Platform, Share, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import { updateFirstLine } from "@/core/home/copy";
import type { People } from "@/core/people/people";
import { announce } from "@/design";
import { useComputerName } from "@/features/chat/use-home-chat";
import { LOADING_BLOCK } from "@/features/settings/activity/layout";
import { PageNote, PROBLEM_ICON } from "@/features/settings/PageNote";
import { BLOCK_AIR, NOTE } from "@/features/settings/page-air";
import { ErrorLine, Group, QuietLine, Row, SettingsPage } from "@/features/settings/parts";
import { useSettingsShell } from "@/features/settings/shell/context";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Skeleton, SkeletonText, Text } from "@/ui";
import { CardFirstSheet } from "./CardFirstSheet";
import { INVITE_WORDS } from "./invite-words";
import { PageOffer } from "./PageLinkParts";
import { INVITE_GLYPH, LabelBadge, LINK_GLYPH } from "./PeopleParts";
import { PEOPLE_GLYPH } from "./PeopleRow";
import { PersonDisc } from "./PersonDisc";
import { nextOffer } from "./page-link";
import { type PeoplePage, peoplePage } from "./people-model";
import { createPeoplePage, type PeopleActs } from "./people-stores";
import { cancelInviteName, inviteLine, labelChipName, noticeWords, PEOPLE_WORDS } from "./people-words";
import { agreeToTerms, TermsSheet } from "./TermsSheet";
import { usePersonPages } from "./use-person-pages";

const CARD_HREF = "/settings/people/card" as Href;
const INVITE_HREF = "/i" as Href;
const contactHref = (id: string): Href => `/settings/people/${encodeURIComponent(id)}` as Href;

export type { PeopleActs };

export interface PeopleHandlers {
  readonly onInvite: () => void;
  readonly onTermsContinue?: () => void;
  /** Leaves Settings for the invite screen, where a link is pasted. */
  readonly onOpenLink?: () => void;
  readonly onCloseStep?: () => void;
  readonly onCancelInvite: (id: string) => void;
  readonly onNotThem: (id: string, name: string) => void;
  readonly onOk: (id: string) => void;
  readonly onAgain: () => void;
  /** The one-time Mepedia offer for a new contact, drawn above the contacts, where there is one. */
  readonly offer?: ReactNode;
}

export function PeopleScreen() {
  useLanguageUpdates();
  const links = useSession((s) => s.links);
  if (links === undefined) {
    return (
      <SettingsPage title={PEOPLE_WORDS.title()}>
        <QuietLine first text={PEOPLE_WORDS.notHere()} />
      </SettingsPage>
    );
  }
  return <PeopleLive people={links} />;
}

function PeopleLive({ people }: { people: People }) {
  const store = useMemo(() => createPeoplePage(people, { share: shareLink, acceptTerms: agreeToTerms, say: speak }), [people]);
  const shell = useSettingsShell();
  useEffect(() => store.getState().start(), [store]);
  // links are completed every 30 s only while the list is on screen (rule 51.2), not under a page pushed over it
  const focused = useIsFocused();
  useEffect(() => (focused ? people.watch() : undefined), [people, focused]);
  const view = useStore(store, (s) => s.view);
  const acts = useStore(store, (s) => s.acts);
  const page = store.getState();
  const shown = peoplePage(view, Date.now());
  const { pages } = usePersonPages();
  // a phone or the desktop app: a web device changes nothing, so it asks nothing
  const offer = shown.kind === "ready" && shown.place !== "web" ? nextOffer(shown.contacts, pages, [...shown.contacts, ...shown.review]) : undefined;
  return (
    <PeopleView
      page={shown}
      offer={offer === undefined ? undefined : <PageOffer people={people} contact={offer.contact} candidates={offer.candidates} />}
      acts={acts}
      onInvite={() => void page.invite()}
      onTermsContinue={() => void page.termsContinue()}
      onOpenLink={() => shell.leaveTo(INVITE_HREF)}
      onCloseStep={page.closeStep}
      onCancelInvite={(id) => void page.cancelInvite(id)}
      onNotThem={(id, name) => void page.notThem(id, name)}
      onOk={(id) => void page.ok(id)}
      onAgain={page.again}
    />
  );
}

/** The phone's own share sheet, the one place an invite link goes (rule 16), with a short line to go with it. */
async function shareLink(url: string, line: string): Promise<void> {
  await Share.share(Platform.OS === "ios" ? { message: line, url } : { message: `${line}\n${url}` });
}

function speak(text: string, options?: { readonly assertive?: boolean }) {
  announce(text, options?.assertive ? { assertive: true } : { shownIn: "live-region" });
}

/** The page as drawn, from its state alone (the render tests draw every state through it). */
export function PeopleView({ page, acts, ...on }: { page: PeoplePage; acts: PeopleActs } & PeopleHandlers) {
  useLanguageUpdates();
  return (
    <SettingsPage title={PEOPLE_WORDS.title()}>
      {page.kind === "loading" ? <Loading /> : null}
      {page.kind === "problem" ? (
        <Problem text={page.problem === "offline" ? PEOPLE_WORDS.offline() : PEOPLE_WORDS.unavailable()} onAgain={on.onAgain} />
      ) : null}
      {page.kind === "ready" ? <Ready page={page} acts={acts} on={on} /> : null}
      {acts.inviteStep === "card" ? (
        <CardFirstSheet
          onMake={() => {
            on.onCloseStep?.();
            router.push(CARD_HREF);
          }}
          onLater={() => on.onCloseStep?.()}
        />
      ) : null}
      {acts.inviteStep === "terms" ? <TermsSheet onContinue={() => on.onTermsContinue?.()} onLater={() => on.onCloseStep?.()} /> : null}
    </SettingsPage>
  );
}

function Ready({ page, acts, on }: { page: PeoplePage & { kind: "ready" }; acts: PeopleActs; on: PeopleHandlers }) {
  const phone = page.place === "phone";
  return (
    <>
      {page.place === "web" ? <Note text={PEOPLE_WORDS.readOnly()} /> : null}
      {page.place === "desktop" ? <Note text={PEOPLE_WORDS.desktop()} /> : null}
      {page.stopping ? <Note text={PEOPLE_WORDS.stopping()} /> : null}
      {page.notices.map((notice) => (
        <Note key={`${notice.kind}-${notice.at}`} text={noticeWords(notice)} />
      ))}
      {page.syloTooOld === true ? <TooOldNote /> : null}
      <Group>
        <Row
          leading={page.myCard === undefined ? undefined : <PersonDisc name={page.myCard.name} account={page.myCard.account} photo={page.myCard.photo} />}
          {...(page.myCard === undefined ? { icon: PEOPLE_GLYPH } : {})}
          title={page.myCard?.name ?? PEOPLE_WORDS.makeCard()}
          line={page.myCard === undefined ? PEOPLE_WORDS.makeCardLine() : PEOPLE_WORDS.yourCard()}
          href={CARD_HREF}
        />
      </Group>
      {phone ? (
        <Group note={PEOPLE_WORDS.inviteNote()}>
          <Row
            icon={INVITE_GLYPH}
            title={PEOPLE_WORDS.invite()}
            tone="action"
            onPress={on.onInvite}
            busy={acts.inviting}
            disabled={page.stopping}
            accessibilityHint={PEOPLE_WORDS.inviteHint()}
          />
          {/* a link someone sent, pasted by hand: the same invite screen the link itself opens */}
          <Row icon={LINK_GLYPH} title={INVITE_WORDS.openLink()} onPress={() => on.onOpenLink?.()} chevron accessibilityHint={INVITE_WORDS.openLinkHint()} />
        </Group>
      ) : null}
      {acts.inviteError !== undefined ? <ErrorLine text={acts.inviteError} style={styles.error} /> : null}
      {page.review.length > 0 ? (
        <Group title={PEOPLE_WORDS.newContacts()}>
          {page.review.map((contact) => {
            const name = contact.name ?? PEOPLE_WORDS.someone();
            const busy = acts.busy === contact.id;
            return (
              <View key={contact.id} style={styles.review}>
                {/* the person opens their page (Remove, Block, Report, the safety code); the answers sit under it, never inside it */}
                <Row
                  leading={<PersonDisc name={contact.name} account={contact.account} photo={contact.photo} />}
                  title={PEOPLE_WORDS.accepted(name)}
                  line={PEOPLE_WORDS.reviewLine()}
                  href={contactHref(contact.id)}
                />
                <View style={styles.reviewActs}>
                  <Button
                    variant="secondary"
                    block={false}
                    label={PEOPLE_WORDS.notThem()}
                    accessibilityLabel={PEOPLE_WORDS.notThemName(name)}
                    onPress={() => on.onNotThem(contact.id, name)}
                    disabled={acts.busy !== undefined}
                    loading={busy}
                    haptic={null}
                  />
                  <Button
                    variant="secondary"
                    block={false}
                    label={PEOPLE_WORDS.ok()}
                    accessibilityLabel={PEOPLE_WORDS.okName(name)}
                    onPress={() => on.onOk(contact.id)}
                    disabled={acts.busy !== undefined}
                  />
                </View>
                {acts.failed?.id === contact.id ? <ErrorLine text={acts.failed.text} style={styles.reviewError} /> : null}
              </View>
            );
          })}
        </Group>
      ) : null}
      {on.offer === undefined ? null : <View style={styles.offer}>{on.offer}</View>}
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
      {page.invites.length > 0 ? (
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
                disabled: acts.busy !== undefined || page.place === "web",
              }}
            />
          ))}
        </Group>
      ) : null}
      {page.empty ? (
        <View style={styles.empty} accessibilityLiveRegion="polite" testID="people-empty">
          {phone ? (
            <>
              <Text variant="headline" accessibilityRole="header">
                <Trans>No one yet.</Trans>
              </Text>
              <Text variant="subheadline" color="secondary">
                <Trans>Invite someone you know.</Trans>
              </Text>
            </>
          ) : (
            <Text variant="subheadline" color="secondary">
              {PEOPLE_WORDS.emptyWeb()}
            </Text>
          )}
        </View>
      ) : null}
    </>
  );
}

function Note({ text }: { text: string }) {
  return <QuietLine first text={text} />;
}

/** A link waits for the person's Sylo, whose computer runs one too old to finish it: the words a move in says for the same. */
function TooOldNote() {
  return <Note text={updateFirstLine(useComputerName())} />;
}

function Loading() {
  return (
    <View style={styles.loading}>
      <Skeleton
        loading
        label={PEOPLE_WORDS.loading()}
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
  return <PageNote icon={PROBLEM_ICON} line={text} alert action={{ label: PEOPLE_WORDS.again(), onPress: onAgain }} testID="people-problem" />;
}

const styles = StyleSheet.create({
  empty: { ...NOTE, gap: 8 },
  loading: LOADING_BLOCK,
  bones: { gap: 18, alignSelf: "stretch" },
  error: { marginHorizontal: 16, marginTop: 8, marginBottom: 12 },
  review: { paddingBottom: 12 },
  // the offer has 8 of its own above it: the page's one air with this
  offer: { marginTop: BLOCK_AIR - 8, marginHorizontal: 16 },
  reviewActs: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingStart: 68, paddingEnd: 16 },
  reviewError: { paddingStart: 68, paddingEnd: 16, marginTop: 8 },
});
