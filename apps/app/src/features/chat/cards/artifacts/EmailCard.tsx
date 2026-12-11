/**
 * EmailCard: an email Sylo drafted, shown exactly as it will go out, waiting on your yes.
 * KyKu clipped the body at 600 characters, hid cc and the thread, and had no edit; here the whole
 * draft is on the card, you can change it in place, and what you send leaves a lasting receipt.
 *
 *   ╭────────────────────────────────────────╮  panel 28, the needs-you comet while it waits
 *   │ ↩ Reply to Priya Desai · “Q3 travel…”   │  the thread it answers
 *   │ (✉) Draft to Priya                      │
 *   │     Gmail                               │
 *   │ From     y···@arbourstudio.com          │
 *   │ To       Priya Desai                    │
 *   │          priya.desai@arbourstudio.com   │
 *   │ Subject  Re: Q3 travel expenses         │
 *   │ ┌────────────────────────────────────┐  │  the whole body, folded past 6 lines (Show all)
 *   │ │ Hi Priya, …                         │  │
 *   │ └────────────────────────────────────┘  │
 *   │ (📎 Montreal receipts.pdf 2.4 MB)       │  attachments: chips, not pressable
 *   │ [          Send to Priya             ]  │  commit; Undo for 6 s (30 s with VoiceOver)
 *   │ [              Edit                  ]  │  the subject and body become fields
 *   │ [             Not now                ]  │  equal size, no haptic
 *   ╰────────────────────────────────────────╯
 *
 * - Edit: the subject and the body turn into fields where they were (the body grows with what you
 *   type, to about 11 lines, then scrolls inside itself, so it always fits the room above the
 *   keyboard); the answers become "Save changes" (`revise`, same id) and "Cancel" (equal, no
 *   haptic). The attachments stay in view. While you edit, the comet holds its lap: your hands are
 *   on the card. On native the fields are laid out unseen while the draft waits, so Edit shows them
 *   at their first line, in place (STANDBY below: why).
 * - Send settles it with an Undo window; the receipt reads "Sent to Priya · Undo", then, when the
 *   window closes (this card's own timer), "Sent to Priya Desai" and Sylo goes on (the store waits
 *   for the same moment). Undo brings the draft back, waiting, as it was.
 * - The card is one container for VoiceOver: "Draft email to Priya Desai, subject …".
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, use, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { concentric, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { EmailDraft } from "@/mock/cards/types";
import { Field } from "@/ui";
import { appearStyle } from "../../motion";
import { RevealRangeContext } from "../../reveal";
import { useChat } from "../../store";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CARD_PAD, CardHead, Facts, Note } from "../parts";
import { type ArtifactCardProps, undoWindowMs } from "../props";
import { Chip, firstName, nameList, TextFold, undoAction, useFresh, useMovingLight, useUndoOpen } from "./kit";

/** Dev only: headless scripts drive the card's real paths (`autoplay-email`, `email-edit`, `email-long`). */
export const emailDev = {
  /** True while a draft card is mounted (its hooks below are live). */
  live: false,
  edit: () => {},
  type: (_body: string) => {},
  focus: () => {},
  save: () => {},
  cancel: () => {},
  send: () => {},
  undo: () => {},
  showAll: () => {},
};

type Outcome = "sent-undo" | "sent" | "declined";

/**
 * Why the fields wait unseen (native): iOS sets a new text view's words before it has a frame, and
 * scrolls that zero-height view a line down to show its caret. Mounted on Edit, the message field
 * opened with "Hi Priya," cut at its top edge; put right a frame later, the line jumped 22 pt mid-fade
 * (filmed). Laid out ahead, behind the letter, the field is already at its first line when Edit shows
 * it, and the swap is instant. The web has no such scroll: its fields mount on Edit.
 */
const STANDBY = Platform.OS !== "web";
/** ms after a card starts waiting (it arrived, or Undo brought it back) before its fields are laid out. */
const STANDBY_AFTER = 400;

export function EmailCard({ turn, artifact: email, at, state }: ArtifactCardProps<EmailDraft>) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const fresh = useFresh(at);
  const undoOpen = useUndoOpen(state);
  const moving = useMovingLight(turn, email.id);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<{ subject: string; body: string } | null>(null);
  const bodyRef = useRef<ComponentRef<typeof TextInput>>(null);
  // the fields: on native they wait unseen while the draft waits on you, so Edit only shows them
  // (STANDBY: why); their words are the draft's until you change them. They're laid out a moment
  // after the card is: mounted in the commit that brings a card back by Undo, the card stayed an
  // empty receipt-sized shell for ~1.3 s (filmed); so each wait (arrival, Undo) mounts them later
  const [standby, setStandby] = useState(false);
  const [waitStatus, setWaitStatus] = useState(state?.status);
  if (waitStatus !== state?.status) {
    setWaitStatus(state?.status);
    if (state) setStandby(false);
  }
  useEffect(() => {
    if (!STANDBY || state || standby) return;
    const t = setTimeout(() => setStandby(true), STANDBY_AFTER);
    return () => clearTimeout(t);
  }, [state, standby]);
  const fieldsMounted = !!editing || (STANDBY && standby && !state);
  const values = editing ?? { subject: email.subject, body: email.body };
  // The message field reads from its first line: once each mount of it is laid out, and again when an
  // edit ends (Cancel puts the draft's words back, which moves the caret), the caret goes to the
  // start, unseen. Fields already placed when you press Edit (the usual case) take the letter's place
  // in the same frame: the letter becomes editable where it is (a fade there waited two frames and
  // left the card blank for ~170 ms, filmed). Fields mounted by the press itself (Edit within 400 ms
  // of the card arriving, and the web) Appear two frames after they're placed: begun in the commit
  // that puts them in the card's flow, the fade ran on the UI thread before the new layout was
  // mounted, a ghost of the fields over the letter (filmed); until then they're in place, unseen
  const [placed, setPlaced] = useState(false);
  if (!fieldsMounted && placed) setPlaced(false);
  const [shown, setShown] = useState(false);
  const [instant, setInstant] = useState(false);
  // native only: the web's textarea has no setSelection (it threw on Edit) and no scroll to put right
  const placeBody = () => {
    if (Platform.OS !== "web") bodyRef.current?.setSelection(0, 0);
  };
  useEffect(() => {
    if (editing) return;
    const raf = requestAnimationFrame(placeBody);
    return () => cancelAnimationFrame(raf);
  }, [editing]);
  const isEditing = !!editing;
  // opened to edit, the card grows (the fields, Save and Cancel): its foot comes up above the composer
  // once they're laid out, your own hand having grown it. The head and the Subject label may go under
  // the header, the subject's own field never does (RevealRangeContext): a draft taller than the room
  // kept Save under the composer, and on iOS, with the label kept too, still half of Cancel. On the
  // card's first layout after Edit (two frames weren't always enough: a busy device measured the card
  // before it grew), or 400 ms on if that layout never comes
  const cardRef = useRef<ComponentRef<typeof View>>(null);
  const subjectRef = useRef<ComponentRef<typeof TextInput>>(null);
  const revealRange = use(RevealRangeContext);
  const revealedRef = useRef(true);
  const revealEdit = () => {
    if (revealedRef.current) return;
    revealedRef.current = true;
    cardRef.current?.measureInWindow((_x, y, _w, h) => subjectRef.current?.measureInWindow((_sx, subjectY) => revealRange?.(subjectY, y + h)));
  };
  useEffect(() => {
    revealedRef.current = !isEditing;
    if (!isEditing) return;
    const t = setTimeout(revealEdit, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing]);
  useEffect(() => {
    if (!isEditing || !placed) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setShown(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [isEditing, placed]);

  const outcome: Outcome | null = !state ? null : state.status === "declined" ? "declined" : state.status === "sent" ? (undoOpen ? "sent-undo" : "sent") : null;
  // sent from somewhere else (a script) while you were editing: the edit ends with it
  if (outcome && editing) setEditing(null);

  const to = email.to.map((p) => p.name || p.address);
  const first = nameList(email.to.map((p) => p.short ?? firstName(p.name || p.address)));
  const receipts: Record<Outcome, ReceiptSpec> = {
    "sent-undo": { mark: "done", text: t`Sent to ${first}`, actions: [undoAction(turn.id, email.id, t`Stops it going out and brings the draft back`)] },
    sent: { mark: "done", text: t`Sent to ${{ names: nameList(to) }}` },
    declined: { mark: "neutral", text: t`You said not now. Nothing was sent.` },
  };

  const send = () => useChat.getState().settle(turn.id, email.id, { status: "sent", undoUntil: Date.now() + undoWindowMs() });
  const decline = () => useChat.getState().settle(turn.id, email.id, { status: "declined" });
  const edit = () => {
    setShown(false);
    setInstant(placed);
    setEditing({ subject: email.subject, body: email.body });
  };
  const save = () => {
    if (!editing) return;
    useChat.getState().revise(turn.id, { ...email, subject: editing.subject.trim() || email.subject, body: editing.body });
    setEditing(null);
  };
  const cancel = () => setEditing(null);

  useEffect(() => {
    if (!__DEV__) return;
    emailDev.live = true;
    emailDev.edit = edit;
    emailDev.type = (body) => setEditing((e) => (e ? { ...e, body } : e));
    // the caret at the end, where a change to a draft usually goes (the line you type is at the foot)
    emailDev.focus = () => {
      bodyRef.current?.focus();
      const end = editing?.body.length ?? 0;
      if (Platform.OS !== "web") bodyRef.current?.setSelection(end, end);
    };
    emailDev.save = save;
    emailDev.cancel = cancel;
    emailDev.send = send;
    emailDev.undo = () => receipts["sent-undo"].actions?.[0]?.onPress();
    emailDev.showAll = () => setOpen(true);
    return () => {
      emailDev.live = false;
      emailDev.edit = emailDev.focus = emailDev.save = emailDev.cancel = emailDev.send = emailDev.undo = emailDev.showAll = () => {};
      emailDev.type = () => {};
    };
  });

  const rows = [
    { label: t`From`, value: email.from },
    { label: t`To`, value: nameList(email.to.map((p) => p.name || p.address)), note: email.to.map((p) => p.address).join(", ") },
    ...(email.cc?.length ? [{ label: t`Cc`, value: nameList(email.cc.map((p) => p.name || p.address)), note: email.cc.map((p) => p.address).join(", ") }] : []),
    ...(editing ? [] : [{ label: t`Subject`, value: email.subject }]),
  ];

  return (
    <View ref={cardRef} onLayout={() => isEditing && requestAnimationFrame(revealEdit)}>
      <CardShell
        outcome={outcome}
        receipts={receipts}
        fresh={fresh}
        beam={{ active: !state, moving: moving && !editing }}
        shape="panel"
        accessibilityLabel={t`Draft email to ${{ nameList: nameList(to) }}, subject ${{ subject: email.subject }}`}
      >
        {email.inReplyTo ? (
          <Note
            glyph={{ ios: "arrowshape.turn.up.left", android: "reply", web: "reply" }}
            text={t`Reply to ${{ from: email.inReplyTo.from }} · “${{ subject: email.inReplyTo.subject }}”`}
          />
        ) : null}
        <CardHead title={t`Draft to ${first}`} surface="Gmail" glyph={{ ios: "envelope", android: "mail", web: "mail" }} />
        <Facts rows={rows} />

        {editing ? null : <Body text={email.body} open={open} onToggle={() => setOpen((o) => !o)} />}
        {fieldsMounted ? (
          <Animated.View
            key="edit"
            pointerEvents={editing ? "auto" : "none"}
            accessibilityElementsHidden={!editing}
            importantForAccessibility={editing ? "auto" : "no-hide-descendants"}
            style={[styles.fields, !editing ? styles.standby : instant ? null : shown ? appearStyle(reduced, 0, 4) : styles.placing]}
          >
            <Field
              ref={subjectRef}
              corner={concentric(radius.panel, CARD_PAD)}
              label={t`Subject`}
              value={values.subject}
              editable={!!editing}
              onChangeText={(subject) => setEditing((e) => (e ? { ...e, subject } : e))}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => bodyRef.current?.focus()}
              autoCapitalize="sentences"
            />
            <Field
              ref={bodyRef}
              corner={concentric(radius.panel, CARD_PAD)}
              label={t`Message`}
              value={values.body}
              editable={!!editing}
              // this mount's first layout: the caret to the start (later layouts are the field growing as you type)
              onLayout={() => {
                if (placed) return;
                placeBody();
                setPlaced(true);
              }}
              onChangeText={(body) => setEditing((e) => (e ? { ...e, body } : e))}
              multiline
              autoCapitalize="sentences"
              inputStyle={Platform.OS === "web" ? styles.bodyWeb : styles.body}
            />
          </Animated.View>
        ) : null}

        {/* the attachments stay in view while you edit: what goes out never disappears from the card */}
        {email.attachments?.length ? (
          <View style={styles.chips}>
            {email.attachments.map((a) => (
              <Chip
                key={a.name}
                glyph={{ ios: "paperclip", android: "attach_file", web: "attach_file" }}
                label={a.name}
                detail={a.size}
                accessibilityLabel={t`Attached: ${{ name: a.name }}, ${{ size: a.size }}`}
              />
            ))}
          </View>
        ) : null}

        {editing ? (
          <Actions
            primary={{ label: t`Save changes`, onPress: save, haptic: "commit" }}
            notNow={cancel}
            notNowLabel={t`Cancel`}
            notNowHint={t`Keeps the draft as it was`}
          />
        ) : (
          <Actions
            primary={{ label: t`Send to ${first}`, onPress: send, haptic: "commit", hint: t`You can undo for a few seconds` }}
            extra={{ label: t`Edit`, onPress: edit, haptic: "select", hint: t`Change the subject or the message` }}
            notNow={decline}
            notNowHint={t`Nothing is sent`}
          />
        )}
      </CardShell>
    </View>
  );
}

/**
 * The body, recessed like every "exactly what you're agreeing to" block (parts' Detail: sunken,
 * concentric, 14 in), folded past six wrapped lines. Its own fold, so a dev state can open it.
 */
function Body({ text, open, onToggle }: { text: string; open: boolean; onToggle: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.letter, { backgroundColor: colors.bg.sunken }]}>
      <TextFold text={text} open={open} onToggle={onToggle} />
    </View>
  );
}

const styles = StyleSheet.create({
  fields: { gap: 12 },
  // waiting for Edit: laid out at the fields' own width, unseen, outside the card's flow
  standby: { position: "absolute", top: 0, left: CARD_PAD, right: CARD_PAD, opacity: 0 },
  placing: { opacity: 0 },
  // why a cap: the room between the header and the keyboard is ~340 pt on a phone; past ~11 lines
  // the field scrolls inside itself, so once Chat brings it into view the line you type is in view too.
  // The 14 pt of air above and below the text is margin, not padding (still 132 to 264 overall): iOS
  // scrolls a text view just far enough to show the caret's line, so padding scrolled out of view and
  // the first line (at rest) or the line you type (at the foot) sat flush on the field's edge
  body: { minHeight: 132 - 28, maxHeight: 264 - 28, paddingVertical: 0, marginVertical: 14, textAlignVertical: "top" },
  // web: no such scroll, so the air is padding again; the textarea grows with what you type (CSS
  // field-sizing, where the browser has it) to the same 264, as the native field does
  bodyWeb: { minHeight: 132, maxHeight: 264, paddingVertical: 14, textAlignVertical: "top", ...({ fieldSizing: "content" } as object) },
  letter: { borderRadius: concentric(radius.panel, CARD_PAD), borderCurve: "continuous", padding: 14 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
