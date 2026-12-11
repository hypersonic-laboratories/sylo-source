/**
 * Remote's screens, a chunk of their own on the web: a visit to Remote fetches these (about 200 KB) and not the late chunk (./late, several MB of every other
 * screen and panel). They share one small piece with the late chunk's modules and nothing else, so a chunk of their own costs the first page nothing
 * (screens.test.ts holds this table to Remote's routes). `lateScreen` (./screen) looks a Remote route up here, every other route in ./screens.
 */

import s104 from "@/screens/(app)/code/_layout";
import s105 from "@/screens/(app)/code/[id]";
import s106 from "@/screens/(app)/code/index";
import s107 from "@/screens/(app)/code/new";
import s108 from "@/screens/(app)/code/settings";

// a function per screen, as in ./screens: a phone evaluates the one screen drawn
export const REMOTE_SCREENS: Record<string, () => React.ComponentType> = {
  "(app)/code/[id]": () => s105,
  "(app)/code/_layout": () => s104,
  "(app)/code/index": () => s106,
  "(app)/code/new": () => s107,
  "(app)/code/settings": () => s108,
};
