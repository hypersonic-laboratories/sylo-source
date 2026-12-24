/**
 * The Mepedia links' parts (multiplayer phase 1, design §7.5 and §7.7; ./page-link.ts); the chip on a person page is ./PageContactChip.tsx:
 *
 *   The one-time offer (after joining, and on People for a new contact), with no creature beside it, which would read as a picture of Jack:
 *     Is this the Jack on your Jack Smith page?
 *     Only you see this.
 *     [ Yes ]  [ Not this one ]
 *       Skip
 *
 *   A contact's page:                         The picker (a sheet on the phone, a dialog on the web):
 *     Mepedia                                   Link a page
 *     ┌ 📖 Jack Smith                    › ┐    Only you see this. Your contact isn't told, and the page stays as it is.
 *     │    Unlink                          │    ┌ Jack Smith                          ┐
 *     └────────────────────────────────────┘    │ Jackie Chen        Linked to Kim     │   (another contact's: not chosen)
 *     Only you see this. Jack isn't told.       └─────────────────────────────────────┘
 *
 *   A person page in Mepedia:  ( (🐻) Your contact · Jack )  Unlink
 *
 * Unlinking, or removing the contact, never changes the page. Nothing here is a chat message, and the contact is never told.
 */
import { Trans } from "@lingui/react/macro";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { PeopleContact } from "@/core/people/contact-store";
import type { People } from "@/core/people/people";
import { announce, duration } from "@/design";
import { ErrorLine, type Glyph, Group, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { contactOfPage, type PersonPage } from "./page-link";
import { createPageOffer } from "./page-link-stores";
import { PAGE_WORDS } from "./page-link-words";
import { PEOPLE_WORDS } from "./people-words";

export const PAGE_GLYPH: Glyph = { ios: "book.closed", android: "menu_book", web: "menu_book" };
export const UNLINK_GLYPH: Glyph = { ios: "xmark.circle", android: "link_off", web: "link_off" };

export function speak(text: string, options?: { readonly assertive?: boolean }) {
  announce(text, options?.assertive ? { assertive: true } : { shownIn: "live-region" });
}

// ── the one-time offer

export interface PageOfferProps {
  /** Centred, with its answers in equal halves, under a join's centred words; from the start on the People page. */
  readonly centred?: boolean;
  readonly name: string;
  readonly page: PersonPage;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onYes: () => void;
  readonly onNotThis: () => void;
  readonly onSkip: () => void;
}

/** The offer as drawn, from its state alone. */
export function PageOfferView({ centred = false, name, page, busy, error, onYes, onNotThis, onSkip }: PageOfferProps) {
  useLanguageUpdates();
  const question = PAGE_WORDS.offer(name, page.name);
  return (
    <View style={styles.offer} accessibilityLiveRegion="polite" testID="page-offer">
      <View style={styles.askWords}>
        <Text variant="headline" accessibilityRole="header" {...(centred ? { align: "center" } : {})}>
          {question}
        </Text>
        <Text variant="footnote" color="secondary" {...(centred ? { align: "center" } : {})}>
          <Trans>Only you see this.</Trans>
        </Text>
      </View>
      <View style={styles.offerActs}>
        <Button
          variant="secondary"
          block={centred}
          style={centred ? styles.half : undefined}
          label={PAGE_WORDS.yes()}
          accessibilityLabel={PAGE_WORDS.yesName(page.name)}
          onPress={onYes}
          loading={busy}
          disabled={busy}
          testID="page-offer-yes"
        />
        <Button
          variant="secondary"
          block={centred}
          style={centred ? styles.half : undefined}
          label={PAGE_WORDS.notThis()}
          onPress={onNotThis}
          disabled={busy}
          testID="page-offer-not"
        />
      </View>
      <DeclineButton label={PAGE_WORDS.skip()} onPress={onSkip} disabled={busy} style={styles.skip} testID="page-offer-skip" />
      {error !== undefined ? <ErrorLine text={error} /> : null}
    </View>
  );
}

export interface PageOfferLive {
  readonly people: People;
  readonly contact: PeopleContact;
  readonly candidates: readonly PersonPage[];
  readonly centred?: boolean;
  /** Told once the offer is answered, whichever way. */
  readonly onDone?: () => void;
}

/** The offer for one contact, over the People object: gone once answered. */
export function PageOffer({ people, contact, candidates, centred = false, onDone }: PageOfferLive) {
  // one store per contact and set of pages: a new contact, or pages that changed, ask afresh
  const key = `${contact.id}:${candidates.map((each) => each.ref).join("|")}`;
  const store = useMemo(() => createPageOffer(people, contact.id, candidates, { say: speak }), [people, key]);
  const at = useStore(store, (s) => s.at);
  const busy = useStore(store, (s) => s.busy);
  const done = useStore(store, (s) => s.done);
  const error = useStore(store, (s) => s.error);
  const page = candidates[at];
  useEffect(() => {
    if (done) onDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);
  if (done || page === undefined || contact.name === undefined) return null;
  const state = store.getState();
  return (
    <PageOfferView
      centred={centred}
      name={contact.name}
      page={page}
      busy={busy}
      error={error}
      onYes={() => void state.yes()}
      onNotThis={() => void state.notThis()}
      onSkip={() => void state.skip()}
    />
  );
}

// ── a contact's page

export interface MepediaRowsProps {
  readonly contact: PeopleContact;
  /** The page linked, where this device has it. */
  readonly page: PersonPage | undefined;
  /** Mepedia's pages are still being read: a page not found yet may be there. */
  readonly loading?: boolean;
  readonly editable: boolean;
  readonly busy: boolean;
  readonly onOpen: (page: PersonPage) => void;
  readonly onUnlink: () => void;
  readonly onPick: () => void;
}

/** The contact page's Mepedia group: the page linked (open it, Unlink), or Link a page. Nothing on a web device with no page linked. */
export function MepediaRows({ contact, page, loading = false, editable, busy, onOpen, onUnlink, onPick }: MepediaRowsProps) {
  useLanguageUpdates();
  const name = contact.name ?? PEOPLE_WORDS.someone();
  if (contact.page === undefined && !editable) return null;
  // a page linked and not found while Mepedia is still read: nothing yet, rather than saying it's gone
  if (contact.page !== undefined && page === undefined && loading) return null;
  // linked to a page that isn't there (renamed, forgotten, or no longer a page): said plainly, with Link a page to choose another
  const gone = contact.page !== undefined && page === undefined;
  return (
    <Group title={PAGE_WORDS.group()} note={PAGE_WORDS.note(name)}>
      {gone ? <Row icon={PAGE_GLYPH} title={PAGE_WORDS.gone()} /> : null}
      {page !== undefined ? <Row icon={PAGE_GLYPH} title={page.name} onPress={() => onOpen(page)} chevron accessibilityHint={PAGE_WORDS.openHint()} /> : null}
      {(contact.page === undefined || gone) && editable ? (
        <Row icon={PAGE_GLYPH} title={PAGE_WORDS.link()} tone="action" onPress={onPick} busy={busy} accessibilityHint={PAGE_WORDS.linkHint()} />
      ) : null}
      {contact.page !== undefined && editable ? (
        <Row
          icon={UNLINK_GLYPH}
          title={PAGE_WORDS.unlink()}
          onPress={onUnlink}
          busy={busy}
          accessibilityLabel={page === undefined ? PAGE_WORDS.unlink() : PAGE_WORDS.unlinkPage(page.name)}
        />
      ) : null}
    </Group>
  );
}

/** The picker over the person's Mepedia person pages: one tap links one. A page another contact has is shown, and can't be chosen. */
export function PagePicker({
  pages,
  contacts,
  contactId,
  busy,
  error,
  onPick,
  onClose,
}: {
  pages: readonly PersonPage[];
  contacts: readonly PeopleContact[];
  contactId: string;
  busy: boolean;
  error?: string | undefined;
  onPick: (page: PersonPage) => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const [leaving, setLeaving] = useState(false);
  const close = () => {
    if (leaving || busy) return;
    setLeaving(true);
    setTimeout(onClose, duration.quick);
  };
  useEscape(true, close);
  return (
    <DetailSheet label={PAGE_WORDS.link()} leaving={leaving} onDismiss={close} avoidKeyboard={false} maxWidth={480}>
      <View style={styles.pickerTop}>
        <Text variant="title.3" align="center" accessibilityRole="header">
          {PAGE_WORDS.link()}
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {PAGE_WORDS.pickerNote()}
        </Text>
      </View>
      {pages.length === 0 ? (
        <Text variant="subheadline" color="secondary" align="center" style={styles.none} testID="page-picker-none">
          {PAGE_WORDS.noPages()}
        </Text>
      ) : (
        <Group plain>
          {pages.map((page) => {
            const other = contactOfPage(
              contacts.filter((each) => each.id !== contactId),
              page.ref,
            );
            const otherName = other === undefined ? undefined : (other.name ?? PEOPLE_WORDS.someone());
            return (
              <Row
                key={page.ref}
                title={page.name}
                line={otherName === undefined ? undefined : PAGE_WORDS.linkedTo(otherName)}
                onPress={() => onPick(page)}
                disabled={busy || other !== undefined}
                accessibilityLabel={otherName === undefined ? PAGE_WORDS.linkTo(page.name) : `${page.name}, ${PAGE_WORDS.linkedTo(otherName)}`}
              />
            );
          })}
        </Group>
      )}
      {error !== undefined ? <ErrorLine text={error} style={styles.pickerError} /> : null}
      <DeclineButton label={PAGE_WORDS.cancel()} onPress={close} disabled={busy} style={styles.skip} testID="page-picker-cancel" />
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  offer: { gap: 10, marginTop: 8 },
  askWords: { gap: 4, marginBottom: 4 },
  offerActs: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  // equal halves of a row, or one to a row where the words need it
  half: { flexGrow: 1, flexBasis: 140 },
  skip: { alignSelf: "center" },
  pickerTop: { alignItems: "center", gap: 8, paddingTop: 4, marginBottom: 16 },
  none: { marginVertical: 16 },
  pickerError: { marginBottom: 8 },
});
