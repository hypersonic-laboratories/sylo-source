/**
 * The open update, asked by the app and not by a tab. Rule 330: the edge has no schedule, an update exists only because a connected device asked,
 * so a phone that comes back after hours must ask as it comes back, whatever screen it comes back to. It was asked only by the Feed tab while
 * that tab was in front (./live.ts), so a person who opened the app to Chat, and stayed there, never had the feed refreshed: the new edition
 * was there only after a visit to the Feed tab. Now the shell asks, with nothing of the Feed on screen: when the connection is up, as the app
 * comes to the front, as it reconnects, and again when the time the edge named for the next one has come (./edition.ts `openDue`). The edge decides whether
 * an ask is taken (its open gap is 15 minutes after a run that kept a post); the app asks and waits for the time it names.
 *
 * It asks through the same `openAsker` as the Feed tab (./memory.ts), so a visit to the Feed tab soon after asks nothing more, and the other
 * way round. A tab mounted ahead of its first visit still starts nothing itself (nav/TabScreens): the person's app opening is what asks.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useSession } from "@/session/session";
import { heardOpen, lookToOpen } from "./memory";

const NO_STORE = (): (() => void) => () => undefined;

/** Mounted once in the signed-in shell: asks the open update while the app is in use, on every screen. */
export function useOpenOnFront(): void {
  const chat = useSession((s) => s.chat);
  const account = useSession((s) => (s.credential?.kind === "session" ? s.credential.user : "dev"));
  // the connection opening is a change of what the chat says of itself: it is looked at again then
  const takes = useSyncExternalStore(chat?.subscribe ?? NO_STORE, () => chat?.takesFeed === true);
  const [front, setFront] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setFront((n) => n + 1);
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (chat === undefined || !takes) return;
    void front;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let markerWanted = chat.feed.lastAt === undefined;
    const look = () => {
      clearTimeout(timer);
      markerWanted = chat.feed.lastAt === undefined;
      const { again } = lookToOpen(chat, account, Date.now());
      if (again !== undefined) timer = setTimeout(look, Math.max(again, 250));
    };
    const off = chat.onFeed((event) => {
      // an ask that went nowhere is asked again at the next look; for an answer the next ask waits for the time the edge named, if it did
      const heard = event.kind === "feed_result" ? heardOpen(chat, account, event, Date.now()) !== undefined : false;
      // the edge's marker (when its last update began) comes just after the connection opens: only a look that had nothing to go on is made again for it
      if ((event.kind === "feed" && markerWanted) || heard) look();
    });
    look();
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [chat, account, takes, front]);
}
