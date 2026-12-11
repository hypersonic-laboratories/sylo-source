/**
 * Today: your day on one page. The screen and its design intent live in
 * src/features/today/TodayScreen.tsx.
 *
 * Dev (headless): /today?at=9:41 | 2026-10-06T9:41 · ?state=default|quiet|unread · ?earlier=1
 * · ?y=<offset>|end · ?rm=1 · ?autoplay=errand (sends the flight errand: the accessory goes
 * Working → News) · ?live=quiet|busy|done|offline|loading (a signed-in day from plain facts). The lab lists
 * them (src/features/today/devRoutes.ts).
 */
import { TodayScreen } from "@/features/today/TodayScreen";

export default function Today() {
  return <TodayScreen />;
}
