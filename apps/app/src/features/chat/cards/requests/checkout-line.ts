import { t } from "@lingui/core/macro";
import type { RunPlace } from "@sylo/protocol/client/frames";
import { placeNamed } from "../../../../core/browser/names";

/** What a card says of an amount it can't check: the checkout's total, as the browser the purchase is in read it (rule 766: Sylo's own only for the cloud's). */
export const checkoutLine = (name: string, place: RunPlace | undefined) =>
  t`This is the total the checkout shows, as ${{ place: placeNamed(place, name) }} read it. Your phone can’t check what the shop charges.`;
