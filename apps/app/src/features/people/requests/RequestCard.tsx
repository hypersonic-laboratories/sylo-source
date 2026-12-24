/**
 * A request or a question between two people, as one card in the main chat (the people spec, rules 69 and 70), drawn from its state alone.
 *
 *   (SL) Sam Lee                             ⋯      (SL) To Sam Lee                            ⋯
 *        Sent you a request · 2:14 PM                    You asked a question · 2:14 PM
 *   ┌────────────────────────────────────────┐      Can you water the plants this week?
 *   │ Can you water the plants this week?    │      Sam Lee answered
 *   └────────────────────────────────────────┘      ┌────────────────────────────────────────┐
 *   [   Not now    ] [   Add to To Do   ]           │ Yes, I'll go on Friday.                │
 *          Remind me     Reply                      └────────────────────────────────────────┘
 *
 * - The other person's words are always in the grey tray, under a line that names them; the person's own are plain. Neither is ever Sylo's: the disc is the other
 *   person's photo or initials, and no creature stands here.
 * - Reply and Remind me open in the buttons' place, one thing at a time, and the words typed stay when a reply can't be sent.
 * - Once it ended, one quiet line says how. The card stays where it was with its words, so what was asked can be read again. A reply being typed as it ended is
 *   kept under that line, to select, until the person leaves the chat (./request-deck.ts `leave`).
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import type { CardAct } from "@/core/people/requests-client";
import { announce, concentric, duration, radius, typeScale, useTheme } from "@/design";
import { useCardGround } from "@/features/chat/cards/ground";
import { type Act, Actions, CARD_PAD, Detail, Note, unbroken } from "@/features/chat/cards/parts";
import { ACT_MAX } from "@/features/chat/cards/size";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, PressableScale, Text, useFirstLine } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { PersonDisc } from "../PersonDisc";
import type { CardDoing } from "./request-acts";
import { type RemindTime, type RequestView, remindTimes, type Standing, unsentOf } from "./request-view";
import { actProblem, headOf, lineOf, REQUEST_WORDS, remindDetail, remindWord, standingWords, timeOf, titleOf, toldWords, unsentWords } from "./request-words";

const MORE: SymbolViewProps["name"] = { ios: "ellipsis", android: "more_horiz", web: "more_horiz" };
const DISC = 40;
/** The mark beside how a card stands: as tall as its line. */
const MARK = 18;
const MARK_GAP = 8;

export interface RequestCardProps {
  readonly view: RequestView;
  readonly doing: CardDoing;
  readonly now: number;
  readonly onStep: (step: CardDoing["step"]) => void;
  readonly onDraft: (text: string) => void;
  readonly onAct: (act: CardAct) => void;
  readonly onMenu: () => void;
}

export function RequestCard(props: RequestCardProps) {
  useLanguageUpdates();
  const { view, now, onMenu } = props;
  const { colors, elevation } = useTheme();
  const over = useCardGround("surface");
  const title = titleOf(view);
  const time = timeOf(view.at, now);
  const other = view.kind === "other";
  return (
    <View
      role="group"
      accessibilityLabel={title}
      testID={`request-card-${view.way}`}
      style={[styles.card, over.glass ? { backgroundColor: over.ground, ...over.edge } : { backgroundColor: over.ground, boxShadow: elevation.card }]}
    >
      <View style={styles.head}>
        <PersonDisc name={view.name} account={view.account} photo={view.photo} size={DISC} />
        <View style={styles.headWords}>
          <Text variant="headline" accessibilityRole="header" lineBreakStrategyIOS="push-out">
            {other ? title : headOf(view)}
          </Text>
          <Text variant="footnote" color="tertiary">
            {unbroken(other ? time : lineOf(view, time))}
          </Text>
        </View>
        <PressableScale
          onPress={onMenu}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={`${REQUEST_WORDS.more()}, ${title}`}
          style={styles.more}
        >
          <SymbolView name={MORE} size={18} tintColor={colors.text.secondary} />
        </PressableScale>
      </View>
      {view.text === undefined ? null : <Detail text={view.text} plain={view.way === "out"} />}
      {other ? null : <Foot {...props} />}
    </View>
  );
}

/** What stands under the words: the buttons, the reply or the times in their place, or how the card ended. It fades in where the card changed on screen. */
function Foot(props: RequestCardProps) {
  const { view, doing } = props;
  const waits = view.offers.length > 0 && view.way === "in";
  const stage = waits ? (doing.step ?? "acts") : view.standing.kind;
  const [first, setFirst] = useState<string | undefined>(stage);
  if (first !== undefined && first !== stage) {
    setFirst(undefined);
  }
  return (
    <Animated.View key={stage} entering={first === undefined ? FadeIn.duration(duration.quick) : undefined} style={styles.foot}>
      {waits ? <Answering {...props} opened={first === undefined} /> : <Ended {...props} opened={first === undefined} />}
    </Animated.View>
  );
}

/** `opened`: the step was opened, or the card ended, on this card as it is drawn, not while the card was off screen. */
type StepProps = RequestCardProps & { readonly opened: boolean };

function Answering(props: StepProps) {
  switch (props.doing.step) {
    case "reply":
      return <ReplyStep {...props} />;
    case "remind":
      return <RemindStep {...props} />;
    default:
      return <Acts {...props} />;
  }
}

function Problem({ view, doing, act }: RequestCardProps & { act: CardAct["act"] | undefined }) {
  if (doing.problem === undefined) {
    return null;
  }
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="assertive">
      <Note tone="danger" text={actProblem(doing.problem, act, view.name)} />
    </View>
  );
}

/** A request's one solid act puts it on the list; a question's is to reply. Not now is its equal in size, and the other ways are words under them. */
function Acts(props: RequestCardProps) {
  const { view, doing, onAct, onStep } = props;
  const reply: Act = { label: REQUEST_WORDS.reply(), onPress: () => onStep("reply") };
  const todo: Act = {
    label: REQUEST_WORDS.addToDo(),
    onPress: () => onAct({ act: "todo" }),
    busy: doing.busy === "todo",
    haptic: "commit",
    hint: REQUEST_WORDS.onItHint(view.name),
  };
  const asks = view.kind === "request";
  return (
    <>
      <Problem {...props} act="todo" />
      <View style={styles.acts}>
        <Actions
          primary={asks ? todo : reply}
          notNow={() => onAct({ act: "not_now" })}
          notNowHint={REQUEST_WORDS.seenHint(view.name)}
          ways={asks ? [{ label: REQUEST_WORDS.remind(), onPress: () => onStep("remind") }, reply] : []}
        />
      </View>
    </>
  );
}

function ReplyStep(props: StepProps) {
  const { view, doing, opened, onAct, onStep, onDraft } = props;
  const label = REQUEST_WORDS.replyTo(view.name);
  return (
    <>
      <Field
        accessibilityLabel={label}
        placeholder={label}
        value={doing.draft}
        onChangeText={onDraft}
        multiline
        // a reply found half written, back in the chat or scrolled to, raises no keyboard
        autoFocus={opened}
        editable={doing.busy === undefined}
        corner={concentric(radius.card, CARD_PAD)}
        inputStyle={styles.reply}
      />
      <Problem {...props} act="reply" />
      <Actions
        primary={{
          label: REQUEST_WORDS.send(),
          onPress: () => onAct({ act: "reply", text: doing.draft.trim() }),
          busy: doing.busy === "reply",
          disabled: doing.draft.trim() === "",
          haptic: "commit",
        }}
        notNow={() => onStep(undefined)}
        notNowLabel={REQUEST_WORDS.cancel()}
      />
    </>
  );
}

function RemindStep(props: RequestCardProps) {
  const { view, doing, now, onAct, onStep } = props;
  const stacked = useFontScale() >= 1.3;
  const pick = (time: RemindTime) => onAct({ act: "remind", at: time.at, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const times = remindTimes(now);
  const rows = stacked ? times.map((time) => [time]) : [times.slice(0, 2), times.slice(2)];
  return (
    <>
      <View role="group" accessibilityLabel={REQUEST_WORDS.when()} style={styles.times}>
        {rows.map((row) => (
          <View key={row[0]?.id} style={styles.timeRow}>
            {row.map((time) => (
              <Time key={time.id} time={time} disabled={doing.busy !== undefined} hint={REQUEST_WORDS.onItHint(view.name)} onPress={() => pick(time)} />
            ))}
          </View>
        ))}
      </View>
      <Problem {...props} act="remind" />
      <Lone>
        <Button
          size="card"
          variant="secondary"
          label={REQUEST_WORDS.cancel()}
          onPress={() => onStep(undefined)}
          disabled={doing.busy !== undefined}
          haptic={null}
        />
      </Lone>
    </>
  );
}

function Time({ time, disabled, hint, onPress }: { time: RemindTime; disabled: boolean; hint: string; onPress: () => void }) {
  const { colors } = useTheme();
  const [word, detail] = [remindWord(time.id), unbroken(remindDetail(time))];
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      haptic="commit"
      accessibilityRole="button"
      accessibilityLabel={`${word}, ${detail}`}
      accessibilityHint={hint}
      containerStyle={styles.timeHold}
      style={[styles.time, { backgroundColor: colors.bg.muted }]}
    >
      <Text variant="subheadline" align="center" style={[styles.strong, disabled ? { color: colors.text.disabled } : null]}>
        {word}
      </Text>
      <Text variant="footnote" color="secondary" align="center">
        {detail}
      </Text>
    </PressableScale>
  );
}

/** A button alone on its row: the row's width on a phone, and never stretched across a wide card. */
function Lone({ children }: { children: ReactNode }) {
  return <View style={styles.lone}>{children}</View>;
}

const MARKS: Record<Standing["kind"], SymbolViewProps["name"]> = {
  open: { ios: "clock", android: "schedule", web: "schedule" },
  sending: { ios: "clock", android: "schedule", web: "schedule" },
  sent: { ios: "arrow.up", android: "arrow_upward", web: "arrow_upward" },
  answered: { ios: "checkmark", android: "check", web: "check" },
  expired: { ios: "minus", android: "remove", web: "remove" },
  withdrawn: { ios: "arrow.uturn.backward", android: "undo", web: "undo" },
  closed: { ios: "minus", android: "remove", web: "remove" },
  failed: { ios: "exclamationmark", android: "priority_high", web: "priority_high" },
};

/** How the card stands, in one line, with an answer's words under it and Withdraw while the person's own still waits. */
function Ended(props: StepProps) {
  const { view, doing, opened, onAct } = props;
  const { colors } = useTheme();
  const { standing } = view;
  const words = standingWords(standing, view);
  const unsent = unsentOf(view, doing);
  const answered = standing.kind === "answered" ? standing.answered : undefined;
  const markTop = useFirstLine(typeScale.footnote.lineHeight, MARK);
  const bad = standing.kind === "failed" || (standing.kind === "sending" && standing.clock);
  if (words === undefined) {
    return null;
  }
  return (
    <>
      <View style={styles.standing} accessible accessibilityLabel={words} testID="request-standing">
        <View style={[styles.mark, { marginTop: markTop, backgroundColor: bad ? colors.status.dangerSubtle : colors.bg.muted }]}>
          <SymbolView name={MARKS[standing.kind]} size={10} weight="bold" tintColor={bad ? colors.status.dangerText : colors.text.secondary} />
        </View>
        <Text variant="footnote" color={bad ? "danger" : "secondary"} lineBreakStrategyIOS="push-out" style={[styles.strong, styles.flex]}>
          {unbroken(words, true)}
        </Text>
      </View>
      {answered?.what === "words" && answered.text !== undefined ? <Detail text={answered.text} plain={view.way === "in"} /> : null}
      {answered?.told === undefined ? null : (
        <View style={styles.under} testID="request-under">
          <Note tone={answered.told === "failed" ? "danger" : "tertiary"} text={toldWords(answered.told, answered.what)} />
        </View>
      )}
      {view.way === "out" && standing.kind === "withdrawn" && standing.left ? (
        <View style={styles.under} testID="request-under">
          <Note text={REQUEST_WORDS.mayHaveRead()} />
        </View>
      ) : null}
      {unsent === undefined ? null : <Unsent opened={opened} text={unsent.text} line={unsentWords(standing.kind, unsent.text !== undefined)} />}
      {/* the line above says how it ended, whoever ended it */}
      {view.way === "in" || doing.problem === "closed" ? null : <Problem {...props} act="withdraw" />}
      {view.offers.includes("withdraw") ? (
        <Lone>
          <Button
            size="card"
            variant="secondary"
            label={REQUEST_WORDS.withdraw()}
            onPress={() => onAct({ act: "withdraw" })}
            loading={doing.busy === "withdraw"}
            haptic={null}
          />
        </Lone>
      ) : null}
    </>
  );
}

/** The words of a reply that has nowhere to go any more, under a line that says so. */
function Unsent({ text, line, opened }: { text: string | undefined; line: string | undefined; opened: boolean }) {
  useEffect(() => {
    if (opened) announce(line, { shownIn: "live-region" });
  }, [line, opened]);
  return (
    <View style={styles.unsent} testID="request-unsent">
      {line === undefined ? null : (
        <View accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Note tone="secondary" text={line} />
        </View>
      )}
      {text === undefined ? null : <Detail text={text} plain />}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, borderCurve: "continuous", padding: CARD_PAD, gap: 12 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headWords: { flex: 1, minWidth: 0, gap: 2 },
  // a 44 pt target whose dots end where the card's words do
  more: { width: 44, height: 44, marginTop: -8, marginEnd: -13, alignItems: "center", justifyContent: "center" },
  foot: { gap: 12 },
  // three lines before it grows: enough to see what is being typed
  reply: { minHeight: 88, maxHeight: 200, textAlignVertical: "top" },
  times: { gap: 8 },
  timeRow: { flexDirection: "row", gap: 8 },
  timeHold: { flex: 1, minWidth: 0 },
  // as tall as the other of its row, whichever word wraps
  time: {
    flexGrow: 1,
    minHeight: 56,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: concentric(radius.card, CARD_PAD),
    borderCurve: "continuous",
    justifyContent: "center",
  },
  // the pair's width, at the end of a wide card, so the words under the buttons sit centred under them
  acts: { width: "100%", maxWidth: 2 * ACT_MAX + 8, alignSelf: "flex-end" },
  lone: { width: "100%", maxWidth: 320, alignSelf: "center" },
  strong: { fontWeight: "600" },
  flex: { flex: 1, minWidth: 0 },
  // a line that wraps keeps its mark on the first one
  standing: { flexDirection: "row", alignItems: "flex-start", gap: MARK_GAP },
  // a second line starts where the words above it do, past the mark
  under: { paddingStart: MARK + MARK_GAP },
  unsent: { gap: 8 },
  mark: { width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: "center", justifyContent: "center" },
});
