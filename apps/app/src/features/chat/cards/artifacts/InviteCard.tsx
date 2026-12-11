/**
 * InviteCard: an event Sylo would put on your calendar, and the people it would invite; it waits on
 * your yes. KyKu's calendar preview dropped the end time and the description; this card shows
 * the event as it will land: when, where, who gets an invite, and what the invite says.
 *
 *   ╭────────────────────────────────────────╮  panel 28, the needs-you comet while it waits
 *   │ (📅) Dinner at Casa Lume                │
 *   │      Google Calendar · Personal         │  the calendar it goes on
 *   │ ┌─────┐ Fri, Oct 9 · 8 – 10 PM          │  a small calendar page: the month, the day
 *   │ │ OCT │ Casa Lume, the back room        │
 *   │ │  9  │                                 │
 *   │ └─────┘                                 │
 *   │ (P)(S)(A) Priya, Sam and Ana get an     │  initials on seeded clay discs (LetterDisc's fills)
 *   │           invite.                       │
 *   │ ≡ Table for four in the quiet back …    │  the description, whole, as guests will read it
 *   │ [          Add and invite 3          ]  │  commit; or "Add to calendar" with no guests
 *   │ [              Not now               ]  │
 *   ╰────────────────────────────────────────╯
 *
 * - The day on the tile comes from `when` ("Fri, Oct 9 · …"); a date it can't read shows a calendar
 *   glyph instead of guessing.
 * - Added: "Added to your calendar · Fri, Oct 9 · Undo", then, when the window closes, "On your
 *   calendar · Fri, Oct 9 · invites sent" (no "invites sent" without guests), and Sylo goes on.
 */

import { plural, t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { InviteArtifact } from "@/mock/cards/types";
import { DiscStack, Text } from "@/ui";
import { useChat } from "../../store";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CardHead, unbroken } from "../parts";
import { type ArtifactCardProps, undoWindowMs } from "../props";
import { firstName, nameList, undoAction, useFresh, useMovingLight, useUndoOpen } from "./kit";

/** Dev only: headless scripts drive the card's real paths (`autoplay-invite`). */
export const inviteDev = { live: false, add: () => {} };

type Outcome = "added-undo" | "added" | "declined";

const MONTHS: Record<string, string> = {
  Jan: "January",
  Feb: "February",
  Mar: "March",
  Apr: "April",
  May: "May",
  Jun: "June",
  Jul: "July",
  Aug: "August",
  Sep: "September",
  Oct: "October",
  Nov: "November",
  Dec: "December",
};

/** "Fri, Oct 9 · 8 – 10 PM" → the day as said ("Fri, Oct 9") and, when it reads, the month and date for the tile. */
function dayOf(when: string): { day: string; month?: string; date?: string } {
  const day = when.split(" · ")[0] ?? when;
  const m = /^[A-Z][a-z]{2}, ([A-Z][a-z]{2}) (\d{1,2})\b/.exec(day);
  return m && MONTHS[m[1]] ? { day, month: m[1], date: m[2] } : { day };
}

export function InviteCard({ turn, artifact: invite, at, state }: ArtifactCardProps<InviteArtifact>) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fresh = useFresh(at);
  const undoOpen = useUndoOpen(state);
  const moving = useMovingLight(turn, invite.id);
  const { day, month, date } = dayOf(invite.when);
  const guests = invite.guests.map((g) => firstName(g.name || g.address));
  const n = guests.length;

  const outcome: Outcome | null = !state
    ? null
    : state.status === "declined"
      ? "declined"
      : state.status === "added"
        ? undoOpen
          ? "added-undo"
          : "added"
        : null;
  const receipts: Record<Outcome, ReceiptSpec> = {
    "added-undo": {
      mark: "done",
      text: t`Added to your calendar · ${day}`,
      actions: [undoAction(turn.id, invite.id, n ? t`Takes it off your calendar. No invites go out.` : t`Takes it off your calendar`)],
    },
    added: { mark: "done", text: n ? t`On your calendar · ${day} · invites sent` : t`On your calendar · ${day}` },
    declined: { mark: "neutral", text: t`You said not now. Nothing was added.` },
  };

  const add = () => useChat.getState().settle(turn.id, invite.id, { status: "added", undoUntil: Date.now() + undoWindowMs() });
  const decline = () => useChat.getState().settle(turn.id, invite.id, { status: "declined" });

  useEffect(() => {
    if (!__DEV__) return;
    inviteDev.live = true;
    inviteDev.add = add;
    return () => {
      inviteDev.live = false;
      inviteDev.add = () => {};
    };
  });

  const guestNames = nameList(guests);
  const invited = n ? plural(n, { one: `${guestNames} gets an invite.`, other: `${guestNames} get an invite.` }) : "";
  const eventLine = invite.where
    ? t`Calendar event to add: ${{ title: invite.title }}, ${{ when: invite.when }}, at ${{ where: invite.where }}.`
    : t`Calendar event to add: ${{ title: invite.title }}, ${{ when: invite.when }}.`;
  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={{ active: !state, moving }}
      shape="panel"
      accessibilityLabel={`${eventLine} ${invited}`}
    >
      <CardHead title={invite.title} glyph={{ ios: "calendar", android: "calendar_today", web: "calendar_today" }} surface={invite.calendar} />

      <View style={styles.when}>
        <View style={[styles.tile, { backgroundColor: colors.bg.sunken }]} accessible={false}>
          {month && date ? (
            <>
              <Text variant="caption" style={[styles.month, { color: colors.accent.text }]} maxFontSizeMultiplier={1.4}>
                {month}
              </Text>
              <Text variant="title.2" style={styles.date} maxFontSizeMultiplier={1.4}>
                {date}
              </Text>
            </>
          ) : (
            <SymbolView name={{ ios: "calendar", android: "calendar_today", web: "calendar_today" }} size={22} tintColor={colors.text.secondary} />
          )}
        </View>
        <View style={styles.flex} accessible accessibilityLabel={`${invite.when}${invite.where ? `, ${invite.where}` : ""}`}>
          <Text variant="subheadline" style={[styles.strong, styles.tabular]}>
            {invite.when}
          </Text>
          {invite.where ? (
            <Text variant="footnote" color="secondary">
              {invite.where}
            </Text>
          ) : null}
        </View>
      </View>

      {n ? (
        <View style={styles.guests} accessible accessibilityLabel={invited}>
          <DiscStack domains={invite.guests.map((g) => g.name || g.address)} size={24} ring={colors.bg.surface} />
          <Text variant="footnote" color="secondary" style={styles.flex} lineBreakStrategyIOS="push-out">
            {unbroken(invited, true)}
          </Text>
        </View>
      ) : null}

      {invite.description ? (
        <View style={styles.note} accessible accessibilityLabel={t`The invite says: ${{ description: invite.description }}`}>
          <SymbolView name={{ ios: "text.alignleft", android: "notes", web: "notes" }} size={13} tintColor={colors.text.tertiary} style={styles.noteGlyph} />
          <Text variant="footnote" color="secondary" style={styles.flex} lineBreakStrategyIOS="push-out">
            {unbroken(invite.description, true)}
          </Text>
        </View>
      ) : null}

      <Actions
        primary={{
          label: n ? t`Add and invite ${n}` : t`Add to calendar`,
          onPress: add,
          haptic: "commit",
          hint: n
            ? plural(n, {
                one: `${guestNames} gets an invite. You can undo for a few seconds.`,
                other: `${guestNames} get an invite. You can undo for a few seconds.`,
              })
            : t`You can undo for a few seconds`,
        }}
        notNow={decline}
        notNowHint={t`Nothing is added`}
      />
    </CardShell>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  when: { flexDirection: "row", alignItems: "center", gap: 14 },
  tile: { width: 52, minHeight: 56, paddingVertical: 6, borderRadius: radius.tile, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  month: { fontWeight: "600", textTransform: "uppercase" },
  date: { fontVariant: ["tabular-nums"], marginTop: -2 },
  guests: { flexDirection: "row", alignItems: "center", gap: 10 },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  noteGlyph: { width: 13, height: 13, marginTop: 3 },
});
