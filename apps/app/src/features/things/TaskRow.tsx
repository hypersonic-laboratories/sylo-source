/**
 * TaskRow: one task in the list, whoever does it, a flat row on the canvas (not a card). Every task in the Tasks tab, a
 * to-do you tick and a run Sylo is on, is this one row, with the same padding and the same columns, so a glance down the left edge reads the
 * whole list:
 *
 *   ▢  📧  Connect your email                  ⋯    a to-do: its box, its emoji, its title (the bigger voice) and More options
 *          So I can keep track of bills, plans …     and what it is, under the title (the quieter voice: smaller, dimmer)
 *   ◠  🗂️  Dinner for 4, Friday                ⋯    Sylo's: a ring with an arc of blue, the emoji, the title,
 *          Casa Lume and Bar Alto both have a …      Sylo's latest under it
 *          ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬                     and a thin bar only when it is running
 *   ◉  🗂️  Lisbon, Oct 12–15  ( Needs your OK ) ⋯   waiting on you: a blue dot, and the words
 *   ■✓ 🗂️  Parking permit renewed              ⋯    done: the filled check a ticked box has, whoever did it; a done to-do's title is struck through
 *
 * The mark and the row are two controls on a to-do (the box ticks it, the row opens its page where its one button is, or, for a task whose work
 * is one button, does that work at once); on a run the mark is only a picture. The "..." is the same on every row (./more-items.ts says what
 * it offers a to-do, a task Sylo is on and one that ended). One element for VoiceOver: title, state, the line, the small print in words, and
 * the row's actions. Press: .98 (row > 200 pt).
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { typeScale, useTheme } from "@/design";
import { unbroken, useFirstLine } from "@/features/chat/cards/parts";
import { ConnectWatch } from "@/features/onboarding/connect/use-connectors";
import { useRequestDrawn } from "@/features/people/requests/RequestInTasks";
import { StillImage, useStill } from "@/features/sylo/StillImage";
import { useThumbsWatch } from "@/features/sylo/useThumbsWatch";
import { useLanguageUpdates } from "@/i18n/Provider";
import { LetterDisc, PressableScale, Text } from "@/ui";
import { useHubAppName } from "./app-name";
import { barOf } from "./bar";
import { Checkbox } from "./Checkbox";
import { derive, needsWords, spokenThing, stateWords } from "./derive";
import { emojiOf } from "./emoji";
import { TASK_LINE, TASK_TITLE } from "./look";
import { ProgressBar } from "./ProgressBar";
import { usePressFrom } from "./press-from";
import { BODY_PAD, EMOJI_COL, EMOJI_GAP, MARK_COL, MARK_GAP } from "./row-layout";
import { thingTitle } from "./run-title";
import { StrikeTitle } from "./StrikeTitle";
import type { ThingAct, ThingsSource } from "./shape";
import { buttonOwner } from "./starter-press";
import { opensConnect, opensDirect } from "./starter-targets";
import { TaskMore } from "./TaskMenu";
import { ThingMark } from "./ThingMark";
import { todoLine } from "./todo-model";
import { isClosed, type Thing } from "./types";
import { fromWords } from "./work-from";

/** The title's size, for reading where its lines are (./strike-lines.ts). */
const STRIKE_TYPE = { fontSize: TASK_TITLE.fontSize ?? 17, lineHeight: TASK_TITLE.lineHeight ?? 22 };

export type TaskRowProps = {
  thing: Thing;
  now: number;
  source: ThingsSource;
  onOpen: () => void;
  /** Where the row can move to, for a screen reader's own menu (the drag sends the same order). */
  moves?: { up?: () => void; down?: () => void };
  /**
   * The row without its task's emoji: a task with no page still to wear (and no site's letter) has a quiet tile in its column instead. The Background
   * tasks sheet is one, since it hangs under the chat's header, which carries no emoji and nor do the titles it lists.
   */
  plain?: true;
};

/** A task's acts for a screen reader's own menu on its row: its chat, then what its page offers. One on its way isn't offered again. */
export function rowActs(source: ThingsSource, thing: Thing): ThingAct[] {
  const open = source.openChat(thing);
  return [...(open ? [open] : []), ...source.acts(thing)].filter((act) => !act.busy);
}

export function TaskRow({ thing, now, source, onOpen, moves, plain }: TaskRowProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const here = usePressFrom();
  const todo = thing.todo && source.todo ? source.todo : null;
  const done = thing.state === "done";
  const closed = isClosed(thing.state);
  // the mark sits level with the title's first line at every text size
  const markTop = useFirstLine(TASK_TITLE.lineHeight ?? 24, MARK_COL) + BODY_PAD;
  // a browser task wears the last still of its page where the emoji is, when the box sent one (core/browser/thumbs.ts); decorative
  const browser = !todo && thing.browser === true;
  useThumbsWatch(browser);
  // a browser task that has no site of its own names the one its page still was taken on, so the row says where its picture is of
  const still = useStill(browser ? thing.id : undefined, !closed, undefined, browser && !thing.site);
  const site = thing.site ?? (browser ? still.host : undefined);
  const derived = todo ? null : derive(thing, now);
  const state = todo ? (done ? t`Done` : t`To do`) : stateWords(thing, now, source.words.on);
  // a to-do says what it is; a run says Sylo's latest, else its small print, and never hides which chat it is in: the chat follows it. The line is joined as
  // given (only a closing full stop gives way to the " · "), never edited: a cut made here, or a "…" taken off with words put after it, is one the clamp can't see
  const said = todo
    ? todoLine(thing)
    : thing.line && thing.chat && derived?.meta
      ? `${thing.line.replace(/\.$/, "")} · ${derived.meta}`
      : thing.line || derived?.meta || "";
  // a running browser task's line says "On <site>"; a finished one says the same first, so its row names the page its picture is of
  const where = browser && site && (closed || !thing.site) ? [t`On ${site}`, said].filter(Boolean).join(" · ") : said;
  // where it came from has a line of its own under Sylo's: joined to the end of it, a long line's clamp would cut it first
  const hubName = useHubAppName(thing.source?.app);
  const from = fromWords(thing, hubName);
  const button = todo ? (buttonOwner(thing)?.todo?.cta ?? null) : null;
  // the Emergency Kit is a thing to do, and a page that only says "Save" is a tap too many
  const direct = todo ? opensDirect(thing) : false;
  const press = todo && direct ? () => todo.press(thing, { path: here.path, dialog: here.dialog, docked: here.docked, row: true }) : onOpen;
  const acts = todo ? [] : rowActs(source, thing);
  const bar = todo
    ? null
    : barOf(thing.state === "on" && thing.queued !== true ? "running" : thing.state === "needs" || thing.queued === true ? "waiting" : "over", thing.progress);
  // made from a contact's card: whose request it is, and what they wrote under it in quotes, both read from the card
  const request = useRequestDrawn(thing);
  const title = request?.title ?? thingTitle(thing);
  const spoken =
    todo || !derived || request !== undefined
      ? [title, request?.words, state, where, from].filter(Boolean).join(". ")
      : [spokenThing(thing, state, derived.metaSpoken), from].filter(Boolean).join(". ");
  return (
    <View style={styles.row}>
      {todo && opensConnect(thing) ? <ConnectWatch /> : null}
      {todo ? (
        <Checkbox id={thing.id} checked={done} onToggle={() => todo.tick(thing, !done)} label={title} top={markTop} />
      ) : (
        <View style={[styles.mark, { paddingTop: markTop }]}>
          <ThingMark state={thing.state} dial={derived?.dial} quiet />
        </View>
      )}
      <PressableScale
        onPress={press}
        pressScale="pressLarge"
        accessibilityLabel={spoken}
        accessibilityHint={t`Opens it`}
        accessibilityActions={[
          { name: "activate" },
          ...(todo ? [{ name: "tick", label: done ? t`Mark not done` : t`Mark done` }] : []),
          ...(button && !done ? [{ name: "button", label: button.label }] : []),
          ...acts.map((act) => ({ name: act.id, label: act.label })),
          ...(moves?.up ? [{ name: "moveUp", label: t`Move up` }] : []),
          ...(moves?.down ? [{ name: "moveDown", label: t`Move down` }] : []),
        ]}
        onAccessibilityAction={(e) => {
          const name = e.nativeEvent.actionName;
          if (name === "tick" && todo) todo.tick(thing, !done);
          else if (name === "button" && todo) todo.press(thing, here);
          else if (name === "moveUp") moves?.up?.();
          else if (name === "moveDown") moves?.down?.();
          else acts.find((act) => act.id === name)?.run() ?? press();
        }}
        containerStyle={styles.bodyHit}
        style={styles.body}
      >
        <View style={[styles.emoji, { paddingTop: BODY_PAD }]} accessible={false} importantForAccessibility="no-hide-descendants">
          {still.uri ? (
            <View style={[styles.still, { backgroundColor: colors.bg.sunken }]}>
              <StillImage uri={still.uri} stale={still.stale} />
            </View>
          ) : browser && site ? (
            <View style={[styles.still, styles.letter, { backgroundColor: colors.bg.sunken }]}>
              <LetterDisc domain={site} size={22} />
            </View>
          ) : plain === true ? (
            <View style={[styles.still, { backgroundColor: colors.bg.sunken, opacity: closed ? 0.55 : 1 }]} />
          ) : (
            <Text style={[styles.emojiText, { opacity: closed ? 0.55 : 1 }]}>{emojiOf(thing)}</Text>
          )}
        </View>
        <View style={styles.words}>
          <View style={styles.head}>
            {todo ? (
              // a to-do is struck through once it is done, and the strike draws in when it is ticked here (./StrikeTitle.tsx)
              <StrikeTitle done={done} type={STRIKE_TYPE}>
                {({ color, ...reads }) => (
                  <Text variant="headline" color={color} style={TASK_TITLE} numberOfLines={2} lineBreakStrategyIOS="push-out" wholeWords {...reads}>
                    {unbroken(title)}
                  </Text>
                )}
              </StrikeTitle>
            ) : (
              <Text
                variant="headline"
                color={closed ? "secondary" : "primary"}
                style={[TASK_TITLE, styles.title]}
                numberOfLines={2}
                lineBreakStrategyIOS="push-out"
                wholeWords
              >
                {unbroken(title)}
              </Text>
            )}
            {thing.state === "needs" ? (
              <View style={[styles.needs, { backgroundColor: colors.accent.subtle }]}>
                <Text variant="footnote" color="accent" style={styles.needsText}>
                  {needsWords(thing)}
                </Text>
              </View>
            ) : null}
          </View>
          {request?.words ? (
            <Text variant="subheadline" color="secondary" style={TASK_LINE} numberOfLines={2} lineBreakStrategyIOS="push-out">
              {unbroken(request.words, true)}
            </Text>
          ) : null}
          {where ? (
            <Text variant="subheadline" color="tertiary" style={TASK_LINE} numberOfLines={2} lineBreakStrategyIOS="push-out">
              {unbroken(where, true)}
            </Text>
          ) : null}
          {from ? (
            <Text variant="footnote" color="tertiary" numberOfLines={1}>
              {from}
            </Text>
          ) : null}
          {bar === null || bar.kind === "none" ? null : <ProgressBar percent={bar.kind === "percent" ? bar.percent : undefined} />}
        </View>
      </PressableScale>
      <View style={[styles.more, { paddingTop: Math.max(0, BODY_PAD - 4) }]}>
        {todo ? <TaskMore thing={thing} todo={todo} /> : <TaskMore thing={thing} acts={acts} chat={source.openChat(thing)} open={onOpen} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", paddingVertical: 8 },
  // the mark and the gap after it are one 44 pt column
  mark: { width: MARK_COL + MARK_GAP, minHeight: 44 },
  bodyHit: { flex: 1, minWidth: 0 },
  body: { flexDirection: "row", gap: EMOJI_GAP, paddingVertical: BODY_PAD },
  emoji: { width: EMOJI_COL, alignItems: "center" },
  emojiText: { fontSize: typeScale["title.1"].fontSize, lineHeight: 26 },
  // the page's still in the emoji's column: a small portrait, cropped from the page's top
  still: { width: EMOJI_COL, height: 40, borderRadius: 7, overflow: "hidden" },
  letter: { alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0, gap: 3 },
  // the title takes the line it needs, filling it to the edge (no last-two-words binding: it broke a two-line title at half the row), and the "Needs you" chip goes under it when they don't fit side by side
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6, rowGap: 4 },
  title: { flexShrink: 1, minWidth: 0 },
  needs: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, alignSelf: "center" },
  needsText: { fontWeight: "600" },
  more: { alignSelf: "flex-start" },
});
