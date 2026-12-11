/**
 * Where this window stands to the Sylo's buckets: whether it is on the computer that keeps the Sylo (`here`, which can add and remove a bucket) and whether the Sylo
 * lives on a computer at all (`pod`, so a phone can say where a bucket is added). Two facts decide it, neither of them which system the computer runs: what the
 * Sylo itself reports of where it lives, and what the desktop app in this window says (`home_status`). In the sample-data build, the sample's Pod is the computer.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
// without an extension, Metro takes drive-buckets.ts on phones and drive-buckets.web.ts on the web
import { windowDriveBuckets } from "@/core/desktop/drive-buckets";
import { windowHome } from "@/core/desktop/home";
import type { HomeWhere } from "@/core/desktop/home-commands";
import { DESKTOP } from "@/nav/desktop";
import { useSession } from "@/session/session";

import { sampleBucketsInvoke } from "./sample-buckets";

export const driveBuckets = windowDriveBuckets(DESKTOP, MOCK ? sampleBucketsInvoke : undefined);
const home = windowHome(DESKTOP);
const NOTHING = () => () => {};

export interface BucketStanding {
  /** This window is on the computer that keeps the Sylo: it can add a bucket and remove one. */
  readonly here: boolean;
  /** The Sylo lives on a computer. */
  readonly pod: boolean;
}

/** `sampled`: the sample's Pod is on screen (the sample-data build has no desktop app to ask). */
export function useBucketStanding(sampled: boolean): BucketStanding {
  const chat = useSession((s) => s.chat);
  const lives = useSyncExternalStore(chat?.subscribe ?? NOTHING, () => chat?.getSnapshot().home?.where);
  const [where, setWhere] = useState<HomeWhere | undefined>(undefined);
  useEffect(() => {
    if (!DESKTOP || MOCK) return;
    let gone = false;
    void home.status().then((status) => {
      if (!gone) setWhere(status.ok ? status.where : undefined);
    });
    return () => {
      gone = true;
    };
  }, []);
  if (MOCK) {
    return { here: DESKTOP && sampled, pod: sampled };
  }
  return { here: DESKTOP && where?.place === "home", pod: lives === "home" };
}
