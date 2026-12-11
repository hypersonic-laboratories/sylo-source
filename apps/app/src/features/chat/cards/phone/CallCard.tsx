/**
 * CallCard: a call Sylo set up for you to make. No app can place a call on its own, or see your call
 * history, so this card never pretends to: "Call Bloor Dental" opens the phone's call prompt, and
 * you tap Call. The record says only what's known: "Opened in Phone", never "Called".
 *
 *   ╭────────────────────────────────────────╮  panel 28, the needs-you comet while it waits
 *   │ (clay) Call Bloor Dental                │  the desk phone (./art); glass over a picture or the sky (../ground)
 *   │      Phone                              │
 *   │ Who     Bloor Dental                    │
 *   │         Your dentist                    │
 *   │ Number  (416) 555-0118                  │
 *   │ Why     To ask whether your plan …      │
 *   │ What to say                             │
 *   │ ┌────────────────────────────────────┐  │  the script, if it helps (yours to say or not)
 *   │ │ Hi, I have a cleaning on Tuesday …  │  │
 *   │ └────────────────────────────────────┘  │
 *   │  ▯ You make the call from your phone.   │  the honest line (./HonestLine): small and centred, one row
 *   │ Sylo can’t call for you or hear it.     │  when it fits, else a row per sentence
 *   │ [         Call Bloor Dental          ]  │  opens the call prompt (commit)
 *   │ [              Not now               ]  │  a step smaller, no haptic
 *   ╰────────────────────────────────────────╯
 *
 * - The script isn't editable: it's a prompt for you, not something that goes out.
 * - Opened: "Opened in Phone · Call to Bloor Dental", with "Open again". Not Undo (the act landed in
 *   the phone, where Sylo can't take it back).
 * - This device couldn't open a call (the simulator has no Phone; a phone's browser that refused):
 *   the card stays, says so in a danger note, and its act becomes "Copy the number". A computer's
 *   browser has no phone to promise: it says so up front. Copied: "Copied Bloor Dental’s number".
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { tapToCopyWord } from "@/core/platform/copy-feedback";
import { concentric, haptic, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { CallDraft } from "@/mock/cards/types";
import { Text } from "@/ui";
import { useChat } from "../../store";
import { TextFold, useFresh, useMovingLight } from "../artifacts/kit";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { useCardGround } from "../ground";
import { HonestLine } from "../HonestLine";
import { Actions, CARD_PAD, CardHead, Facts } from "../parts";
import type { ArtifactCardProps } from "../props";
import { PHONE_ART } from "./art";
import { copyText, openLink, phoneApps, telLink } from "./handoff";

/** Dev only: headless scripts drive the card's real paths (`autoplay-call`, `call-failed`). */
export const callDev = { live: false, call: () => {}, fail: () => {}, copy: () => {}, decline: () => {} };

type Outcome = "opened" | "copied" | "declined";

// a finger on the glass: you tap Send (or Call) yourself (a phone's outline at 12 pt read as a missing glyph)
const HAND_GLYPH = { ios: "hand.tap", android: "touch_app", web: "touch_app" } as const;
const FAILED_GLYPH = { ios: "exclamationmark.circle", android: "error", web: "error" } as const;

/** "ask whether …" → "To ask whether …" (the why completes "To …"). */
const toWhy = (why: string) => `To ${why.charAt(0).toLowerCase()}${why.slice(1)}`;

export function CallCard({ turn, artifact: call, at, state, name }: ArtifactCardProps<CallDraft>) {
  useLanguageUpdates();
  const { well } = useCardGround("surface");
  const fresh = useFresh(at);
  const moving = useMovingLight(turn, call.id);
  const [device] = useState(phoneApps);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // the device refused the copy (a web page writes the clipboard only in answer to a tap): the act then says so, and the next tap writes again
  const [refused, setRefused] = useState(false);
  const [open, setOpen] = useState(false);
  const who = call.to.name;
  const copies = device === "desktop" || failed;

  const outcome: Outcome | null = !state
    ? null
    : state.status === "declined"
      ? "declined"
      : state.status === "copied"
        ? "copied"
        : state.status === "opened"
          ? "opened"
          : null;

  const settle = (status: "opened" | "copied" | "declined") => useChat.getState().settle(turn.id, call.id, { status });
  const place = async () => {
    setBusy(true);
    const handed = await openLink(telLink(call.to.number));
    setBusy(false);
    if (handed) settle("opened");
    else setFailed(true);
  };
  const copy = async () => {
    const landed = await copyText(call.to.display);
    setRefused(!landed);
    if (landed) settle("copied");
  };
  const decline = () => settle("declined");

  const receipts: Record<Outcome, ReceiptSpec> = {
    opened: {
      mark: "out",
      text: t`Opened in Phone · Call to ${who}`,
      actions: [
        {
          label: t`Open again`,
          hint: t`Opens the call to ${who} again`,
          onPress: () => {
            haptic("commit");
            void openLink(telLink(call.to.number));
          },
        },
      ],
    },
    copied: {
      mark: "done",
      text: t`Copied ${who}’s number`,
      actions: [
        {
          label: t`Copy again`,
          hint: t`Copies the number again`,
          onPress: () => {
            haptic("select");
            void copyText(call.to.display);
          },
        },
      ],
    },
    declined: { mark: "neutral", text: t`You said not now. No call was made.` },
  };

  useEffect(() => {
    if (!__DEV__) return;
    callDev.live = true;
    callDev.call = () => void place();
    callDev.fail = () => setFailed(true);
    callDev.copy = () => void copy();
    callDev.decline = decline;
    return () => {
      callDev.live = false;
      callDev.call = callDev.fail = callDev.copy = callDev.decline = () => {};
    };
  });

  const note = failed
    ? { glyph: FAILED_GLYPH, tone: "danger" as const, text: t`This device couldn’t open a call. Copy the number, then call ${who} from your phone.` }
    : device === "desktop"
      ? { glyph: HAND_GLYPH, tone: "tertiary" as const, text: t`Calls go from your phone. Copy the number, or dial ${{ display: call.to.display }} there.` }
      : { glyph: HAND_GLYPH, tone: "tertiary" as const, text: t`You make the call from your phone. ${name} can’t call for you or hear it.` };

  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={{ active: !state, moving }}
      shape="panel"
      glass
      accessibilityLabel={t`Call to ${who}, ${{ display: call.to.display }}. ${{ toWhy: toWhy(call.why) }}.`}
    >
      <CardHead title={t`Call ${who}`} surface="Phone" art={PHONE_ART.call} />
      <Facts
        rows={[
          { label: "Who", value: who, note: call.to.relation },
          { label: "Number", value: call.to.display },
          { label: "Why", value: toWhy(call.why) },
        ]}
      />

      {call.script ? (
        <View style={styles.say}>
          <Text variant="footnote" color="secondary">
            <Trans>What to say</Trans>
          </Text>
          <View style={[styles.words, { backgroundColor: well }]}>
            <TextFold text={call.script} open={open} onToggle={() => setOpen((o) => !o)} />
          </View>
        </View>
      ) : null}

      <HonestLine glyph={note.glyph} tone={note.tone} text={note.text} />

      {copies ? (
        <Actions
          primary={{
            label: refused ? tapToCopyWord() : t`Copy the number`,
            onPress: () => void copy(),
            haptic: "select",
            hint: t`Then call ${who} from your phone`,
          }}
          notNow={decline}
          notNowHint={t`No call is made`}
        />
      ) : (
        <Actions
          primary={{ label: `Call ${who}`, onPress: () => void place(), haptic: "commit", busy, hint: t`Opens your phone’s call prompt. You tap Call there.` }}
          notNow={decline}
          notNowHint={t`No call is made`}
        />
      )}
    </CardShell>
  );
}

const styles = StyleSheet.create({
  say: { gap: 6 },
  words: { borderRadius: concentric(radius.panel, CARD_PAD), borderCurve: "continuous", padding: 14 },
});
