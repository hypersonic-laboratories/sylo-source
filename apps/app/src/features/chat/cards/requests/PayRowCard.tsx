/**
 * PayRowCard: where a real browser task's payment stands in the chat. The decision itself, the card, its security code and Pay, is one sheet
 * (PaySheet.tsx), so this row holds none of it: it says a payment waits, brings the sheet back after it was swiped away, and turns into the receipt
 * as the payment ends. Being a row with no field in it, it can never be covered by the composer.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits
 *   │ Confirm this payment                 │
 *   │ (C) on shop.example.com · $45.99     │
 *   │ 🔒 Pick the card and type its code on the next screen.
 *   │ [ Review and pay                   ] │
 *   │ [ Not now                          ] │
 *   ╰──────────────────────────────────────╯
 *
 *   <PayRowCard turn={turn} request={card} at={at} answer={answer} name="Sylo" />
 *
 * - When this phone can't pay with a card it says why (the words are CardPickerCard's), and the task's own Take control stays the way to pay.
 * - Receipts are pay-sheet.ts `words`, the ones the sheet shows when a payment ends under it.
 */

import { t } from "@lingui/core/macro";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { CardRequest } from "@/mock/cards/types";
import { useBiometry } from "@/ui/useBiometryName";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CardHead, Note } from "../parts";
import type { RequestCardProps } from "../props";
import { withheldLine } from "./CardPickerCard";
import { cardName, useAsk } from "./parts";
import { LINK_AWAY_LINE, NO_CARDS_LINE, type Outcome, outcomeOf, paySheet, words } from "./pay-sheet";
import { AGAIN_LINE, INFO_GLYPH, useLivePaySource } from "./pay-source";

const CARD_GLYPH = { ios: "creditcard", android: "credit_card", web: "credit_card" } as const;
const LOCK_GLYPH = { ios: "lock.fill", android: "lock", web: "lock" } as const;

export function PayRowCard({ turn, request, at, answer, name }: RequestCardProps<CardRequest>) {
  useLanguageUpdates();
  const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);
  const source = useLivePaySource(request.id);
  const bio = useBiometry();
  const site = request.site?.domain ?? t`the site`;
  const amount = request.amount?.display ?? "";
  const paid = request.cards.find((each) => each.id === answer?.picked?.[0]);
  const receipts: Record<Outcome, ReceiptSpec> = words({
    site,
    amount,
    ...(paid === undefined ? {} : { card: cardName(paid) }),
  });
  const busy = source.phase === "busy";
  const withheld = source.withheld;
  return (
    <CardShell
      outcome={outcomeOf(answer)}
      receipts={receipts}
      fresh={fresh}
      beam={beam}
      accessibilityLabel={t`Payment of ${amount} on ${site}, waiting for you.`}
    >
      <CardHead title={t`Confirm this payment`} site={request.site} detail={amount} />
      {source.again ? <Note glyph={INFO_GLYPH} tone="secondary" text={AGAIN_LINE()} /> : null}
      {source.repeat ? <Note glyph={INFO_GLYPH} text={source.repeat} /> : null}
      {source.away ? <Note glyph={INFO_GLYPH} tone="secondary" text={LINK_AWAY_LINE()} /> : null}
      <Note
        glyph={withheld === undefined ? LOCK_GLYPH : CARD_GLYPH}
        text={
          withheld === undefined
            ? t`Check the amount and type your card’s security code to pay.`
            : withheld === "no_cards"
              ? NO_CARDS_LINE()
              : withheldLine(withheld, name, bio)
        }
      />
      {source.problem ? <Note tone="danger" text={source.problem} /> : null}
      <Actions
        primary={withheld === undefined ? primaryOf(busy, request.id, source.away === true) : undefined}
        extra={
          withheld === "no_cards"
            ? { label: t`Add a card`, onPress: () => openSettingsPage("vault/add-card"), hint: t`Opens your Vault to add a card` }
            : undefined
        }
        notNow={() => source.decline()}
        notNowLabel={withheld === undefined ? t`Not now` : t`Close`}
        notNowHint={t`Nothing is paid.`}
      />
    </CardShell>
  );
}

function primaryOf(busy: boolean, requestId: string, away: boolean) {
  return {
    label: busy ? t`Paying` : t`Review and pay`,
    haptic: "commit" as const,
    busy,
    disabled: away,
    hint: t`Opens the payment to pick the card and type its security code`,
    onPress: () => paySheet.review(requestId),
  };
}
