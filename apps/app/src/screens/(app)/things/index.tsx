/**
 * Things (the tab in Mepedia's old slot): what Sylo is keeping an eye on or carrying for you.
 * The screen and its design intent live in src/features/things/ThingsScreen.tsx.
 *
 * Dev (headless): /things?state=default|needs|done|empty · ?autoplay=1 · ?y=<offset>|end · ?rm=1
 */
import { ThingsScreen } from "@/features/things/ThingsScreen";

export default function Things() {
  return <ThingsScreen />;
}
