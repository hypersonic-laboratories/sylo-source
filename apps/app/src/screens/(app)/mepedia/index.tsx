/**
 * Mepedia: the encyclopedia of you. The tab opens on the graph of your pages; under it, the period (the sentence and the bars of what was
 * learned) and the lists: Facts, Pages, Sources. The screen and its design intent live in src/features/mepedia/MepediaScreen.tsx.
 *
 * Dev (headless, sample-data build): /mepedia?world=tab|tab-scale (the tab on made-up data, other params in features/mepedia/tab/dev.ts)
 * · ?noted=listed|one|empty|more|grows|slow|silent|changed|full|tight|leaves|refuses|offline|unread|loading|busy|sealed|older|filed|picker|refusal|filing (a pretend
 *   session's list of notes: features/mepedia/noted/dev-notes) · ?noted=sample (the sample pages' lines, read only) · off. All notes: /notes?noted=<state>
 */
import { MepediaScreen } from "@/features/mepedia/MepediaScreen";

export default function Mepedia() {
  return <MepediaScreen />;
}
