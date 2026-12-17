/**
 * Settings' row for People (multiplayer phase 1; owner decision: People is a Settings row, not a tab), kept apart from the People pages so
 * Settings' first page doesn't carry them. Nothing at all in a build without people (`RELEASE.people`), or on a device that has none (a
 * browser logged in through a phone).
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";
import { type Glyph, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";

export const PEOPLE_GLYPH: Glyph = { ios: "person.2", android: "group", web: "group" };

/** Whether Settings shows People. */
export function usePeopleRow(): boolean {
  const links = useSession((s) => s.links);
  return RELEASE.people && links !== undefined;
}

/** The row: on the phone its words are a hint; the web's General tab shows them as its line. */
export function PeopleSettingsRow({ withLine = false }: { withLine?: boolean }) {
  useLanguageUpdates();
  if (!usePeopleRow()) {
    return null;
  }
  const words = t`Your card and the people you’re connected to`;
  return <Row icon={PEOPLE_GLYPH} title={t`People`} {...(withLine ? { line: words } : { accessibilityHint: words })} href={"/settings/people" as Href} />;
}
