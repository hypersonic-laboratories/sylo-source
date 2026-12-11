/**
 * A browser task's detail, up close: its live browser in a frame the box screen's shape under the title, then Watch (the full view) and Take control.
 *
 *   ╭──────────╮
 *   │ the page │   the same live picture the chat card has (features/chat/browser/live), the box's screen, whole
 *   │          │
 *   ╰──────────╯
 *   [ Watch ] [ Take control ]
 *
 * - Live only while the detail is on screen, the app in front and the task running or waiting: the view closes with the screen
 *   (`useLiveView`). The box shows one window at a time, the front one, so a detail opened beside another task's open view moves it; until the
 *   first frame plays the frame shows the task's last still when there is one (taskThumbs.ts), "Connecting to the browser…" otherwise.
 * - A task waiting on the person's hand offers Take control in the sheet's foot (footer.ts), so here it is Watch alone.
 * - A task that is over has no live view and no Watch: its last still when there is one, else nothing.
 * - A browser that logged in through a phone and meets a Sylo that cannot show it says so, and offers neither button (the full view's rule).
 * Every word is the app's own; nothing of a page is read.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { holderOfHold } from "@/core/browser/holder";
import { requestStill } from "@/core/browser/stills";
import { waitingForBrowser } from "@/core/browser/tasks";
import { radius, useScreenFocused, useTheme } from "@/design";
import { LiveMark } from "@/features/chat/browser/live/LiveMark";
import { LiveStage } from "@/features/chat/browser/live/LiveStage";
import { handBackFor } from "@/features/chat/browser/live/live";
import { cannotWatchChat, useLiveView } from "@/features/chat/browser/live/use-live";
import { useBrowserTask } from "@/features/chat/browser/live/use-task";
import { HANDS_TAKE_LABEL, HANDS_WATCH_LABEL, handsWaitText, holdOf, needsYouText } from "@/features/chat/browser/live/waiting";
import { splitUrl } from "@/features/chat/browser/pages";
import { wheelAsks } from "@/features/chat/browser/session";
import type { AssistantItem } from "@/features/chat/store";
import { StillImage, useStill } from "@/features/sylo/StillImage";
import { useRunStill, useStillAsking } from "@/features/sylo/taskStills";
import { useThumbsWatch } from "@/features/sylo/useThumbsWatch";
import { useHosts } from "@/features/yourmac/live";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Button, LetterDisc, Text } from "@/ui";
import { asksStills, frameSize, playsLive, previewRun, previewShape, waitsForBrowser, waitsForPerson, watchTap } from "./browser-preview";
import { openLastLabel, previewLabel, previewPlace, watchHint } from "./preview-place";
import type { Task } from "./task";

export function BrowserPreview({
  task,
  turn,
  name,
  onWatch,
  onTake,
  onOpenLast,
  leaving = false,
}: {
  task: Task;
  /**
   * The chat row of the task, which carries its browser (features/chat/browser/live/items.ts). Absent for a task that is no row of this chat (one that
   * ended while the app was away, or began elsewhere): then the frame holds the task's last still, drawn straight from its run, and no live view.
   */
  turn?: AssistantItem;
  name: string;
  /** Opens the full view; absent where the host cannot. */
  onWatch?: () => void;
  /** Opens the full view holding the browser; `switching`: the person's hands are full on this screen, so it hands the other task back first (the button says so). */
  onTake?: (switching: boolean) => void;
  /** Opens the last page full screen: the picture of a task that is over is its button. */
  onOpenLast?: () => void;
  /** The sheet is on its way out (Watch or Take control was pressed): the live picture goes at once, for its still, so no video floats over the list under. */
  leaving?: boolean;
}) {
  useLanguageUpdates();
  const b = turn?.browser;
  const { colors } = useTheme();
  const focused = useScreenFocused();
  const run = previewRun({ turnRun: b?.run, taskId: task.id, browser: task.browser === true });
  // the box's still of the page: the frame's instant fill while the view connects, and the whole picture of a task that is over (its last still
  // is sent to a connection that has stills on, so a closed browser's detail asks too)
  useThumbsWatch(asksStills(run));
  const { uri: still } = useStill(run, task.live);
  // the host the page still was taken on: the site of a task the chat holds no row of, which is all that is left to say where it was
  const held = useRunStill(run);
  // a task the chat holds no row of says where it was only by its page still's host, which a small picture held does not give: asked for either way
  const rowless = b === undefined && !task.live;
  useEffect(() => {
    if (rowless && run !== undefined) requestStill(run);
  }, [rowless, run]);
  const companion = cannotWatchChat();
  // a task that has just ended (Stop) has its last page on its way: the frame holds its place, with the site's mark, rather than leaving a gap that fills a few seconds on
  const asking = useStillAsking(run);
  const seen = useBrowserTask(run);
  const { handoff, signin } = wheelAsks(turn);
  const queued = waitsForBrowser(task, !!handoff || !!signin, !!b?.control);
  const shape = previewShape({
    live: task.live,
    closed: b === undefined || !!b.closedAt,
    companion,
    hand: task.hand === true,
    hasStill: still !== undefined || (!task.live && asking),
    // (the exact test: `queued` below also reads a question or an approval, and that task has its browser)
    noBrowser: waitingForBrowser(seen),
  });
  const plays = playsLive(shape, { focused, leaving });
  const view = useLiveView(run, plays.view, "deliberate", queued);
  // who holds it, from this screen's side (live/waiting.ts `holdOf`): "Take control again" is only for a hold no screen is known to drive, never for one another screen holds
  const hold = holdOf(view.state, holderOfHold(b?.control ?? seen?.control));
  // the task in the person's hands on this screen that this one waits behind, named in the words of that wait
  const otherTitle = useBrowserTask(view.state.blockedRun)?.title;
  // the person's hands are full on this screen: Take control hands the other task back first, and says so
  const handsFull = view.state.blockedBy === "hands";
  // where the task runs, named for a screen reader: a task in the person's own Chrome is that Chrome ("Chrome on Mac"), never Sylo's own browser
  const hosts = useHosts();
  const grants = useSession((st) => st.sealedView);
  const ownHost = b?.hostId ?? seen?.hostId;
  const place = previewPlace(
    name,
    ownHost,
    view.state.sealedTo ?? (ownHost === undefined ? undefined : (grants?.computer(ownHost)?.label ?? hosts.find((host) => host.hostId === ownHost)?.label)),
    b?.place ?? seen?.place,
  );
  const [boxW, setBoxW] = useState(0);
  // real video frames are on screen: the "Live" marker above the frame (never over the page, a still has none)
  const [playing, setPlaying] = useState(false);
  const { height: windowH } = useWindowDimensions();
  if (run === undefined) return null;
  // with the person's hands full on this screen, Watch hands that task back and plays this one: one tap, where the full view would only ask, and then the full view opens as Watch does (`watchTap`)
  const watchPress = watchTap({ handsFull, handBack: () => handBackFor(run, false), open: onWatch });
  const domain = b === undefined ? (held === undefined || held === "none" ? "" : held.host) : splitUrl(b.session.url).domain;
  const { width, crop } = frameSize({ windowH, boxW, asked: task.question !== undefined });
  const label = previewLabel(place, domain);
  return (
    <View style={styles.wrap} onLayout={(e) => setBoxW(e.nativeEvent.layout.width)} testID="browser-preview">
      {shape.frame === "live" ? (
        // the marker's row is always there while the frame is, so the frame doesn't move when the picture starts to play
        <View style={[styles.liveRow, { width }]}>{playing ? <LiveMark ink={colors.text.secondary} fill={colors.bg.sunken} /> : null}</View>
      ) : null}
      {shape.frame === "none" ? null : (
        <Pressable
          disabled={onOpenLast === undefined || shape.frame !== "still" || still === undefined}
          accessible={onOpenLast !== undefined && shape.frame === "still" && still !== undefined}
          onPress={onOpenLast}
          accessibilityRole={onOpenLast !== undefined && shape.frame === "still" && still !== undefined ? "button" : undefined}
          accessibilityLabel={onOpenLast !== undefined && shape.frame === "still" && still !== undefined ? openLastLabel(place, domain) : undefined}
          testID="browser-last-page"
          style={[styles.frame, { width, height: crop, borderColor: colors.border.default, backgroundColor: colors.bg.sunken }]}
        >
          {plays.frame ? (
            <LiveStage
              state={view.state}
              width={width - FRAME_RIM * 2}
              crop={crop - FRAME_RIM * 2}
              fit="width"
              label={label}
              still={still}
              kept={view.kept}
              mark={<SiteMark site={domain} />}
              onWatch={view.watch}
              onSwitch={run === undefined ? undefined : (take) => handBackFor(run, take)}
              otherTitle={otherTitle}
              reasonBelow
              queued={queued}
              needsYou={waitsForPerson(task, !!b?.control) ? needsYouText(name) : undefined}
              onLive={setPlaying}
            />
          ) : (
            <>
              {/* under the picture, so a still that does not draw leaves the site, not a blank frame */}
              <View style={styles.markUnder}>
                <SiteMark site={domain} />
              </View>
              {still ? <StillImage uri={still} label={label} /> : null}
            </>
          )}
        </Pressable>
      )}
      {handsFull && shape.frame === "live" ? (
        <Text variant="subheadline" color="secondary" align="center" testID="browser-hands-why">
          {handsWaitText(otherTitle)}
        </Text>
      ) : null}
      {shape.note === "companion" ? (
        <Text variant="subheadline" color="secondary" align="center">
          <Trans>Watch it from your phone.</Trans>
        </Text>
      ) : null}
      {shape.watch && watchPress ? (
        <View style={styles.buttons}>
          <View style={styles.button}>
            <Button
              variant="secondary"
              size="card"
              label={handsFull ? HANDS_WATCH_LABEL() : t`Watch`}
              onPress={watchPress}
              haptic={null}
              testID="browser-watch"
              accessibilityHint={handsFull ? handsWaitText(otherTitle) : watchHint(place)}
            />
          </View>
          {shape.take && onTake ? (
            <View style={styles.button}>
              <Button
                variant="secondary"
                size="card"
                label={handsFull ? HANDS_TAKE_LABEL() : hold === "lost" ? t`Take control again` : t`Take control`}
                // with the person's hands full on this screen, the stage above says that taking this one hands that one back first: the full view does it on arrival
                onPress={() => onTake(handsFull)}
                haptic="heavy"
                testID="browser-take"
                accessibilityHint={t`${name} waits while you use the page`}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * What stands in the frame where the page's picture is not (yet): the site's letter on its disc and its name, or a globe for a browser on a blank
 * tab, as a task's tile does (features/sylo/TaskTile.tsx). Drawn here, so the phone never fetches a favicon.
 */
function SiteMark({ site }: { site: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.mark}>
      {site ? (
        <LetterDisc domain={site} size={32} />
      ) : (
        <SymbolView name={{ ios: "globe", android: "public", web: "public" }} size={24} weight="regular" tintColor={colors.text.tertiary} />
      )}
      {site ? (
        <Text variant="caption" color="tertiary" numberOfLines={1}>
          {site}
        </Text>
      ) : null}
    </View>
  );
}

/** The frame's rim, in pt. */
const FRAME_RIM = 1;

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: 12 },
  liveRow: { minHeight: 22, marginBottom: -4, flexDirection: "row", alignItems: "center", justifyContent: "flex-start" },
  frame: { overflow: "hidden", borderRadius: radius.card, borderWidth: FRAME_RIM, borderCurve: "continuous" },
  mark: { alignItems: "center", gap: 8, paddingHorizontal: 8 },
  markUnder: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  buttons: { flexDirection: "row", gap: 10, alignSelf: "stretch" },
  button: { flex: 1 },
});
