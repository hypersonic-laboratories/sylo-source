/**
 * CvcCard: the card's security code, for this purchase only (KyKu's SecurityCodeEntry).
 * It's typed here, used once and erased: it's never stored, never in the chat, never in a receipt.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits
 *   │ Your card’s security code            │
 *   │ (C) Sylo needs it to finish paying $57.00 on canada.ca.
 *   │ ╭──────────────────────────────────╮ │
 *   │ │ [VISA] Visa ···· 4242            │ │  the card it's for, as anyone but you sees it
 *   │ │        Travel · Expires 08/28    │ │
 *   │ ╰──────────────────────────────────╯ │
 *   │ Card security code                   │
 *   │ [ •••                              ] │  secure, number pad, digits only, at most 4
 *   │ 💳 On the back of your card. Used for this purchase only, then erased.
 *   │ [ Use this code                    ] │  dimmed until 3 or 4 digits
 *   │ [ Not now                          ] │
 *   ╰──────────────────────────────────────╯
 *
 *   <CvcCard turn={turn} request={cvc} at={at} answer={answer} name="Sylo" />
 *   cvcDev.enter('123')   // dev: types into the waiting card's field
 *
 * - The field: `secureTextEntry`, the number pad, `cc-csc` autofill (iOS `creditCardSecurityCode`,
 *   Android `cc-csc`), no suggestions, no autofocus (the keyboard rises when you tap it).
 * - "Use this code" clears the field in the same press that answers; the store hears only `done`.
 * - Receipts: "Security code used, then erased" (lock) · "You said not now. Nothing was paid."
 * - A real browser task's payment is not this card: its card, code and Pay are one sheet (PaySheet.tsx), and its place in the chat is PayRowCard.
 *   This card is the sample chat's.
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import { announce, concentric, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { CvcRequest } from "@/mock/cards/types";
import { useCoverWhileFocused } from "@/presence";
import { Field, Text } from "@/ui";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CARD_PAD, CardHead, Note } from "../parts";
import type { RequestCardProps } from "../props";
import { BrandPlate, cardName, SiteLine, Tray, useAsk } from "./parts";
import { checkoutLine, INFO_GLYPH, type PaySource, usePaySource } from "./pay-source";

/** Dev only: type into the waiting card's field (features/chat/dev/requests). */
export const cvcDev = { enter: (_digits: string) => {}, focus: () => {} };

type Outcome = "done" | "declined" | "yourself" | "expired" | "elsewhere" | "ended";

/** The receipt an answer reads as: used, or how it ended. */
function outcomeOf(answer: RequestCardProps<CvcRequest>["answer"]): Outcome | null {
  if (!answer) return null;
  if (answer.outcome === "declined" || answer.outcome === "yourself" || answer.outcome === "expired") return answer.outcome;
  const how = answer.picked?.[0];
  if (how === undefined) return "done";
  return how === "elsewhere" ? how : "ended";
}

export function CvcCard({ turn, request, at, answer, name }: RequestCardProps<CvcRequest>) {
  useLanguageUpdates();
  const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);
  const source = usePaySource(turn, request, !answer);
  const outcome = outcomeOf(answer);
  const receipts: Record<Outcome, ReceiptSpec> = {
    done: { mark: "lock", text: t`Security code used, then erased` },
    declined: { mark: "neutral", text: t`You said not now. Nothing was paid.` },
    yourself: { mark: "lock", text: t`You took it from here in the browser` },
    expired: { mark: "neutral", text: t`This payment ran out. Nothing was paid.` },
    elsewhere: { mark: "neutral", text: t`Answered on another of your devices` },
    ended: { mark: "neutral", text: t`This payment ended. Nothing was paid.` },
  };
  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={beam}
      accessibilityLabel={t`Your card’s security code, for ${{ cardName: cardName(request.card) }}. ${name} needs it to ${{ purpose: request.purpose }}.`}
    >
      <CvcBody request={request} name={name} waiting={!answer} source={source} />
    </CardShell>
  );
}

function CvcBody({ request, name, waiting, source }: { request: CvcRequest; name: string; waiting: boolean; source: PaySource }) {
  useLanguageUpdates();
  const [code, setCode] = useState("");
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // your Sylo covers its eyes while the code has the focus
  const cover = useCoverWhileFocused();
  const ready = code.length >= 3;
  const busy = source.phase === "busy";
  const card = request.card;

  useEffect(() => {
    if (!__DEV__ || !waiting) return;
    cvcDev.enter = (digits) => setCode(digits.replace(/\D/g, "").slice(0, 4));
    cvcDev.focus = () => input.current?.focus();
    return () => {
      cvcDev.enter = () => {};
      cvcDev.focus = () => {};
    };
  }, [waiting]);

  const use = () => {
    if (!ready) {
      announce(t`Type the 3 or 4 digits on the back of your card first.`);
      input.current?.focus();
      return;
    }
    // used once, then erased: the field empties in the same press that answers, and the code goes straight on
    const typed = code;
    setCode("");
    input.current?.blur();
    source.approve(typed, card.id);
  };

  return (
    <>
      <View style={styles.head}>
        <CardHead title={t`Your card’s security code`} />
        <SiteLine site={request.site} text={t`${name} needs it to ${{ purpose: request.purpose }}.`} />
      </View>
      <Tray
        accessibilityLabel={
          card.nickname
            ? t`For ${{ card: cardName(card) }}, ${{ nickname: card.nickname }}, expires ${{ expires: card.expires }}`
            : t`For ${{ card: cardName(card) }}, expires ${{ expires: card.expires }}`
        }
      >
        <BrandPlate brand={card.brand} />
        <View style={styles.flex}>
          <Text variant="subheadline.strong" style={styles.tabular}>
            {cardName(card)}
          </Text>
          <Text variant="footnote" color="tertiary" style={styles.tabular}>
            {[card.nickname, `Expires ${card.expires}`].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </Tray>
      <Field
        corner={concentric(radius.panel, CARD_PAD)}
        ref={input}
        label={t`Card security code`}
        placeholder={t`3 or 4 digits`}
        value={code}
        onChangeText={(t) => setCode(t.replace(/\D/g, "").slice(0, 4))}
        secureTextEntry
        {...cover}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={4}
        textContentType="creditCardSecurityCode"
        autoComplete="cc-csc"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="done"
        onSubmitEditing={use}
        editable={waiting && !busy}
      />
      <Note
        glyph={{ ios: "creditcard", android: "credit_card", web: "credit_card" }}
        text={t`On the back of your card. Used for this purchase only, then erased.`}
      />
      {source.checkout ? <Note glyph={INFO_GLYPH} text={checkoutLine(name, source.place)} /> : null}
      {source.problem ? <Note tone="danger" text={source.problem} /> : null}
      <Actions
        primary={{
          label: t`Use this code`,
          haptic: "commit",
          dimmed: !ready && !busy,
          busy,
          hint: t`Sends it to ${{ site: request.site?.domain ?? t`the site` }} for this purchase only`,
          onPress: use,
        }}
        notNow={() => source.decline()}
        notNowHint={t`Nothing is paid.`}
      />
    </>
  );
}

const styles = StyleSheet.create({
  head: { gap: 4 },
  flex: { flex: 1, minWidth: 0, gap: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
});
