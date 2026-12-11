/** The strip of figures for an installed pod app (Sparks a week, room kept, last used), for pages outside the app's own files. Empty id: nothing is asked of the pod. */
import { useSession } from "@/session/session";
import { type PodInfoChat, usePodInfo } from "./pod/use-pod-info";
import { type PodUsage, usePodUsage } from "./pod/use-pod-usage";

export type { PodUsage };

export function usePodFigures(registryId: string): PodUsage {
  const chat = useSession((s) => s.chat) as unknown as PodInfoChat | undefined;
  const info = usePodInfo(registryId === "" ? undefined : chat, registryId);
  return usePodUsage(registryId, info.activity);
}
