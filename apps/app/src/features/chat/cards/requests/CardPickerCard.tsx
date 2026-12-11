/**
 * CardPickerCard: which card pays, chosen by you from your Vault (KyKu never let you
 * choose). The money yes itself comes next, on the ApprovalCard (slide, then Face ID), showing the
 * card picked here.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits
 *   │ Which card should pay?               │
 *   │ (C) on canada.ca · $57.00 · to pay the renewal fee
 *   │ ╭──────────────────────────────────╮ │  radio rows, none chosen at first
 *   │ │ [VISA] Visa ···· 4242          ◉ │ │  chosen: accent.subtle fill, accent.border, a check
 *   │ │        Travel · Expires 08/28    │ │
 *   │ ╰──────────────────────────────────╯ │
 *   │ │ [mc]   Mastercard ···· 5100    ○ │ │
 *   │ 🔒 Filled from your Vault. The model never sees it.
 *   │ [ Use Visa ···· 4242               ] │  dimmed until one is chosen
 *   │ [ Not now                          ] │
 *   ╰──────────────────────────────────────╯
 *
 *   <CardPickerCard turn={turn} request={card} at={at} answer={answer} name="Sylo" />
 *   cardPickDev.pick('visa-4242')   // dev: chooses a row the way a tap does
 *
 * - The choice is held here, above the shell, so the receipt it will become ("Paying with Visa
 *   ···· 4242") is measured with the card you chose and the morph lands on the right size.
 * - A row is a radio (role, checked state, the brand in words); the plate is decorative. `select`
 *   on a choice; the fill and outline crossfade 150 ms (never a shadow animation).
 * - Only ids travel: the answer is `done` with the card's id; the store never sees more than brand
 *   and last four.
 * - A real browser task's payment is not this card: its card (picked there only among two or more), security code and Pay are one sheet
 *   (PaySheet.tsx), and its place in the chat is PayRowCard. This card is the sample chat's, and its words for why a phone can't pay
 *   with a card (`withheldLine`) are the sheet's and the row's too.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, concentric, cssEase, duration, radius, type Style, useTheme } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { CardRequest, VaultCard } from "@/mock/cards/types";
import { Button, PressableScale, Text } from "@/ui";
import { type Biometry, type Here, hereOf, useBiometry } from "@/ui/useBiometryName";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CARD_PAD, CardHead, Note } from "../parts";
import type { RequestCardProps } from "../props";
import { payWithheldLine } from "./device-words";
import { BrandPlate, cardName, useAsk } from "./parts";
import { AGAIN_LINE, checkoutLine, INFO_GLYPH, type PaySource, type PayWithheld, usePaySource } from "./pay-source";

/** Dev only: choose a row on the waiting card, as a tap would (features/chat/dev/requests). */
export const cardPickDev = { pick: (_cardId: string) => {} };

type Outcome = "done" | "declined" | "yourself" | "expired" | "stopped" | "elsewhere" | "ended";

/** The receipt an answer reads as: a card picked, or how a real payment ended before one was. */
function outcomeOf(answer: CardPickerProps["answer"], cards: CardRequest["cards"]): Outcome | null {
  if (!answer) return null;
  if (answer.outcome === "declined" || answer.outcome === "yourself" || answer.outcome === "expired") return answer.outcome;
  const picked = answer.picked?.[0];
  if (picked === undefined || cards.some((c) => c.id === picked)) return "done";
  return picked === "stopped" || picked === "elsewhere" ? picked : "ended";
}

type CardPickerProps = RequestCardProps<CardRequest>;

export function CardPickerCard({ turn, request, at, answer, name }: CardPickerProps) {
  useLanguageUpdates();
  const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);
  const [selected, setSelected] = useState<string | null>(null);
  const source = usePaySource(turn, request, !answer);
  const bio = useBiometry();
  const card = request.cards.find((c) => c.id === (answer?.picked?.[0] ?? selected));
  const outcome = outcomeOf(answer, request.cards);
  // an empty Vault keeps the picker's own empty state, with its way to add a card
  const blocked = source.withheld === undefined || source.withheld === "no_cards" ? undefined : source.withheld;

  const receipts: Record<Outcome, ReceiptSpec> = {
    done: { mark: "lock", text: card ? t`Paying with ${{ card: cardName(card) }}` : t`Paying with your card` },
    declined: { mark: "neutral", text: t`You said not now. Nothing was paid.` },
    yourself: { mark: "lock", text: t`You took it from here in the browser` },
    expired: { mark: "neutral", text: t`This payment ran out. Nothing was paid.` },
    stopped: { mark: "neutral", text: t`Paying is stopped. Nothing was paid.` },
    elsewhere: { mark: "neutral", text: t`Answered on another of your devices` },
    ended: { mark: "neutral", text: t`This payment ended. Nothing was paid.` },
  };

  const site = request.site?.domain;
  const what = [request.amount?.display, `to ${request.purpose}`].filter(Boolean).join(" · ");
  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={beam}
      accessibilityLabel={site ? t`Which card should pay? ${what} on ${site}` : t`Which card should pay? ${what}`}
    >
      <CardHead title={t`Which card should pay?`} site={request.site} detail={what} />
      {source.again ? <Note glyph={INFO_GLYPH} tone="secondary" text={AGAIN_LINE()} /> : null}
      {blocked ? (
        <Note glyph={{ ios: "creditcard", android: "credit_card", web: "credit_card" }} text={withheldLine(blocked, name, bio)} />
      ) : (
        <Picker request={request} selected={selected} onSelect={setSelected} waiting={!answer} />
      )}
      {source.checkout ? <Note glyph={INFO_GLYPH} text={checkoutLine(name, source.place)} /> : null}
      {source.problem ? <Note tone="danger" text={source.problem} /> : null}
      <Note glyph={{ ios: "lock.fill", android: "lock", web: "lock" }} text={t`Filled from your Vault. The model never sees it.`} />
      <Actions
        primary={blocked ? undefined : primaryOf(card, name, source)}
        notNow={() => source.decline()}
        notNowLabel={blocked ? t`Close` : undefined}
        notNowHint={t`Nothing is paid.`}
      />
    </CardShell>
  );
}

/** "Use Visa ···· 4242": the picked card goes on to its security code (a real payment) or to the money card (the sample's). */
function primaryOf(card: CardRequest["cards"][number] | undefined, name: string, source: PaySource) {
  return {
    label: card ? t`Use ${{ cardName: cardName(card) }}` : t`Use a card`,
    haptic: "commit" as const,
    dimmed: !card,
    hint: card ? t`${name} pays with it once you say yes to the amount` : t`Choose a card first`,
    onPress: () => {
      if (!card) {
        announce(t`Choose a card first.`);
        return;
      }
      source.pick(card.id);
    },
  };
}

/** Why a real payment offers no card on this device, and what's left: the task's own Take control, to pay in the browser yourself. */
export function withheldLine(withheld: Exclude<PayWithheld, "no_cards">, name: string, bio: Biometry, here: Here = hereOf()): string {
  return payWithheldLine(withheld, name, bio, here);
}

function Picker({ request, selected, onSelect, waiting }: { request: CardRequest; selected: string | null; onSelect: (id: string) => void; waiting: boolean }) {
  useLanguageUpdates();
  useEffect(() => {
    if (!__DEV__ || !waiting) return;
    cardPickDev.pick = (id) => onSelect(id);
    return () => {
      cardPickDev.pick = () => {};
    };
  }, [waiting, onSelect]);
  // an empty Vault (every card removed in Settings → Wallet): say so, and the way to add one there
  if (!request.cards.length) {
    return (
      <View style={styles.empty}>
        <Text variant="subheadline" color="secondary">
          <Trans>No cards in your Vault yet. Add one, and it shows here.</Trans>
        </Text>
        <Button
          label={t`Add a card`}
          variant="secondary"
          size="card"
          block={false}
          onPress={() => openSettingsPage("vault/add-card")}
          accessibilityHint={t`Opens your Vault to add a card`}
        />
      </View>
    );
  }
  return (
    <View style={styles.rows} accessibilityRole="radiogroup" accessibilityLabel={t`Your cards`}>
      {request.cards.map((c) => (
        <CardRow key={c.id} card={c} checked={selected === c.id} onPress={() => onSelect(c.id)} />
      ))}
    </View>
  );
}

// the fill and the outline crossfade with the choice (Reanimated CSS transitions on the row's face)
const FADE = {
  transitionProperty: ["backgroundColor", "borderColor"],
  transitionDuration: duration.quick,
  transitionTimingFunction: cssEase.out,
} as unknown as Style;
const DOT_FADE = {
  transitionProperty: ["opacity", "backgroundColor", "borderColor"],
  transitionDuration: duration.quick,
  transitionTimingFunction: cssEase.out,
} as unknown as Style;

export function CardRow({ card, checked, onPress }: { card: VaultCard; checked: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const meta = [card.nickname, `Expires ${card.expires}`].filter(Boolean).join(" · ");
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressLarge"
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      accessibilityLabel={
        card.nickname
          ? t`${{ card: cardName(card) }}, ${{ nickname: card.nickname }}, expires ${{ expires: card.expires }}`
          : t`${{ card: cardName(card) }}, expires ${{ expires: card.expires }}`
      }
      style={[
        styles.row,
        FADE,
        { backgroundColor: checked ? colors.accent.subtle : "transparent", borderColor: checked ? colors.accent.border : colors.border.default },
      ]}
    >
      <BrandPlate brand={card.brand} />
      <View style={styles.flex}>
        <Text variant="subheadline.strong" style={styles.tabular}>
          {cardName(card)}
        </Text>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {meta}
        </Text>
      </View>
      {/* the radio: an empty ring, or the accent disc with a check (colour is never the only cue) */}
      <Animated.View
        style={[
          styles.radio,
          DOT_FADE,
          { borderColor: checked ? colors.accent.solid : colors.border.strong, backgroundColor: checked ? colors.accent.solid : "transparent" },
        ]}
      >
        <Animated.View style={[DOT_FADE, { opacity: checked ? 1 : 0 }]}>
          <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={11} weight="bold" tintColor={colors.text.inverse} />
        </Animated.View>
      </Animated.View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  empty: { gap: 12, alignItems: "flex-start" },
  flex: { flex: 1, minWidth: 0, gap: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  rows: { gap: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 60,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    // concentric with the panel the rows sit in (28 − 20)
    borderRadius: concentric(radius.panel, CARD_PAD),
    borderCurve: "continuous",
  },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
});
