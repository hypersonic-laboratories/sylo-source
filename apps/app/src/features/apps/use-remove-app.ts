/**
 * Takes an installed app out, for Manage apps' menu and the Apps, skills & souls page: a pod app by the bundles store (bundle_remove) and then out of the record; an
 * addable app (Remote) only out of the record. `done`, or why not: `failed` (your Sylo kept nothing) and `waiting` (its record has not come in yet).
 */
import { useCallback } from "react";
import { useAppsRecord } from "@/apps/record";
import { podAppById, removePodApp } from "@/apps/registry";
import { type AppId, recordId } from "@/nav/apps";
import { podRemoved } from "./uninstall";

export type RemoveResult = "done" | "failed" | "waiting";

export function useRemoveApp(): (appId: string) => Promise<RemoveResult> {
  const record = useAppsRecord();
  return useCallback(
    async (appId) => {
      const id = recordId(appId as AppId);
      const pod = podAppById(appId) !== undefined;
      const gone = pod ? await removePodApp(appId) : true;
      const taken = pod
        ? podRemoved(
            gone,
            record.entries.some((entry) => entry.app === id),
            () => record.removeHub(id),
          )
        : record.uninstall(id);
      return taken ? "done" : record.ready ? "failed" : "waiting";
    },
    [record],
  );
}
