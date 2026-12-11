/**
 * The banner's host: mounted once at the root (app/_layout.tsx) beside the celebration's, above every screen. It reads where the person is,
 * feeds the banner store from the run book (./watch-runs), and when the arbiter (./arbiter) says the top of the screen is free, drops the next
 * banner (ui/Banner) from the top. While a banner is queued, on screen, or went less than 600 ms ago, it holds the sticker celebration (the
 * "banner" hold), so the banner goes first and the card follows after it, never over it.
 *
 * Dev triggers on any route of a dev build: `?banner=Compare phone plans` queues one for that title (`&banners=3` three, which collapse),
 * and on the web `window.__syloBanner` has `offer(title)`, `state()` and `reset()` (headless checks).
 */
import { type Href, useGlobalSearchParams, usePathname, useRouter } from "expo-router";
import { useEffect, useLayoutEffect, useState } from "react";
import { Platform } from "react-native";

import { holdCelebrations } from "@/state/celebration-holds";
import { kv } from "@/state/storage";
import { Banner } from "@/ui/Banner";

import { useCelebration } from "../stickers/celebrate/store";
import { useGateFacts } from "../stickers/celebrate/use-gate-facts";
import { standInRuns } from "../things/dev-runs";
import { ThingMark } from "../things/ThingMark";
import { BANNER_HOLD, bannerMayStartAt, celebrationHeld, releaseAfter } from "./arbiter";
import { bannerDue, bindSeen, finishBanner, notifyTaskDone, resetBanners, setBannerFacts, showBanner, useBanner } from "./banner-store";
import { watchRuns } from "./watch-runs";

const SEEN_KEY = "sylo.notify.banner-seen";

/** The ids already told (content-free), in the device's storage; storage that throws leaves them to this session. */
const SEEN_STORAGE = {
  read: () => {
    try {
      return kv.getString(SEEN_KEY) ?? null;
    } catch {
      return null;
    }
  },
  write: (value: string) => {
    try {
      kv.set(SEEN_KEY, value);
    } catch {
      // kept for this session only
    }
  },
};

export function BannerHost() {
  const router = useRouter();
  const pathname = usePathname();
  const gate = useGateFacts();
  const onboarding = useCelebration((s) => s.onboarding);
  const cardShowing = useCelebration((s) => s.showing !== null);
  const cardEndedAt = useCelebration((s) => s.pacing.lastEndAt);
  const showing = useBanner((s) => s.showing);
  const due = useBanner((s) => bannerDue(s));
  const waiting = useBanner((s) => s.queue);
  const endedAt = useBanner((s) => s.endedAt);
  useDevTriggers();

  // where the person is, for the offers and the check at show time (every render: the holds are a new list each time)
  useLayoutEffect(() => setBannerFacts({ foreground: gate.foreground, pathname, call: gate.call, holds: gate.holds, onboarding }));

  useEffect(() => bindSeen(SEEN_STORAGE), []);
  useEffect(() => watchRuns(), []);
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== "web" || typeof window === "undefined") return;
    (window as unknown as { __syloBanner?: unknown }).__syloBanner = {
      offer: (title = "A task", id = `dev-${Date.now()}`) => notifyTaskDone({ kind: "run_end", runId: id, title, outcome: "done", at: Date.now() }),
      state: () => useBanner.getState(),
      reset: resetBanners,
    };
  }, []);

  // the celebration waits for a banner: while one is due or on screen, and for the rest of the gap after it goes
  const [gap, setGap] = useState(false);
  useEffect(() => {
    if (endedAt === 0) return;
    const left = releaseAfter(endedAt, Date.now());
    if (left === 0) return;
    setGap(true);
    const timer = setTimeout(() => setGap(false), left);
    return () => clearTimeout(timer);
  }, [endedAt]);
  const held = celebrationHeld({ now: Date.now(), bannerShowing: showing !== null, bannerEndedAt: endedAt }, due) || gap;
  useEffect(() => {
    if (!held) return;
    return holdCelebrations(BANNER_HOLD);
  }, [held]);

  // the next banner: when the top of the screen is free (no card on show, 600 ms after the last card or banner)
  useEffect(() => {
    if (showing || !due) return;
    const now = Date.now();
    const at = bannerMayStartAt({ now, cardShowing, cardEndedAt, bannerShowing: false, bannerEndedAt: endedAt });
    if (at === null) return;
    const timer = setTimeout(() => showBanner(), Math.max(0, at - now));
    return () => clearTimeout(timer);
  }, [showing, due, waiting, cardShowing, cardEndedAt, endedAt]);

  if (!showing) return null;
  return (
    <Banner
      key={showing.key}
      label={showing.label}
      title={showing.title}
      mark={<ThingMark state="done" size={24} />}
      onPress={() => router.navigate(showing.target as Href)}
      onDone={() => finishBanner()}
    />
  );
}

function useDevTriggers() {
  const params = useGlobalSearchParams<{ banner?: string; banners?: string; runs?: string }>();
  // a pretend session on whichever screen the link opens, so a banner has somewhere to show (it is never told on Tasks)
  useEffect(() => standInRuns(params.runs), [params.runs]);
  useEffect(() => {
    if (!__DEV__) return;
    const n = params.banners ? Math.min(Number(params.banners) || 0, 6) : params.banner ? 1 : 0;
    const now = Date.now();
    for (let i = 0; i < n; i++) {
      notifyTaskDone({ kind: "run_end", runId: `dev-${now}-${i}`, title: params.banner || `Task number ${i + 1}`, outcome: "done", at: now + i });
    }
  }, [params.banner, params.banners]);
}
