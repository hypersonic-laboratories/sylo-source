/**
 * A thing up close (/things/[id]): the task's sheet (./ThingSheet), over the list, on every platform. What the page holds (./ThingPage): what it
 * is, where it stands, what happens next and everything Sylo did, then the two honest things you can do with it.
 *
 *   ◔ Watching · every 6 hours
 *   Air Canada refund                                   title.1
 *   Still processing. Air Canada promised it …          Sylo's line, body.long
 *   Sylo · 12:04 PM
 *   [ Open in Chat ]  [ Stop watching ]                 ink acts; the outline is as big and as easy
 *   Next          I’ll check again at 6 PM, then every 6 hours until it lands.
 *   Where it stands   Amount · Filed · Due by · Status (the approval card's rows)
 *   What I did    (A) 33 steps · 1 site
 *                 Today ✓ Checked the refund on aircanada.com  (A) 12:04 PM
 *                         Still processing
 *                 …     28 earlier checks, each “still processing”
 *                 Thu, Sep 24  ✓ Asked Air Canada for a refund …
 *                                          ( Get my money back for the cancelled Montreal flight. )
 *
 * - Open / Answer in Chat put the thing's draft in the composer and focus it. Nothing is sent.
 * - Stop watching (watches) and Mark done (errands) happen at once, in place, and a Toast offers Undo
 *   for 6 s (30 s with VoiceOver). Going back, the list already shows it as a receipt. There is no
 *   "Delete": nothing here can't be put back.
 * - That change moves as the list's does (motion.ts): the state line swaps in place, the
 *   button and "Next" leave first, the sections below settle into the gap, and your own step lands
 *   on the record; Undo plays it back.
 * - Money is never decided here; Lisbon's yes is the slide in Chat.
 * - It closes by the grabber, a drag down, a tap outside, Escape or Close (ui/DetailSheet): the list is beneath it, so nothing is lost; a link
 *   that arrived alone puts the list in its place first.
 *
 * - What it shows and offers comes from the screen's source (./shape.ts): the designed page above is the sample
 *   build's; a signed-in build's thing is one of your Sylo's background runs, and its page is its state, its
 *   label, the chat it belongs to with "Open chat", and Reply to it and Stop while it is going (ThingPage).
 *
 * Dev (headless): /things/<id> · ?state=needs|done (loads that set first) | loading (the list's first
 * read on its way: the page's bones; `autoplay=read` lands it) · ?autoplay=1 (runs the secondary
 * action, then Undo) · ?rm=1.
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { setA11yOverride } from "@/design";
import { TaskDetail } from "@/features/background/TaskDetail";
import { useLanguageUpdates } from "@/i18n/Provider";

import { detailPage } from "./detail-route";
import { runRemindersDev, runThingDev, runTodosDev } from "./dev";
import { standInRuns } from "./dev-runs";
import { isRun } from "./run-link";
import { useThingsSource } from "./source";
import { ThingSheet } from "./ThingSheet";
import { setDevClock } from "./time";
import { useNow } from "./useNow";

export function ThingDetail() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{
    id: string;
    state?: string;
    autoplay?: string;
    rm?: string;
    at?: string;
    y?: string;
    runs?: string;
    facts?: string;
    todos?: string;
    see?: string;
    reminders?: string;
  }>();
  // dev: pin the clock before the first read (`?at=9:41` matches the simulator's frozen status bar)
  useState(() => setDevClock(params.at));
  const now = useNow();
  const source = useThingsSource();
  const thing = source.things.find((t) => t.id === params.id);
  // the list's first read (the source's; dev: `?state=loading`): its bones, never "isn't here" before it lands
  const [devLoading, setDevLoading] = useState(() => __DEV__ && params.state === "loading");
  const loading = source.loading || devLoading;

  // dev: load a sample set, force Reduce Motion, run the autoplay script (./dev.ts)
  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    standInRuns(params.runs);
    const stopThing = runThingDev(params, () => setDevLoading(false));
    const stopTodos = runTodosDev(params);
    runRemindersDev(params);
    return () => {
      stopThing?.();
      stopTodos?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a run (or a task from before this device connected, which no list holds) is a task: it opens the one task detail, as it does from everywhere;
  // a to-do keeps its own page
  // a reminder's link is its own: one cancelled on this page, or one that fired, closes the sheet instead of going to the task page's "can't find"
  if (detailPage(params.id, { run: isRun(params.id), found: thing !== undefined, loading, listed: source.things.length }) === "task")
    return <TaskDetail id={params.id} fallback="/things" />;
  // nothing listed and the list can't be read: whether this thing is still there isn't known, so the sheet says what the list says
  const unread = !thing && !loading && source.things.length === 0 ? source.unavailable : null;
  return <ThingSheet thing={thing} source={source} now={now} loading={loading} words={unread ?? t`This task isn’t here anymore.`} />;
}
