/**
 * The celebration's host: mounted once at the root (app/_layout.tsx), above every screen, the call dock and the deletion notice. It watches
 * the gate (./gate, with the facts from ./use-gate-facts) and the queue (./store), and when both say so, plays the next card
 * (./Celebration); the next waits 400 ms after the last one goes, and a burst waits out the cooldown and the daily cap (./pacing, kept on the device).
 * A card begun plays to its end; the gate is only asked before one.
 *
 * It follows the sticker book this build reads (./follow over ../source's `thisBuildsStickers`, the one follower): earned-and-unseen
 * stickers are queued, the book's `introduced` is the store's, and a kept card is told back to the source it came from (the live one
 * sends `stickers_seen`). It tells the store whether onboarding is still going: until it ends, quiet ones wait for the introduction; past
 * it, someone not yet introduced meets the book as one summary card. In a dev build the pretend book feeds it too (the guide's `&intro=1`,
 * `/sylo?section=stickers&state=new`), and so do the triggers in ./dev (`?sticker=link-gmail`, `?stickers=3`, `?stickers=quiet`, `&first=1`, `&rm=1`, on any route); on the web,
 * `window.__syloStickers` reads the gate, the queue and the target a kept sticker would fly to now, and `play(id)` /
 * `play(undefined, "3")` queues as the params do (headless checks).
 */
import { useGlobalSearchParams } from "expo-router";
import { Component, type ReactNode, useEffect, useRef } from "react";
import { Platform } from "react-native";

import { MOCK } from "@/api/config";
import { reportError } from "@/core/errors/reporting";
import { ms, setA11yOverride } from "@/design";
import { useOnboarding, useOnboardingOver } from "@/state/onboarding";
import { kv } from "@/state/storage";

import { thisBuildsStickers } from "../source";
import { Celebration } from "./Celebration";
import { CelebrationNote } from "./CelebrationNote";
import { devStickers } from "./dev";
import { followStickers } from "./follow";
import { celebrationGate, coversAsk } from "./gate";
import { SEQUENCE } from "./sequence";
import {
  bindPacing,
  celebrate,
  finishShowing,
  paceWait,
  resetPacing,
  setIntroduced,
  setOnboarding,
  showNext,
  useCelebration,
  waitBeforeNext,
  yieldShowing,
} from "./store";
import { currentTarget } from "./targets";
import { useGateFacts } from "./use-gate-facts";

/** The device's pacing record (a time and a count only), in its storage; storage that throws leaves the pacing to this session. */
const PACING_STORAGE = {
  read: () => {
    try {
      return kv.getString(PACING_KEY) ?? null;
    } catch {
      return null;
    }
  },
  write: (value: string) => {
    try {
      kv.set(PACING_KEY, value);
    } catch {
      // kept for this session only
    }
  },
};
const PACING_KEY = "sylo.stickers.pacing";

export function CelebrationHost() {
  const facts = useGateFacts();
  const open = celebrationGate(facts) === "open";
  const openRef = useRef(open);
  openRef.current = open;
  const factsRef = useRef(facts);
  factsRef.current = facts;
  const showing = useCelebration((s) => s.showing);
  const waiting = useCelebration((s) => s.queue.waiting.length + s.queue.quiet.length > 0);
  const queuedAt = useCelebration((s) => s.queuedAt);
  const pacing = useCelebration((s) => s.pacing);
  const introduced = useCelebration((s) => s.introduced);
  const walking = useCelebration((s) => s.onboarding);
  // a card begun plays to its end, except over a question waiting on the person: it steps aside and plays again once it is answered
  const asking = coversAsk(facts.holds);
  useEffect(() => {
    if (asking) yieldShowing();
  }, [asking, showing]);
  useDevTriggers();
  // before the book is followed: the first card is only ever timed after the record has loaded
  useEffect(() => bindPacing(PACING_STORAGE), []);
  useEffect(() => followStickers(thisBuildsStickers), []);
  // onboarding still going: the device's record says so in the sample-data build; signed in, the walk does (the record follows it)
  const onboarded = useOnboarding((s) => s.onboarded);
  const over = useOnboardingOver();
  const onboarding = !(onboarded || (!MOCK && over));
  useEffect(() => setOnboarding(onboarding), [onboarding]);
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== "web" || typeof window === "undefined") return;
    (window as unknown as { __syloStickers?: unknown }).__syloStickers = {
      gate: () => celebrationGate(factsRef.current),
      state: () => useCelebration.getState(),
      target: () => currentTarget()?.name ?? null,
      play: (sticker?: string, stickers?: string) => celebrate(devStickers(sticker, stickers, Date.now()), { again: true }),
      resetPacing,
    };
  }, []);

  // the next card: once the gate has stayed open a gap's length (after the last card, or after whatever closed it settled), stickers
  // have stopped arriving for a moment (a ladder's rungs a few seconds apart are one card) and the burst's cooldown has run out
  useEffect(() => {
    if (!open || showing || !waiting) return;
    const now = Date.now();
    const paced = paceWait(now);
    if (paced === null) return;
    const timer = setTimeout(
      () => {
        if (openRef.current && paceWait(Date.now()) === 0) showNext();
      },
      Math.max(waitBeforeNext(queuedAt, now, ms(SEQUENCE.gap)), paced),
    );
    return () => clearTimeout(timer);
  }, [open, showing, waiting, queuedAt, pacing, introduced, walking]);

  return showing ? (
    <CardBoundary key={showing.key}>
      {showing.presentation === "note" ? <CelebrationNote card={showing} onDone={finishShowing} /> : <Celebration card={showing} onDone={finishShowing} />}
    </CardBoundary>
  ) : null;
}

/**
 * A card that throws while it renders is reported and let go (the queue moves on, the cover lifts), so a sticker can never take the
 * screen under it down to the root's "Something went wrong". It catches JS only; nothing in React can catch a native crash.
 */
class CardBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    reportError(error, "app.render");
    finishShowing();
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function useDevTriggers() {
  const params = useGlobalSearchParams<{ sticker?: string; stickers?: string; first?: string; rm?: string; pace?: string }>();
  useEffect(() => {
    if (!__DEV__) return;
    if (params.pace === "0") resetPacing();
    if (params.first === "1") setIntroduced(false);
    const items = devStickers(params.sticker, params.stickers, Date.now());
    if (items.length > 0) celebrate(items, { again: true });
  }, [params.sticker, params.stickers, params.first, params.pace]);
  useEffect(() => {
    if (!__DEV__ || params.rm === undefined) return;
    setA11yOverride({ reduceMotion: params.rm === "1" ? true : params.rm === "0" ? false : null });
  }, [params.rm]);
}
