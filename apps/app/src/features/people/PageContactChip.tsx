/**
 * The chip on a Mepedia person page (E30, design §7.7), kept apart from the People pages' parts so Mepedia's page carries only this:
 *
 *   Jack Smith
 *   ● Person
 *   ( (🐻) Your contact · Jack )  Unlink        the contact linked to the page; it opens their contact page
 *
 * Unlink takes the link away and leaves the page as it is. Nothing in a build without people, on a device without them, or on any other
 * kind of page; a web device shows the chip with no Unlink.
 */
import { t } from "@lingui/core/macro";
import { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { PeopleContact } from "@/core/people/contact-store";
import type { People } from "@/core/people/people";
import { radius, useTheme } from "@/design";
import { ErrorLine, TextAction } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { PressableScale, Text } from "@/ui";
import { speak } from "./PageLinkParts";
import { PersonDisc } from "./PersonDisc";
import { contactOfPage, pageRef } from "./page-link";
import { createPageChip } from "./page-link-stores";
import { PAGE_WORDS } from "./page-link-words";
import { PEOPLE_WORDS } from "./people-words";

/** The chip for a page: the contact linked to it, if any. */
export function PageContactChip({ page }: { page: { readonly kind: string; readonly name: string } }) {
  const people = useSession((s) => s.links);
  const ref = pageRef(page);
  if (!RELEASE.people || people === undefined || ref === undefined) return null;
  return <PageChipLive people={people} pageRef={ref} />;
}

function PageChipLive({ people, pageRef: ref }: { people: People; pageRef: string }) {
  const store = useMemo(() => createPageChip(people, { say: speak }), [people]);
  useEffect(() => store.getState().start(), [store]);
  const view = useStore(store, (s) => s.read);
  const busy = useStore(store, (s) => s.busy);
  const error = useStore(store, (s) => s.error);
  if (view?.state !== "ready") return null;
  const contact = contactOfPage(view.contacts, ref);
  if (contact === undefined) return null;
  return (
    <PageChipView
      contact={contact}
      editable={view.canChange}
      busy={busy}
      error={error}
      onOpen={() => openSettingsPage(`people/${encodeURIComponent(contact.id)}`)}
      onUnlink={() => void store.getState().unlink(contact.id)}
    />
  );
}

/** The chip as drawn: the contact's creature and "Your contact · Jack", which opens their page, and Unlink beside it (not on the web). */
export function PageChipView({
  contact,
  editable,
  busy,
  error,
  onOpen,
  onUnlink,
}: {
  contact: PeopleContact;
  editable: boolean;
  busy: boolean;
  error: string | undefined;
  onOpen: () => void;
  onUnlink: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = contact.name ?? PEOPLE_WORDS.someone();
  return (
    <View style={styles.chipBlock} testID="page-contact-chip">
      <View style={styles.chipRow}>
        <PressableScale
          onPress={onOpen}
          pressScale="pressSmall"
          accessibilityRole="link"
          accessibilityLabel={PAGE_WORDS.chip(name)}
          accessibilityHint={t`Opens their contact page`}
          style={[styles.chip, { backgroundColor: colors.accent.subtle }]}
        >
          <PersonDisc name={contact.name} account={contact.account} photo={contact.photo} size={22} />
          <Text variant="subheadline.strong" style={[styles.chipText, { color: colors.accent.text }]}>
            {PAGE_WORDS.chip(name)}
          </Text>
        </PressableScale>
        {editable ? <TextAction label={PAGE_WORDS.unlink()} name={PAGE_WORDS.unlinkContact(name)} onPress={onUnlink} busy={busy} /> : null}
      </View>
      {error !== undefined ? <ErrorLine text={error} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chipBlock: { gap: 6, marginTop: 10, alignItems: "flex-start" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.full, paddingStart: 4, paddingEnd: 12, paddingVertical: 4, minHeight: 32 },
  chipText: { flexShrink: 1 },
});
