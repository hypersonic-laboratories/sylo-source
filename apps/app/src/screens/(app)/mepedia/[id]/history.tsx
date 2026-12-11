/**
 * A page's history (/mepedia/<page>/history): how it came to be, and how it read at any change:
 * src/features/mepedia/HistoryScreen.tsx. A static segment, so it wins over [line] (no line is
 * called "history").
 *
 * Dev (headless): /mepedia/maya/history · ?v=<ms> (the page as it read then)
 */
import { HistoryScreen } from "@/features/mepedia/HistoryScreen";

export default function MepediaHistory() {
  return <HistoryScreen />;
}
