/** The shelves for this build: the apps it ships and the skills it can offer, as its registry and release say. */
import { appById } from "@/apps/registry";
import { RELEASE } from "@/release";

import type { Catalogue } from "./catalogue";
import { type Shelves, shelvesOf } from "./shelves";

export function shelvesFor(catalogue: Catalogue): Shelves {
  return shelvesOf(catalogue, (app) => appById(app) !== undefined, { calendar: !RELEASE.settings.calendarSoon, remote: RELEASE.apps.remote });
}
