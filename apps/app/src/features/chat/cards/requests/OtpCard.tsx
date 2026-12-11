/**
 * OtpCard: a one-time code a site sent you, typed on its own card and sent straight to that site
 * (with the "OTP roll"). KyKu sent codes through the chat and the model and kept them
 * in the transcript; here the code lives in this card's field and nowhere else.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits
 *   │ torontohydro.com sent you a code     │
 *   │ (T) To your phone ending 42 · works until 6:52 PM
 *   │   ▢ ▢ ▢ – ▢ ▢ ▢                      │  the onboarding CodeField, sized from the card
 *   │ 🔒 Typed into torontohydro.com for you. The model never sees it.
 *   │ [ Send to torontohydro.com         ] │  dimmed until all six are in
 *   │ [ Not now                          ] │
 *   │           Send a new code            │  the quiet third
 *   ╰──────────────────────────────────────╯
 *
 *   <OtpCard turn={turn} request={otp} at={at} answer={answer} name="Sylo" />
 *   otpDev.enter('428913')   // dev: types it digit by digit, as a person would (otpDev.focus(): the keyboard)
 *
 * - Typing the last digit sends it, and so does the primary. Checking holds ≥ 300 ms (a check that
 *   flashes by reads as skipped). In the mock, 000000 is refused and any other code passes.
 * - Wrong: the row shakes, the digits fall, `error`, and the fix is said where it broke ("Check the
 *   newest message from …"), in place of the privacy line; typing again clears it. Right: the
 *   outlines draw in mint, then the card becomes its receipt ("Code sent to torontohydro.com").
 * - The digits live in the body's state only: never the store, a receipt, a log or an announcement.
 *   The body unmounts when the card becomes its receipt, so the code goes with it; a wrong code is
 *   dropped as its digits fall.
 * - It runs out at `at + expiresIn` by its own timer ("That code ran out" · Get a new code); the
 *   deadline is said once, as a time ("works until 6:52 PM"), never a countdown.
 * - No autofocus on arrival: the keyboard rises only when you tap the wells (it owns SMS autofill).
 * - Reduce Motion: CodeField crossfades instead of rolling and shaking; the words carry the state.
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, haptic, ms, useReducedMotion } from "@/design";
import { clock } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { OtpRequest } from "@/mock/cards/types";
import { CodeField, type CodeStatus, codeRightDoneMs, codeWrongDoneMs } from "@/ui/CodeField";
import { appearStyle } from "../../motion";
import { useChat } from "../../store";
import { useChatColumn } from "../../useChatColumn";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { HonestLine } from "../HonestLine";
import { Actions, CARD_PAD, CardHead, Note } from "../parts";
import type { RequestCardProps } from "../props";
import { REQUEST_ART } from "./art";
import { useAsk } from "./parts";

/** Dev only: headless scripts type into the waiting card's real field (features/chat/dev/requests). */
export const otpDev = { enter: (_code: string, _gap?: number) => {}, focus: () => {}, check: (_code: string) => {} };

/** In the mock, this code is refused (any other passes). */
const REFUSED = "000000";
/** The site's answer: at least the brief's 300 ms, the onboarding check's 450. */
const CHECK_MS = 450;

type Outcome = "done" | "expired" | "again" | "declined";

export function OtpCard({ turn, request, at, answer, name }: RequestCardProps<OtpRequest>) {
  useLanguageUpdates();
  const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);
  const site = request.site?.domain ?? t`the site`;
  const outcome: Outcome | null = !answer ? null : answer.outcome === "yourself" ? "done" : answer.outcome;

  // it runs out on its own clock; the store keeps only that it did
  useEffect(() => {
    if (answer) return;
    const t = setTimeout(() => useChat.getState().answer(turn.id, request.id, "expired"), Math.max(0, at + request.expiresIn - Date.now()));
    return () => clearTimeout(t);
  }, [answer, at, request.expiresIn, request.id, turn.id]);

  const receipts: Record<Outcome, ReceiptSpec> = {
    done: { mark: "lock", text: t`Code sent to ${site}` },
    expired: {
      mark: "neutral",
      text: t`That code ran out`,
      // an act you caused: `commit`, on the frame the receipt changes (the Receipt itself makes none)
      actions: [
        {
          label: t`Get a new code`,
          hint: t`Asks ${site} to send you another one`,
          onPress: () => {
            haptic("commit");
            useChat.getState().reask(turn.id, request.id);
          },
        },
      ],
    },
    again: { mark: "neutral", text: t`You asked for a new code` },
    declined: { mark: "neutral", text: t`You said not now. ${name} stopped here.` },
  };

  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={beam}
      glass
      accessibilityLabel={t`${site} sent you a ${{ length: request.length }}-digit code, to ${{ sentTo: request.sentTo }}`}
    >
      <OtpBody turnId={turn.id} request={request} at={at} site={site} waiting={!answer} />
    </CardShell>
  );
}

type BodyProps = { turnId: string; request: OtpRequest; at: number; site: string; waiting: boolean };

/** The field and its answers: the code lives here, and leaves with it. */
function OtpBody({ turnId, request, at, site, waiting }: BodyProps) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const colW = useChatColumn();
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<CodeStatus>("idle");
  const [wrong, setWrong] = useState(false);
  // the note under the wells only animates when it changes (nothing present at mount moves)
  const [swapped, setSwapped] = useState(false);
  // computed first (right on the first frame), then the card's own inner width, measured once
  const [inner, setInner] = useState(() => colW - CARD_PAD * 2);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = (fn: () => void, wait: number) => timers.current.push(setTimeout(fn, ms(wait)));

  const busy = status === "checking" || status === "right";
  const answer = (outcome: "done" | "again" | "declined") => useChat.getState().answer(turnId, request.id, outcome);

  const send = (value: string) => {
    setStatus("checking");
    later(() => (value === REFUSED ? refuse() : accept()), CHECK_MS);
  };

  const refuse = () => {
    setStatus("wrong");
    setWrong(true);
    setSwapped(true);
    haptic("error"); // the causal frame: the shake starts now
    announce(t`That code didn’t work. Check the newest message from ${site}.`, { assertive: true });
    // the wrong code is dropped as its digits finish falling
    later(() => {
      setCode("");
      setStatus("idle");
    }, codeWrongDoneMs(request.length));
  };

  const accept = () => {
    setStatus("right");
    announce(t`Code sent to ${site}.`);
    // the outlines close, then the card becomes its receipt (the field, and the code, go with it)
    later(() => answer("done"), codeRightDoneMs(request.length));
  };

  const onChange = (next: string) => {
    // the wrong code is still falling out: nothing new goes in until the wells are empty
    if (busy || status === "wrong" || !waiting) return;
    if (wrong) setWrong(false);
    setCode(next);
    if (next.length === request.length) send(next);
  };

  // dev: type a code into this (waiting) card the way a person does, a beat at the 3|3 break
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  useEffect(() => {
    if (!__DEV__ || !waiting) return;
    otpDev.enter = (value, gap = 230) => {
      for (let i = 1; i <= value.length; i++) {
        const t = setTimeout(() => onChangeRef.current(value.slice(0, i)), i * gap + (i > 3 ? 160 : 0));
        timers.current.push(t);
      }
    };
    otpDev.focus = () => input.current?.focus();
    // a still of the check (busy): the code in, the site not answering yet
    otpDev.check = (value) => {
      setCode(value);
      setStatus("checking");
    };
    return () => {
      otpDev.enter = () => {};
      otpDev.focus = () => {};
      otpDev.check = () => {};
    };
  }, [waiting]);

  const full = code.length === request.length;
  return (
    <>
      <View style={styles.head}>
        <CardHead
          title={t`${site} sent you a code`}
          art={REQUEST_ART.texted}
          site={request.site}
          line={t`To ${{ to: request.sentTo }} · works until ${{ time: clock(at + request.expiresIn) }}`}
        />
      </View>

      <View
        style={styles.field}
        onLayout={(e) => {
          const w = Math.round(e.nativeEvent.layout.width);
          if (w && w !== inner) setInner(w);
        }}
      >
        <CodeField
          ref={input}
          value={code}
          onChangeText={onChange}
          width={inner}
          length={request.length}
          status={status}
          editable={waiting}
          accessibilityLabel={t`Code from ${site}, ${{ length: request.length }} digits`}
        />
      </View>

      {/* the fix, where it broke, in place of the privacy line until you type again */}
      <Animated.View key={wrong ? "wrong" : "calm"} style={swapped ? appearStyle(reduced, 0, 4) : null}>
        {wrong ? (
          <Note
            glyph={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
            tone="danger"
            text={t`That code didn’t work. Check the newest message from ${site}.`}
          />
        ) : null}
      </Animated.View>

      <Actions
        primary={{
          // the site is in the title: half a row beside "Not now" fits "Send the code" at every size, where "Send to torontohydro.com" wrapped
          label: t`Send the code`,
          haptic: "commit",
          dimmed: !full,
          busy,
          hint: full ? t`Sends it to ${site}` : t`Type the ${{ length: request.length }}-digit code first`,
          // dimmed still answers: it points at what's missing (never disable to signal invalid input)
          onPress: () => {
            if (busy) return;
            if (full) send(code);
            else input.current?.focus();
          },
        }}
        extra={{ label: t`Send a new code`, haptic: "commit", hint: t`Asks ${site} for another code`, onPress: () => !busy && answer("again") }}
        notNow={() => !busy && answer("declined")}
        notNowHint={t`Nothing is sent to ${site}.`}
      />
      <HonestLine glyph={{ ios: "lock.fill", android: "lock", web: "lock" }} text={t`Typed into ${site} for you. The model never sees it.`} />
    </>
  );
}

const styles = StyleSheet.create({
  head: { gap: 4 },
  // a breath above and below the wells: the code is the card
  field: { alignSelf: "stretch", paddingVertical: 6 },
});
