/**
 * FlightCard: one flight Sylo found, drawn from facts only. The design is A ·
 * classic (flight/Classic.tsx), the founder's choice after judging five. The
 * four directions not chosen are saved in flight/review.ts for dev builds only; `?flightcard=`
 * draws one in dev (flight/style.ts), release builds always draw classic.
 *
 *   <FlightCard card={c} pick name="Sylo" state="open" onChoose={…} position="Option 1 of 4" />
 *   <FlightCard card={c} pick name="Sylo" ghost />     // the deal's twin in the air: no controls
 *
 * Prices never animate. Inside the strip the card is
 * equal-height (it fills its slot and its act sits on the bottom edge, so acts line up card to card).
 */
import { FlightClassic } from "./flight/Classic";
import type { FlightCardProps } from "./flight/parts";
import { useFlightStyle } from "./flight/style";

export type { FlightCardProps, FlightCardState } from "./flight/parts";

// why a guarded require: the judged directions never reach a release bundle (Metro folds __DEV__
// before it collects dependencies, as with the tab-icon review sets)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const review: typeof import("./flight/review") | null = __DEV__ ? require("./flight/review") : null;

export function FlightCard(props: FlightCardProps) {
  const style = useFlightStyle();
  const Design = review?.DESIGNS[style];
  return Design ? <Design {...props} /> : <FlightClassic {...props} />;
}
