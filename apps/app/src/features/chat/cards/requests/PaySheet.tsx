/**
 * PaySheet: confirming a purchase is one decision, so it is one sheet (the app's DetailSheet, over the conversation and its composer): what
 * is being paid and to whom, the card, the card's security code, and Pay, which raises the fingerprint. It opens when a payment waits on the
 * person, and the payment's row in the chat (PayRowCard) is where it stands afterwards.
 *
 *   ╭──────────────────────────────────────╮
 *   │ Pay $45.99                           │
 *   │ (C) on shop.example.com              │
 *   │ ╭──────────────────────────────────╮ │  one card: it pays, no step to choose it
 *   │ │ [VISA] Visa ···· 4242            │ │  two or more: a radio row each, none chosen at first
 *   │ ╰──────────────────────────────────╯ │
 *   │ Card security code                   │
 *   │ [ •••                              ] │  secure, number pad, digits only, at most 4
 *   │ 💳 On the back of your card. Used for this purchase only, then erased.
 *   │ [ Pay $45.99                       ] │  until 3 or 4 digits are typed
 *   │ [ Not now                          ] │
 *   ╰──────────────────────────────────────╯
 *
 *   <PaySheetHost />   // once, at the root of the app (app/_layout.tsx): over any screen
 *
 * - The code is typed here for this purchase and nowhere else (crypto objects spec, rules 149 and 158): it is this sheet's own state, handed on once
 *   by Pay and emptied in the same press, emptied too when the app leaves the foreground, and gone with the sheet. It is in no store, row, log or
 *   record (pay-sheet.ts `press`).
 * - Whether the sheet is up is worked out from the payment itself, on every change of it, of the app being in front and of the keyboard (pay-sheet.ts
 *   `wantsSheet`), never from one event that may be lost: a sheet that should be up and is not is asked for again until it is. The keyboard is put down first.
 * - Swiping the sheet down and the grabber defer the payment without answering it: the row's "Review and pay" opens it again, and so does the task asking
 *   again. A touch on the backdrop and the Back key do nothing to a payment that waits (Back closes only the words of how one ended), so a finger that was
 *   typing, or a key pressed to hide the keyboard, cannot throw a payment away.
 *   "Not now" declines. A payment being made keeps the sheet up (closing it then would leave the approval half done).
 * - A payment that ends with the sheet on it, whichever way, turns the sheet into the words of how it ended ("Nothing was paid" where nothing was)
 *   with Done, so it never just vanishes. One that paid shows "Paid" for a moment (the chat has its own Paid card) and closes by itself, on the UI thread.
 */

import { t } from "@lingui/core/macro";
import { useGlobalSearchParams } from "expo-router";
import { type ComponentRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Keyboard, Platform, StyleSheet, type TextInput, View } from "react-native";
import { MOCK } from "@/api/config";
import { money } from "@/core/vault/pay-core";
import { paySheetClock, sheetLog } from "@/core/vault/pay-sheet-clock";
import { usePayCards } from "@/core/vault/use-cards";
import { announce, concentric, duration, ms, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useCoverWhileFocused } from "@/presence";
import { useSession } from "@/session/session";
import { Button, DeclineButton, DetailSheet, Field, Text } from "@/ui";
import { checkAsk, useBiometry } from "@/ui/useBiometryName";
import { payAnswer } from "../../browser/live/items";
import { usePayPicks } from "../../browser/live/pays";
import { Note } from "../parts";
import { CardRow, withheldLine } from "./CardPickerCard";
import { BrandPlate, cardName, SiteLine, Tray } from "./parts";
import {
  backCloses,
  type CardChoice,
  CODE_MAX,
  canDismiss,
  choiceOf,
  EMPTY,
  type Entry,
  isBusy,
  keyboardPlan,
  LINK_AWAY_LINE,
  leave,
  NO_CARDS_LINE,
  outcomeOf,
  paidClosePlan,
  payingCard,
  payReady,
  paySheet,
  press,
  raiseAgain,
  type SheetEnv,
  type Showing,
  settle,
  typed,
  usePaySheet,
  useViewerHosts,
  viewerHostUp,
  wantsSheet,
  watchBusy,
  watchPresented,
  words,
} from "./pay-sheet";
import { paySample } from "./pay-sheet-samples";
import { AGAIN_LINE, checkoutLine, INFO_GLYPH, type PaySource, useLivePaySource } from "./pay-source";

const CARD_GLYPH = { ios: "creditcard", android: "credit_card", web: "credit_card" } as const;
const LOCK_GLYPH = { ios: "lock.fill", android: "lock", web: "lock" } as const;

/** The sheet over the chat while a payment waits on the person (or is on show); nothing otherwise. */
export function PaySheetHost({ name, inViewer = false }: { name: string; inViewer?: boolean }) {
  const { paysheet } = useGlobalSearchParams<{ paysheet?: string }>();
  // sample-data build, dev only: any page with `?paysheet=` shows the sheet as a payment would stand (./pay-sheet-samples.ts)
  if (MOCK && __DEV__ && paysheet !== undefined) return inViewer ? null : <SamplePaySheet variant={paysheet} name={name} />;
  return inViewer ? <ViewerPaySheetHost name={name} /> : <RootPaySheetHost name={name} />;
}

/** The root's host: over every screen, except the live view of a task, which draws the sheet itself. */
function RootPaySheetHost({ name }: { name: string }) {
  const aside = useViewerHosts((s) => s.up > 0);
  return aside ? null : <LivePaySheetHost name={name} />;
}

/** The live view's host: a sheet drawn inside the screen that was presented over the root is the one that can stand over it. */
function ViewerPaySheetHost({ name }: { name: string }) {
  useLayoutEffect(() => viewerHostUp(), []);
  return <LivePaySheetHost name={name} />;
}

function SamplePaySheet({ variant, name }: { variant: string; name: string }) {
  const { deferred } = usePaySheet();
  const sample = useMemo(() => paySample(variant), [variant]);
  if (deferred.some((each) => each.requestId === sample.pay.requestId)) return null;
  return (
    <PaySheet showing={{ request: sample.pay, view: variant === "paid" || variant === "ended" ? "end" : "ask" }} source={sample.source} name={name} holdEnd />
  );
}

/** What the sheet's life is timed from, for the client log: when it was first wanted, the moment of its asking. Content-free, in memory. */
const clock: { wantedAt: number | undefined } = { wantedAt: undefined };

/** The app in front, as the sheet needs it: a new sheet waits for it, and asks again the moment it is (AppState `active`). */
function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => sub.remove();
  }, []);
  return active;
}

/**
 * The keyboard as the sheet needs it: with a sheet that should be up (`wanted`) and the keyboard showing, the keyboard is put down first and the sheet opens on
 * its hiding (`keyboardDidHide`), or after the ceiling (pay-sheet.ts `keyboardPlan`): a Modal that opens over a moving keyboard reads its height as it moves,
 * and stood a keyboard's height above the bottom (owner-pay-6).
 */
function useKeyboardSettled(wanted: boolean): SheetEnv["keyboard"] {
  const [state, setState] = useState<SheetEnv["keyboard"]>("settled");
  // when the keyboard was asked to hide, for the client log: how long the sheet waited for it, and which of its two ends (the hide, the ceiling) let it go
  const hiding = useRef<number | undefined>(undefined);
  const settled = useCallback((by: string) => {
    setState("settled");
    if (hiding.current === undefined) return;
    sheetLog({ step: "kb_settled", by, ms: Date.now() - hiding.current });
    hiding.current = undefined;
  }, []);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const sub = Keyboard.addListener("keyboardDidHide", () => settled("hidden"));
    return () => sub.remove();
  }, [settled]);
  useEffect(() => {
    const plan = Platform.OS === "web" ? keyboardPlan(false, wanted) : keyboardPlan(Keyboard.isVisible(), wanted);
    if (!plan.dismiss) {
      setState("settled");
      return;
    }
    setState("moving");
    hiding.current = Date.now();
    sheetLog({ step: "kb_dismiss" });
    Keyboard.dismiss();
    const timer = setTimeout(() => settled("ceiling"), plan.ceilingMs);
    return () => clearTimeout(timer);
  }, [wanted, settled]);
  return state;
}

function LivePaySheetHost({ name }: { name: string }) {
  const core = useSession((s) => s.pays);
  const cards = usePayCards(core);
  const { deferred, shown, up } = usePaySheet();
  const active = useAppActive();
  // What should be up if the screen allowed it, and so whether the keyboard is to be put down: the sheet is derived from the payments this device holds, on every change of them,
  // of what the person deferred, of the app being in front and of the keyboard, never from one event that may be lost (pay-sheet.ts `wantsSheet`).
  const wanting = useMemo(() => wantsSheet(cards, deferred, shown, { active: true, keyboard: "settled" }), [cards, deferred, shown]);
  const wantingId = wanting?.request.requestId;
  const keyboard = useKeyboardSettled(wantingId !== undefined && up !== wantingId);
  // (not gated on any one screen being in front: the sheet is a native Modal, and a purchase waiting on the person is asked on whatever they are looking at, the live view of the task included)
  const showing = useMemo(() => wantsSheet(cards, deferred, shown, { active, keyboard }), [cards, deferred, shown, active, keyboard]);
  const id = showing?.request.requestId;
  const asked = showing?.request.asked;
  const asking = showing?.view === "ask";
  const [nonce, setNonce] = useState(0);
  const lastTry = useRef(Date.now());
  // what the effects below read of this render without being run again by it
  const now = useRef({ id, up, asking, active, keyboard });
  now.current = { id, up, asking, active, keyboard };
  useEffect(() => {
    paySheet.show(id);
    lastTry.current = Date.now();
  }, [id]);
  useEffect(() => {
    paySheet.keep(new Set(cards.map((each) => each.requestId)));
  }, [cards]);
  // the client log reads when the sheet was wanted (a new request, or the task asking again) and when a put-away came back
  const wantedAsked = wanting === undefined || up === wantingId ? undefined : wanting.request.asked;
  useEffect(() => {
    if (wantingId === undefined || wantedAsked === undefined) return;
    clock.wantedAt = Date.now();
    const env = now.current;
    sheetLog({
      step: "wanted",
      request: wantingId,
      asked: wantedAsked,
      recv_ms: paySheetClock.since(wantingId),
      app: AppState.currentState,
      keyboard: env.active ? env.keyboard : "inactive",
    });
  }, [wantingId, wantedAsked]);
  const undeferred = useRef(new Set<string>());
  useEffect(() => {
    for (const each of deferred) {
      const card = cards.find((held) => held.requestId === each.requestId);
      const key = `${each.requestId}.${card?.asked}`;
      if (card !== undefined && card.asked > each.asked && !undeferred.current.has(key)) {
        undeferred.current.add(key);
        sheetLog({ step: "undeferred", why: "asked", request: each.requestId, asked: card.asked });
      }
    }
  }, [cards, deferred]);
  // a sheet that should be up must come up: one that has not said so (a window changing under it) is asked for again every moment, and the moment the app is in front
  // or the keyboard is down, for as long as it should be up, with no cap on tries (pay-sheet.ts PRESENT_EVERY_MS)
  const retry = useCallback(() => {
    if (Date.now() - lastTry.current < 1000) return;
    lastTry.current = Date.now();
    setNonce((count) => count + 1);
  }, []);
  useEffect(() => {
    if (Platform.OS === "web" || id === undefined || !raiseAgain(up === id, asking)) return;
    return watchPresented(
      (n) => {
        sheetLog({ step: "retry", request: id, asked, n });
        retry();
      },
      (limit, run) => {
        const timer = setInterval(run, limit);
        return () => clearInterval(timer);
      },
    );
  }, [id, up, asking, asked, retry]);
  // (the app coming forward, the keyboard hiding: each asks again at once for a sheet that should be up and is not)
  useEffect(() => {
    const env = now.current;
    if (Platform.OS !== "web" && env.id !== undefined && env.up !== env.id && env.asking) retry();
  }, [active, keyboard, retry]);
  if (showing === undefined) return null;
  // a new payment is a new sheet, with an empty code
  return <LivePaySheet key={`${showing.request.requestId}.${nonce}`} showing={showing} name={name} />;
}

function LivePaySheet({ showing, name }: { showing: Showing; name: string }) {
  return <PaySheet showing={showing} source={useLivePaySource(showing.request.requestId)} name={name} />;
}

function PaySheet({ showing, source, name, holdEnd = false }: { showing: Showing; source: PaySource; name: string; holdEnd?: boolean }) {
  useLanguageUpdates();
  const { request: pay } = showing;
  const picked = usePayPicks((s) => s[pay.requestId]);
  const choice = choiceOf(source.cards, picked);
  const [entry, setEntry] = useState<Entry>(EMPTY);
  const [leaving, setLeaving] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // your Sylo covers its eyes while the code has the focus
  const cover = useCoverWhileFocused();
  const bio = useBiometry();
  const busy = isBusy(pay.phase);
  const amount = money(pay);
  const ending = showing.view === "end";
  const away = pay.link === "away";
  const [timedOut, setTimedOut] = useState(false);
  const upAt = useRef<number | undefined>(undefined);
  const paidAt = useRef<number | undefined>(undefined);
  const mountedAt = useRef(Date.now());
  // The JavaScript commit of this sheet is done: `native_ms` (mounted to `shown`) less this is the native window's own time, which the Modal's put-up is.
  useLayoutEffect(() => {
    sheetLog({ step: "committed", request: pay.requestId, asked: pay.asked, ms: Date.now() - mountedAt.current });
  }, [pay.requestId, pay.asked]);
  const fadedAt = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      paySheet.hidden(pay.requestId);
      if (upAt.current !== undefined) sheetLog({ step: "hidden", request: pay.requestId, ms: Date.now() - upAt.current });
    },
    [pay.requestId],
  );
  // a payment being made holds the sheet only so long (pay-sheet.ts BUSY_LIMIT_MS): after that the person may close it, and the row says how it ends
  useEffect(() => {
    setTimedOut(false);
    return watchBusy(
      busy,
      () => setTimedOut(true),
      (limit, run) => {
        const id = setTimeout(run, limit);
        return () => clearTimeout(id);
      },
    );
  }, [busy]);
  // the typed code does not outlive what it was typed for: not when the sheet turns to how the payment ended, and not when the sheet goes
  useEffect(() => {
    setEntry((current) => settle(showing.view, current));
  }, [showing.view]);
  useEffect(() => () => setEntry(leave()), []);
  // the code does not wait in the background: whatever was typed goes when the app leaves the foreground
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") setEntry(leave());
    });
    return () => sub.remove();
  }, []);

  // one fade, then the payment is deferred: it stays away until the person asks for it or the task asks again
  const close = (by: string) => {
    if (leaving) return;
    setEntry(leave());
    setLeaving(true);
    sheetLog({
      step: "deferred",
      by,
      request: pay.requestId,
      asked: pay.asked,
      ms: upAt.current === undefined ? undefined : Date.now() - upAt.current,
    });
    timer.current = setTimeout(() => paySheet.defer(pay.requestId, pay.asked), ms(duration.quick));
  };
  // a payment being made keeps the sheet (closing it then would leave the approval half done), until it has taken too long. Swiping the sheet down and its
  // grabber are deliberate; Back and a touch on the backdrop are not (pay-sheet.ts `backCloses`, `backdropDismisses={false}`): a finger that was typing under a
  // sheet that slid up, or a key pressed to hide the keyboard, cannot throw the payment away.
  const dismiss = () => {
    if (canDismiss(busy, timedOut)) close("swipe");
  };
  const back = () => {
    if (backCloses(showing.view, Platform.OS === "web") && canDismiss(busy, timedOut)) close("back");
  };
  const onShow = () => {
    upAt.current = Date.now();
    paySheet.presented(pay.requestId);
    sheetLog({
      step: "shown",
      request: pay.requestId,
      asked: pay.asked,
      ms: clock.wantedAt === undefined ? undefined : upAt.current - clock.wantedAt,
      native_ms: upAt.current - mountedAt.current,
      recv_ms: paySheetClock.since(pay.requestId),
    });
  };
  // A payment that paid shows "Paid" for a moment and goes by itself (the chat's own card keeps the record): one sequence on the UI thread, handed to the sheet
  // in the same commit that draws the words (pay-sheet.ts `paidClosePlan`). A screen reader is reading the words, and the sample sheets are for looking at:
  // neither is closed under its reader. (react-native-web answers that a reader is always on, so the web sheet asks nothing of it.)
  const paidClose = ending && !holdEnd ? paidClosePlan(pay.phase) : undefined;
  const [reading, setReading] = useState(false);
  const closing = paidClose !== undefined;
  useEffect(() => {
    if (!closing) return;
    paidAt.current = Date.now();
    sheetLog({ step: "paid_shown", request: pay.requestId, asked: pay.asked });
    if (Platform.OS === "web") return;
    let live = true;
    void AccessibilityInfo.isScreenReaderEnabled()
      .catch(() => true)
      .then((on) => {
        if (live) setReading(on);
      });
    return () => {
      live = false;
    };
  }, [closing, pay.requestId, pay.asked]);
  // `ui_ms` and `fade_ms` are the UI thread's own clock: how long "Paid" really stood, and when its fade began, whatever the JavaScript thread was doing; `ms` is the
  // JavaScript thread's, when the sheet was put away
  const paidClosed = (at: number) => {
    const from = paidAt.current;
    sheetLog({
      step: "paid_close",
      request: pay.requestId,
      ms: from === undefined ? undefined : Date.now() - from,
      ui_ms: from === undefined ? undefined : at - from,
      fade_ms: from === undefined || fadedAt.current === undefined ? undefined : fadedAt.current - from,
    });
    setEntry(leave());
    paySheet.defer(pay.requestId, pay.asked);
  };
  const submit = () => {
    if (!payReady(choice, entry, pay.link)) {
      announce(t`Type the 3 or 4 digits on the back of your card first.`);
      input.current?.focus();
      return;
    }
    // used once, then erased: the field empties in the same press that hands the code on
    setEntry(press(choice, entry, (cardId, code) => source.approve(code, cardId)));
    input.current?.blur();
  };
  // deferred first: the declined payment would otherwise turn this sheet into its ending for a moment
  const notNow = () => {
    setEntry(leave());
    sheetLog({
      step: "closed",
      by: "not_now",
      request: pay.requestId,
      asked: pay.asked,
      ms: upAt.current === undefined ? undefined : Date.now() - upAt.current,
    });
    paySheet.defer(pay.requestId, pay.asked);
    // past the limit the payment is already with the shop or the approval: it is put away, never declined
    if (!busy) source.decline();
  };

  if (ending) {
    const how = outcomeOf(payAnswer(pay, 0));
    const title = how === "done" ? t`Paid` : t`This payment ended`;
    return (
      <DetailSheet
        label={title}
        leaving={leaving}
        onDismiss={dismiss}
        onBack={back}
        backdropDismisses={false}
        onShow={onShow}
        closeIn={paidClose}
        holdClose={reading}
        onClosed={paidClosed}
        onFading={(at) => {
          fadedAt.current = at;
        }}
        maxWidth={480}
        foot={<Button label={t`Done`} onPress={() => close("done")} />}
      >
        <Text variant="title.2" accessibilityRole="header">
          {title}
        </Text>
        <Text variant="body" color="secondary" accessibilityRole="alert">
          {words({ site: pay.site, amount })[how ?? "ended"].text}
        </Text>
      </DetailSheet>
    );
  }

  const blocked = source.withheld;
  const foot = (
    <View style={styles.foot}>
      {blocked === undefined ? (
        <Button
          label={t`Pay ${amount}`}
          onPress={submit}
          haptic="commit"
          loading={busy && !timedOut}
          disabled={busy || away || !payReady(choice, entry, pay.link)}
          accessibilityHint={t`Asks for ${{ checkAsk: checkAsk() }}, then pays ${amount} on ${{ site: pay.site }}`}
        />
      ) : null}
      <DeclineButton
        label={blocked === undefined && !busy ? t`Not now` : t`Close`}
        onPress={notNow}
        disabled={!canDismiss(busy, timedOut)}
        accessibilityHint={busy ? t`Closes this. The payment carries on.` : t`Nothing is paid.`}
      />
    </View>
  );
  return (
    <DetailSheet
      label={t`Pay ${amount} on ${{ site: pay.site }}`}
      leaving={leaving}
      onDismiss={dismiss}
      onBack={back}
      backdropDismisses={false}
      onShow={onShow}
      maxWidth={480}
      foot={foot}
    >
      <View style={styles.head}>
        <Text variant="title.2" accessibilityRole="header">
          {`Pay ${amount}`}
        </Text>
        <SiteLine site={{ domain: pay.site }} text={`on ${pay.site}`} />
      </View>
      {source.again ? <Note glyph={INFO_GLYPH} tone="secondary" text={AGAIN_LINE()} /> : null}
      {source.repeat ? <Note glyph={INFO_GLYPH} text={source.repeat} /> : null}
      {away ? <Note glyph={INFO_GLYPH} tone="secondary" text={LINK_AWAY_LINE()} /> : null}
      {blocked === undefined ? (
        <>
          <Cards choice={choice} onPick={source.pick} />
          <Field
            corner={concentric(radius.panel, 16)}
            ref={input}
            label={t`Card security code`}
            placeholder={t`3 or 4 digits`}
            value={entry.code}
            onChangeText={(text) => {
              // typing proves the sheet is up, whatever its Modal reported: the host must not raise it again under the person's hands
              if (upAt.current === undefined) onShow();
              setEntry((current) => typed(current, text));
            }}
            secureTextEntry
            {...cover}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={CODE_MAX}
            textContentType="creditCardSecurityCode"
            autoComplete="cc-csc"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            onSubmitEditing={submit}
            editable={!busy}
          />
          <Note glyph={CARD_GLYPH} text={t`On the back of your card. Used for this purchase only, then erased.`} />
          <Note glyph={LOCK_GLYPH} text={t`You confirm with ${{ ask: checkAsk() }} next. The model never sees your card.`} />
        </>
      ) : (
        <Note glyph={CARD_GLYPH} text={blocked === "no_cards" ? NO_CARDS_LINE() : withheldLine(blocked, name, bio)} />
      )}
      {source.checkout ? <Note glyph={INFO_GLYPH} text={checkoutLine(name, source.place)} /> : null}
      {source.problem ? <Note tone="danger" text={source.problem} /> : null}
      {timedOut ? (
        <Note tone="secondary" text={t`This is taking longer than it should. You can close this: the payment in the chat shows how it ends.`} />
      ) : null}
    </DetailSheet>
  );
}

/** The card that pays: the only one shown as it is, two or more as a choice. */
function Cards({ choice, onPick }: { choice: CardChoice; onPick: (cardId: string) => void }) {
  useLanguageUpdates();
  if (choice.step === "none") return null;
  if (choice.step === "one") {
    const card = choice.card;
    return (
      <Tray
        accessibilityLabel={
          card.nickname
            ? t`Paying with ${{ card: cardName(card) }}, ${{ nickname: card.nickname }}, expires ${{ expires: card.expires }}`
            : t`Paying with ${{ card: cardName(card) }}, expires ${{ expires: card.expires }}`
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
    );
  }
  const chosen = payingCard(choice);
  return (
    <View style={styles.rows} accessibilityRole="radiogroup" accessibilityLabel={t`Which card should pay?`}>
      {choice.cards.map((card) => (
        <CardRow key={card.id} card={card} checked={chosen?.id === card.id} onPress={() => onPick(card.id)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { gap: 4 },
  flex: { flex: 1, minWidth: 0, gap: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  rows: { gap: 8 },
  foot: { gap: 8, alignItems: "stretch" },
});
