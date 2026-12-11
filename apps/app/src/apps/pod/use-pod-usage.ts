/**
 * The strip of figures an installed app's pages show: the Sparks the pod booked to it this week, the room it keeps, and when it last did something. One reading for the app's detail
 * page and for the installed-item page, so the two never disagree.
 */
import { t } from "@lingui/core/macro";
import { useStorageView } from "@/features/library/storage/use";
import { useStorageRead } from "@/features/library/sync";
import { sizeOf } from "@/features/library/words";
import { amount } from "@/features/settings/amount";
import { useLiveUsage } from "@/features/settings/sparks-live";
import { useUsageStore } from "@/features/settings/sparks-usage";
import { agoWords, newestFirst } from "./detail";
import type { PodInfo } from "./use-pod-info";

export interface PodUsage {
  readonly sparksWeek: string;
  readonly storage: string;
  readonly lastUsed: string;
}

/** `registryId` is the id the registry names (no `a-`); `activity` is what the pod listed of the app, oldest first, undefined until it answers. */
export function usePodUsage(registryId: string, activity: PodInfo["activity"], now: number = Date.now()): PodUsage {
  useLiveUsage();
  useStorageRead();
  const reading = useUsageStore((s) => s.reading);
  const storage = useStorageView();
  const record = `a-${registryId}`;
  const last = activity === undefined ? undefined : newestFirst(activity)[0];
  return {
    sparksWeek: reading.state === "ready" ? `${amount(reading.apps.find((each) => each.app === record)?.sparks ?? 0)}` : "…",
    storage: storage === undefined ? "…" : sizeOf(storage.apps.find((each) => each.id === record)?.total ?? 0),
    lastUsed: activity === undefined ? "…" : last === undefined ? t`Not yet` : agoWords(last.at, now),
  };
}
