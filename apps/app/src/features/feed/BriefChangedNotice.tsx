/**
 * The note over the app when the feed's brief changed under the person: your Sylo changed it in a turn of the chat, or another device did. It is
 * drawn here from the brief the app holds, not from anything the model wrote, so a change the person was not told of in the reply is still shown.
 * "Your feed now covers: ...", with Undo, which sends the words it replaced as the person's own (`feed_brief_set`, no turn). Two changes close together
 * are one note whose Undo goes back to the brief from before the first. Undo puts the brief's words back; what the feed had learned of the topics the
 * change left out is relearned. The note is for as long as the app is open: a change made while it was shut is not told on the next open.
 *
 * Dev (__DEV__): `?briefnotice=1` on any address shows a sample, for headless screenshots.
 */

import { t } from "@lingui/core/macro";
import { useGlobalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { KeyboardEvents } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { newId } from "@/core/platform/random";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Toast } from "@/ui/Toast";
import { type BriefChange, briefSentHere, lastBriefSentHere, noticeAfter, noticeBottom, noticeWords } from "./brief-notice";

/** What the note says when Undo could not put the words back: the Feed screen is where the brief is changed by hand. */
export const UNDO_FAILED = () => t`Couldn't undo. Change it on the Feed screen.`;

const SAMPLE: BriefChange = { words: noticeWords("More Formula 1, less crypto, and news from Lisbon"), before: "Football" };

export function BriefChangedNotice() {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const chat = useSession((s) => s.chat);
  const { briefnotice: dev } = useGlobalSearchParams<{ briefnotice?: string }>();
  const [change, setChange] = useState<BriefChange | null>(null);
  // a quiet word instead of the note, when Undo was not taken
  const [failed, setFailed] = useState(false);
  // the address is read once the router has it, which is after the first render
  useEffect(() => {
    if (__DEV__ && dev === "1") setChange(SAMPLE);
  }, [dev]);
  const seen = useRef<string | undefined>(undefined);
  // the note showing, for the listener below, which is not set again by each change
  const shown = useRef<BriefChange | null>(null);
  shown.current = change;
  // the op of the Undo in flight
  const undoing = useRef<string | undefined>(undefined);
  // the keyboard's height while it is up
  const [keyboard, setKeyboard] = useState(0);
  useEffect(() => {
    const subs = [
      KeyboardEvents.addListener("keyboardDidShow", (e) => setKeyboard(e.height)),
      KeyboardEvents.addListener("keyboardDidHide", () => setKeyboard(0)),
    ];
    return () => {
      for (const sub of subs) sub.remove();
    };
  }, []);

  useEffect(() => {
    if (chat === undefined) {
      seen.current = undefined;
      return;
    }
    seen.current = chat.feed.brief?.text;
    return chat.onFeed((event) => {
      if (event.kind === "feed_result" && event.opId === undoing.current) {
        undoing.current = undefined;
        if (event.outcome !== "done") setFailed(true);
        return;
      }
      if (event.kind !== "feed") return;
      const now = chat.feed.brief?.text;
      const next = noticeAfter(shown.current, { seen: seen.current, own: lastBriefSentHere() }, now);
      seen.current = now;
      if (next !== shown.current) {
        shown.current = next;
        setFailed(false);
        setChange(next);
      }
    });
  }, [chat]);

  const undo = useCallback(() => {
    if (change === null) return;
    setChange(null);
    if (chat === undefined || !chat.takesFeed) {
      setFailed(true);
      return;
    }
    const id = newId();
    undoing.current = id;
    briefSentHere(change.before);
    chat.setFeedBrief(id, change.before);
  }, [chat, change]);

  // above the tab bar and the composer, and above the keyboard while it is up: the toast is drawn under it otherwise, with Undo out of reach
  const bottom = noticeBottom(insets.bottom, keyboard);
  return (
    <Toast
      message={change?.words ?? (failed ? UNDO_FAILED() : null)}
      {...(change === null ? {} : { action: { label: t`Undo`, onPress: undo } })}
      onDone={() => {
        setChange(null);
        setFailed(false);
      }}
      bottom={bottom}
      symbol="arrow.uturn.backward.circle"
      life={__DEV__ && dev === "1" ? 600_000 : undefined}
    />
  );
}
