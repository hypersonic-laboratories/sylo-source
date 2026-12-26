/**
 * A contact's page (multiplayer phase 1, design §7.5), from Settings › People: their creature and name, their birthday when their card shares
 * it, the label only the person sees, the safety code tucked under "Check it's really Sam", then Remove, Block and Report.
 *
 *            (🦊)
 *   Sam
 *   Birthday · March 14
 *   [ Hide photo ]      while they have one the device draws; Show photo once hidden
 *   ┌ Label                                          ┐
 *   │ Only you see this                              │
 *   │ ( Friends ) ( Family ) ( Trusted )             │
 *   └────────────────────────────────────────────────┘
 *   Mepedia
 *   ┌ 📖 Jack Smith                                › ┐   the page linked (Unlink under it), or Link a page (a picker
 *   │    Unlink                                      │   over the person's Mepedia person pages): ./PageLinkParts.tsx
 *   └────────────────────────────────────────────────┘
 *   ┌ ✓ Check it’s really Sam                      ⌄ ┐
 *   └────────────────────────────────────────────────┘
 *   ┌ Remove                                         ┐   each asks once, under its row, before it goes
 *   │ ⊘ Block                                        │
 *   │ ⚑ Report                                       │
 *   └────────────────────────────────────────────────┘
 *
 * States: reading; their keys moved ("Waiting for Sam's new keys") or don't match (remove and connect again, rule 35.5), both as the person's
 * Sylo's contacts list says them (PeopleContact.keys), never from the safety code's read, which gives the digits alone (the person's own pin
 * gone stale after they locked a device out reads as "not ready yet": the pin keeper signs it again); gone (no longer in the list: removed elsewhere, blocked, or the link went away, said in neutral
 * words, rule 60). A web device reads and changes nothing (rule 51). Nobody is told of a label, a removal, a block or a report.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { PeopleContact } from "@/core/people/contact-store";
import { LABELS, type Label } from "@/core/people/link-records";
import type { People, PeoplePlace, SafetyCode } from "@/core/people/people";
import { announce } from "@/design";
import { ContactMessage, ContactMute } from "@/features/people-chats/ContactChat";
import { ChoicesRow } from "@/features/settings/controls";
import { birthdayWords } from "@/features/settings/details/model";
import { PageNote, PROBLEM_ICON } from "@/features/settings/PageNote";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { ErrorLine, Group, QuietLine, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Skeleton, SkeletonText, Text } from "@/ui";
import { MepediaRows, PagePicker } from "./PageLinkParts";
import { BLOCK_GLYPH, REMOVE_GLYPH, REPORT_GLYPH, SafetyCodeRow } from "./PeopleParts";
import { PersonDisc } from "./PersonDisc";
import { linkedPage, type PersonPage } from "./page-link";
import { type CodeShown, codeShown, contactOf, detailBirthday, keysNotice, type PeopleProblem } from "./people-model";
import { type ContactAct, createContactPage } from "./people-stores";
import { labelChipName, labelWord, PEOPLE_WORDS } from "./people-words";
import { NO_DECK } from "./requests/request-deck";
import { usePersonPages } from "./use-person-pages";

export type { ContactAct };

export interface ContactState {
  readonly contact: PeopleContact | "gone" | "loading" | { readonly problem: PeopleProblem };
  readonly place: PeoplePlace;
  /** The safety code's read, for its digits alone. */
  readonly code: SafetyCode | undefined;
  /** The act asked for and waiting for its yes, the change on its way, and what didn't go through. */
  readonly confirming: ContactAct | undefined;
  readonly busy: ContactAct | "label" | "page" | "disc" | undefined;
  readonly error: string | undefined;
  /** Contacts can send this person things here, so both acts say how long what came is kept. */
  readonly keeps?: boolean;
  /** The person's Mepedia person pages, the contacts (for the pages another has), and whether the picker is up. */
  readonly pages?: readonly PersonPage[];
  readonly contacts?: readonly PeopleContact[];
  readonly picking?: boolean;
  /** Mepedia's pages are still being read. */
  readonly pagesLoading?: boolean;
}

export interface ContactHandlers {
  readonly onLabel: (label: Label) => void;
  readonly onAsk: (act: ContactAct | undefined) => void;
  readonly onConfirm: (act: ContactAct) => void;
  readonly onReport: () => void;
  readonly onBack: () => void;
  readonly onAgain: () => void;
  readonly onOpenPage?: (page: PersonPage) => void;
  readonly onPick?: (open: boolean) => void;
  readonly onHidePhoto?: (hide: boolean) => void;
  readonly onLinkPage?: (page: PersonPage | undefined) => void;
  /** The chat with them, where this device has chats: Message under their photo, and Mute. */
  readonly chat?: { readonly message: ReactNode; readonly mute: ReactNode } | undefined;
}

const PEOPLE_ICON = { ios: "person.2.circle", android: "group", web: "group" };

export function ContactScreen() {
  useLanguageUpdates();
  const links = useSession((s) => s.links);
  const { id = "" } = useLocalSearchParams<{ id?: string }>();
  if (links === undefined) {
    return (
      <SettingsPage title={PEOPLE_WORDS.title()}>
        <QuietLine first text={PEOPLE_WORDS.notHere()} />
      </SettingsPage>
    );
  }
  return <ContactLive people={links} id={decoded(id)} />;
}

/** A route's id as written; one that doesn't decode names no contact, and the page says they're gone. */
function decoded(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return "";
  }
}

function ContactLive({ people, id }: { people: People; id: string }) {
  const store = useMemo(() => createContactPage(people, id, { say: speak }), [people, id]);
  useEffect(() => store.getState().start(), [store]);
  const view = useStore(store, (s) => s.view);
  const code = useStore(store, (s) => s.code);
  const label = useStore(store, (s) => s.label);
  const confirming = useStore(store, (s) => s.confirming);
  const busy = useStore(store, (s) => s.busy);
  const error = useStore(store, (s) => s.error);
  const left = useStore(store, (s) => s.left);
  const picking = useStore(store, (s) => s.picking);
  const keeps = useStore(useSession((s) => s.requests?.state) ?? NO_DECK, (s) => s.told);
  const { pages, loading: pagesLoading } = usePersonPages();
  useEffect(() => {
    if (left) leave();
  }, [left]);
  const found = contactOf(view, id);
  const contact = typeof found === "object" && "id" in found ? { ...found, label: label ?? found.label } : found;
  const name = typeof contact === "object" && "id" in contact ? (contact.name ?? PEOPLE_WORDS.someone()) : PEOPLE_WORDS.someone();
  const page = store.getState();
  const handlers: ContactHandlers = {
    onLabel: (next) => void page.setLabel(next),
    onHidePhoto: (hide) => void page.hidePhoto(hide),
    onAsk: page.ask,
    onConfirm: (act) => void page.confirm(act, name),
    // the sheet is handed the contact's record id (random, never the account's), and finds the account itself: no account id in an address
    onReport: () => router.push(`/report-person?contact=${encodeURIComponent(id)}` as Href),
    onBack: leave,
    onAgain: page.again,
    onOpenPage: (linked) => router.push(`/mepedia/${encodeURIComponent(linked.id)}` as Href),
    onPick: page.pick,
    onLinkPage: (linked) => void page.linkPage(linked?.ref, linked?.name),
  };
  const contacts = view?.state === "ready" ? view.contacts : [];
  const chats = useSession((s) => s.chats);
  if (chats !== undefined && typeof contact === "object" && "id" in contact) {
    const chat = { message: <ContactMessage chats={chats} contact={contact} />, mute: <ContactMute chats={chats} contact={contact} /> };
    return (
      <ContactView
        state={{ contact, place: people.place, code, confirming, busy, error, pages, contacts, picking, pagesLoading, keeps }}
        {...handlers}
        chat={chat}
      />
    );
  }
  return <ContactView state={{ contact, place: people.place, code, confirming, busy, error, pages, contacts, picking, pagesLoading, keeps }} {...handlers} />;
}

function speak(text: string, options?: { readonly assertive?: boolean }) {
  announce(text, options?.assertive ? { assertive: true } : { shownIn: "live-region" });
}

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace("/settings/people" as Href);
}

/** The page as drawn, from its state alone (the render tests draw every state through it). */
export function ContactView({ state, ...on }: { state: ContactState } & ContactHandlers) {
  useLanguageUpdates();
  const { contact } = state;
  if (contact === "loading") {
    return (
      <SettingsPage title={PEOPLE_WORDS.title()}>
        <View style={styles.loading}>
          <Skeleton loading label={PEOPLE_WORDS.loading()} bones={<SkeletonText variant="body" widths={["52%"]} />}>
            {null}
          </Skeleton>
        </View>
      </SettingsPage>
    );
  }
  if (contact === "gone") {
    return (
      <SettingsPage title={PEOPLE_WORDS.title()}>
        <PageNote
          icon={PEOPLE_ICON}
          line={t`You’re not connected to this person any more.`}
          action={{ label: PEOPLE_WORDS.goneBack(), onPress: on.onBack }}
          testID="contact-gone"
        />
      </SettingsPage>
    );
  }
  if ("problem" in contact) {
    return (
      <SettingsPage title={PEOPLE_WORDS.title()}>
        <PageNote
          icon={PROBLEM_ICON}
          line={contact.problem === "offline" ? PEOPLE_WORDS.offline() : PEOPLE_WORDS.unavailable()}
          alert
          action={{ label: PEOPLE_WORDS.again(), onPress: on.onAgain }}
          testID="contact-problem"
        />
      </SettingsPage>
    );
  }
  const name = contact.name ?? PEOPLE_WORDS.someone();
  const canChange = state.place !== "web";
  const options = LABELS.map((id) => ({ id, title: labelWord(id) }));
  const shown = codeShown(state.code, contact.keys);
  const code = "text" in shown ? { text: shown.text } : { why: whyNoCode(shown.why, name) };
  const notice = keysNotice(contact.keys);
  return (
    <SettingsPage title={name}>
      <View style={styles.hero}>
        <PersonDisc name={contact.name} account={contact.account} photo={contact.photo} size={on.chat === undefined ? 72 : 96} />
        {contact.birthday === undefined ? null : (
          <Text variant="subheadline" color="secondary">
            {`${PEOPLE_WORDS.birthday()} · ${birthdayWords(detailBirthday(contact.birthday))}`}
          </Text>
        )}
        {canChange && (contact.photo !== undefined || contact.photoHidden === true) ? (
          <Button
            variant="ghost"
            block={false}
            label={contact.photoHidden === true ? PEOPLE_WORDS.showPhoto() : PEOPLE_WORDS.hidePhoto()}
            onPress={() => on.onHidePhoto?.(contact.photoHidden !== true)}
            loading={state.busy === "disc"}
            {...(contact.photoHidden === true ? {} : { accessibilityHint: PEOPLE_WORDS.hidePhotoHint(name) })}
          />
        ) : null}
        {on.chat === undefined ? null : <View style={styles.message}>{on.chat.message}</View>}
      </View>
      {notice === "moved" ? <QuietLine text={PEOPLE_WORDS.moved(name)} /> : null}
      {notice === "changed" ? <ErrorLine text={PEOPLE_WORDS.changed(name)} style={styles.error} /> : null}
      {canChange ? null : <QuietLine text={PEOPLE_WORDS.changesOnPhone()} />}
      {on.chat?.mute}
      <Group>
        <ChoicesRow
          id="contact-label"
          title={PEOPLE_WORDS.labelGroup()}
          line={PEOPLE_WORDS.onlyYou()}
          options={options}
          value={contact.label}
          onChange={on.onLabel}
          optionLabel={(option) => labelChipName(option.id)}
          disabled={!canChange}
        />
      </Group>
      <MepediaRows
        contact={contact}
        page={linkedPage(state.pages ?? [], contact.page)}
        loading={state.pagesLoading ?? false}
        editable={canChange}
        busy={state.busy === "page"}
        onOpen={(page) => on.onOpenPage?.(page)}
        onUnlink={() => on.onLinkPage?.(undefined)}
        onPick={() => on.onPick?.(true)}
      />
      <Group>
        <SafetyCodeRow title={PEOPLE_WORDS.checkReally(name)} code={code} lines={[PEOPLE_WORDS.checkLine(name), PEOPLE_WORDS.checkChanges()]} />
      </Group>
      {state.error !== undefined && state.confirming === undefined ? <ErrorLine text={state.error} style={styles.error} /> : null}
      <Group>
        {canChange ? (
          <Row icon={REMOVE_GLYPH} title={PEOPLE_WORDS.remove()} tone="danger" onPress={() => on.onAsk(state.confirming === "remove" ? undefined : "remove")} />
        ) : null}
        {state.confirming === "remove" ? <Confirm act="remove" name={name} state={state} on={on} /> : null}
        {canChange ? (
          <Row icon={BLOCK_GLYPH} title={PEOPLE_WORDS.block()} tone="danger" onPress={() => on.onAsk(state.confirming === "block" ? undefined : "block")} />
        ) : null}
        {state.confirming === "block" ? <Confirm act="block" name={name} state={state} on={on} /> : null}
        <Row icon={REPORT_GLYPH} title={PEOPLE_WORDS.report()} onPress={on.onReport} accessibilityHint={PEOPLE_WORDS.reportHint(name)} />
      </Group>
      {state.picking && canChange ? (
        <PagePicker
          pages={state.pages ?? []}
          contacts={state.contacts ?? []}
          contactId={contact.id}
          busy={state.busy === "page"}
          error={state.error}
          onPick={(page) => on.onLinkPage?.(page)}
          onClose={() => on.onPick?.(false)}
        />
      ) : null}
    </SettingsPage>
  );
}

/** The yes an act waits for, under its row: what it does, the act again, and Cancel. */
function Confirm({ act, name, state, on }: { act: ContactAct; name: string; state: ContactState; on: ContactHandlers }) {
  const busy = state.busy === act;
  return (
    <View style={styles.confirm} accessibilityLiveRegion="polite">
      <Text variant="footnote" color="secondary">
        {act === "remove" ? PEOPLE_WORDS.removeHint(name) : PEOPLE_WORDS.blockHint(name)}
      </Text>
      {state.keeps ? (
        <Text variant="footnote" color="secondary">
          {PEOPLE_WORDS.keptLine()}
        </Text>
      ) : null}
      <View style={styles.confirmActs}>
        <Button
          variant="danger"
          block={false}
          label={act === "remove" ? PEOPLE_WORDS.remove() : PEOPLE_WORDS.block()}
          onPress={() => on.onConfirm(act)}
          loading={busy}
        />
        <Button variant="ghost" block={false} label={PEOPLE_WORDS.cancel()} onPress={() => on.onAsk(undefined)} disabled={busy} />
      </View>
      {state.error !== undefined ? <ErrorLine text={state.error} /> : null}
    </View>
  );
}

function whyNoCode(why: Exclude<CodeShown, { readonly text: string }>["why"], name: string): string {
  switch (why) {
    case "moved":
      return PEOPLE_WORDS.moved(name);
    case "changed":
      return PEOPLE_WORDS.changed(name);
    case "loading":
      return PEOPLE_WORDS.loading();
    case "not_ready":
      return PEOPLE_WORDS.codeNotReady();
    default:
      return PEOPLE_WORDS.codeUnavailable();
  }
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: 8, marginTop: BLOCK_AIR },
  message: { alignSelf: "stretch", marginTop: 8 },
  loading: { marginTop: BLOCK_AIR, marginHorizontal: 16, alignItems: "stretch" },
  error: { marginHorizontal: 16, marginBottom: 12 },
  confirm: { paddingHorizontal: 16, paddingBottom: 14, gap: 10 },
  confirmActs: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
});
