/**
 * A thing up close: src/features/things/ThingDetail.tsx.
 *
 * Dev (headless): /things/lisbon · /things/refund · /things/headphones · /things/dinner · /things/tap …
 * · ?state=needs|done (loads that set first) · ?autoplay=1 (runs Stop watching / Mark done, then Undo) · ?rm=1
 */
import { ThingDetail } from "@/features/things/ThingDetail";

export default function Thing() {
  return <ThingDetail />;
}
