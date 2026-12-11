/**
 * TextCard: a text Sylo drafted for you to send. No app can send a text on its own on iOS, or read
 * your messages, so this card never pretends to: "Text Nora" opens Messages with the words filled
 * in, and you tap Send there. The record says only what's known: "Opened in Messages", never "Sent".
 *
 *   ╭────────────────────────────────────────╮  panel 28, the needs-you comet while it waits
 *   │ (clay) Text to Nora                     │  the speech bubble (./art); glass over a picture or the sky (../ground)
 *   │      Messages                           │
 *   │ To   Nora                               │
 *   │      Your sister · (647) 555-0163       │
 *   │ ┌────────────────────────────────────┐  │  the words, exactly as they'll be filled in
 *   │ │ Hi! Still okay to take Pepper …     │  │
 *   │ └────────────────────────────────────┘  │
 *   │      ▯ You send it from Messages.       │  the honest line (./HonestLine): small and centred, one row
 *   │ Sylo can’t send texts or see your mess… │  when it fits, else a row per sentence
 *   │ [             Text Nora              ]  │  opens Messages (commit)
 *   │ [              Not now               ]  │  a step smaller, no haptic
 *   │                 Edit                    │  the words become a field, in place
 *   ╰────────────────────────────────────────╯
 *
 * - Edit, as the email draft edits: the words turn into a field where they were; "Save changes"
 *   (`revise`, same id) and "Cancel" (equal, no haptic). Who it's to isn't editable (as an email's
 *   To isn't): that's Sylo's to get right, and yours to tell it.
 * - Opened: the card becomes "Opened in Messages · Text to Nora" with "Open again" (the words, back
 *   in Messages if you closed it unsent). Not Undo: the act landed in Messages, where Sylo can't
 *   take anything back, and an Undo that changes nothing would be a placebo.
 * - This device couldn't open Messages (the simulator; a phone's browser that refused): the card
 *   stays, says so in a danger note, and its act becomes "Copy the words". A computer's browser has
 *   no Messages to promise: it says so up front, and the copy is the act from the start. Copied, the
 *   card becomes "Copied the text to Nora" with "Copy again".
 * - The card is one container for VoiceOver: "Text to Nora, your sister: Hi! Still okay …".
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import { tapToCopyWord } from "@/core/platform/copy-feedback";
import { concentric, haptic, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { TextDraft } from "@/mock/cards/types";
import { Field } from "@/ui";
import { useChat } from "../../store";
import { firstName, TextFold, useFresh, useMovingLight } from "../artifacts/kit";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { useCardGround } from "../ground";
import { HonestLine } from "../HonestLine";
import { Actions, CARD_PAD, CardHead, Facts } from "../parts";
import type { ArtifactCardProps } from "../props";
import { PHONE_ART } from "./art";
import { copyText, openLink, phoneApps, smsLink } from "./handoff";

/** Dev only: headless scripts drive the card's real paths (`autoplay-text`, `text-edit`, `text-failed`). */
export const textDev = {
  live: false,
  edit: () => {},
  type: (_body: string) => {},
  save: () => {},
  cancel: () => {},
  send: () => {},
  /** The keyboard up: the field focused, the caret at the end of the words. */
  focus: () => {},
  /** As if the link couldn't open on this device (the failure path, on any device). */
  fail: () => {},
  copy: () => {},
  decline: () => {},
};

type Outcome = "opened" | "copied" | "declined";

// a finger on the glass: you tap Send (or Call) yourself (a phone's outline at 12 pt read as a missing glyph)
const HAND_GLYPH = { ios: "hand.tap", android: "touch_app", web: "touch_app" } as const;
const FAILED_GLYPH = { ios: "exclamationmark.circle", android: "error", web: "error" } as const;

export function TextCard({ turn, artifact: text, at, state, name }: ArtifactCardProps<TextDraft>) {
  useLanguageUpdates();
  const { well } = useCardGround("surface");
  const fresh = useFresh(at);
  const moving = useMovingLight(turn, text.id);
  // a phone (or a phone's browser) has Messages to open; a computer's browser doesn't
  const [device] = useState(phoneApps);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // the device refused the copy (a web page writes the clipboard only in answer to a tap): the act then says so, and the next tap writes again
  const [refused, setRefused] = useState(false);
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<ComponentRef<typeof TextInput>>(null);
  const first = firstName(text.to.name);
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
  // settled from somewhere else (a script) while you were editing: the edit ends with it
  if (outcome && editing !== null) setEditing(null);

  const settle = (status: "opened" | "copied" | "declined") => useChat.getState().settle(turn.id, text.id, { status });
  const send = async () => {
    setBusy(true);
    const handed = await openLink(smsLink(text.to.number, text.body));
    setBusy(false);
    if (handed) settle("opened");
    else setFailed(true);
  };
  const copy = async () => {
    const landed = await copyText(text.body);
    setRefused(!landed);
    if (landed) settle("copied");
  };
  const decline = () => settle("declined");
  const edit = () => setEditing(text.body);
  const save = () => {
    if (editing === null) return;
    // an emptied text keeps Sylo's words: there's nothing to send without them
    useChat.getState().revise(turn.id, { ...text, body: editing.trim() ? editing : text.body });
    setEditing(null);
  };
  const cancel = () => setEditing(null);

  const receipts: Record<Outcome, ReceiptSpec> = {
    opened: {
      mark: "out",
      text: t`Opened in Messages · Text to ${first}`,
      actions: [
        {
          label: t`Open again`,
          hint: t`Opens Messages with the words again`,
          onPress: () => {
            haptic("commit");
            void openLink(smsLink(text.to.number, text.body));
          },
        },
      ],
    },
    copied: {
      mark: "done",
      text: t`Copied the text to ${first}`,
      actions: [
        {
          label: t`Copy again`,
          hint: t`Copies the words again`,
          onPress: () => {
            haptic("select");
            void copyText(text.body);
          },
        },
      ],
    },
    declined: { mark: "neutral", text: t`You said not now. Nothing was sent.` },
  };

  useEffect(() => {
    if (!__DEV__) return;
    textDev.live = true;
    textDev.edit = edit;
    textDev.type = (body) => setEditing((e) => (e === null ? e : body));
    textDev.save = save;
    textDev.cancel = cancel;
    textDev.send = () => void send();
    textDev.focus = () => {
      bodyRef.current?.focus();
      const end = editing?.length ?? 0;
      if (Platform.OS !== "web") bodyRef.current?.setSelection(end, end);
    };
    textDev.fail = () => setFailed(true);
    textDev.copy = () => void copy();
    textDev.decline = decline;
    return () => {
      textDev.live = false;
      textDev.edit = textDev.save = textDev.cancel = textDev.send = textDev.focus = textDev.fail = textDev.copy = textDev.decline = () => {};
      textDev.type = () => {};
    };
  });

  const note = failed
    ? { glyph: FAILED_GLYPH, tone: "danger" as const, text: t`This device couldn’t open Messages. Copy the words, then send them from your phone.` }
    : device === "desktop"
      ? { glyph: HAND_GLYPH, tone: "tertiary" as const, text: t`Texts go from your phone. Copy the words, then send them from Messages there.` }
      : { glyph: HAND_GLYPH, tone: "tertiary" as const, text: t`You send it from Messages. ${name} can’t send texts or see your messages.` };

  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={{ active: !state, moving: moving && editing === null }}
      shape="panel"
      glass
      accessibilityLabel={
        text.to.relation
          ? t`Text to ${{ name: text.to.name }}, ${{ relation: text.to.relation.toLowerCase() }}: ${{ body: text.body }}`
          : t`Text to ${{ name: text.to.name }}: ${{ body: text.body }}`
      }
    >
      <CardHead title={t`Text to ${first}`} surface="Messages" art={PHONE_ART.text} />
      <Facts rows={[{ label: t`To`, value: text.to.name, note: [text.to.relation, text.to.display].filter(Boolean).join(" · ") }]} />

      {editing === null ? (
        <View style={[styles.words, { backgroundColor: well }]}>
          <TextFold text={text.body} open={open} onToggle={() => setOpen((o) => !o)} />
        </View>
      ) : (
        // the words become a field where they were, in the same frame (as the email's letter does: a
        // fade there left the card blank for a few frames); no visible label, so nothing above moves
        <Field
          ref={bodyRef}
          corner={concentric(radius.panel, CARD_PAD)}
          accessibilityLabel={t`Message to ${{ name: text.to.name }}`}
          value={editing}
          onChangeText={setEditing}
          // the field reads from its first line (iOS scrolls a fresh text view to its caret)
          onLayout={() => {
            if (Platform.OS !== "web") bodyRef.current?.setSelection(0, 0);
          }}
          multiline
          autoCapitalize="sentences"
          inputStyle={styles.field}
        />
      )}

      {editing === null ? <HonestLine glyph={note.glyph} tone={note.tone} text={note.text} /> : null}

      {editing !== null ? (
        <Actions
          primary={{ label: t`Save changes`, onPress: save, haptic: "commit" }}
          notNow={cancel}
          notNowLabel={t`Cancel`}
          notNowHint={t`Keeps the words as they were`}
        />
      ) : copies ? (
        <Actions
          primary={{
            label: refused ? tapToCopyWord() : t`Copy the words`,
            onPress: () => void copy(),
            haptic: "select",
            hint: t`Then send them from Messages on your phone`,
          }}
          extra={{ label: t`Edit`, onPress: edit, haptic: "select", hint: t`Change the words first` }}
          notNow={decline}
          notNowHint={t`Nothing is sent`}
        />
      ) : (
        <Actions
          primary={{
            label: `Text ${first}`,
            onPress: () => void send(),
            haptic: "commit",
            busy,
            hint: t`Opens Messages with the words filled in. You tap Send there.`,
          }}
          extra={{ label: t`Edit`, onPress: edit, haptic: "select", hint: t`Change the words first` }}
          notNow={decline}
          notNowHint={t`Nothing is sent`}
        />
      )}
    </CardShell>
  );
}

const styles = StyleSheet.create({
  words: { borderRadius: concentric(radius.panel, CARD_PAD), borderCurve: "continuous", padding: 14 },
  field: { minHeight: 88, maxHeight: 220, textAlignVertical: "top", paddingVertical: 12 },
});
