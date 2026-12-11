/** Save and Unsave on a skill's page: the record's `saved` (client protocol, rule 839), which a browser may change too. */
import { useAppsRecord } from "@/apps/record";
import { useSession } from "@/session/session";

import { toggled } from "./saved";

export type SavedSkills = {
  readonly saved: readonly string[];
  /** False when this Sylo keeps no record (an older one), nobody is signed in, or the record has not come yet. */
  readonly can: boolean;
  toggle(id: string): void;
};

export function useSavedSkills(): SavedSkills {
  const chat = useSession((s) => s.chat);
  const apps = useAppsRecord();
  const can = { takesApps: chat?.takesApps === true, ready: apps.ready };
  return {
    saved: apps.saved,
    can: can.takesApps && can.ready,
    toggle: (id) => {
      const next = toggled(apps.saved, id, can);
      if (next !== undefined) {
        chat?.setApps({ saved: next });
      }
    },
  };
}
