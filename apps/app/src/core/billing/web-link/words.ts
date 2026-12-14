// The words of the iPhone's way to buy a plan on the web. Getters and functions, so each reads the language on screen when it is drawn.
import { t } from "@lingui/core/macro";
import type { BillingOffer, OpenBillingState } from "@sylo/protocol/api/billing";
import { monthlyPrice } from "../plan-lines.ts";

export const WEB_LINK_WORDS = Object.freeze({
  get group(): string {
    return t`On the web`;
  },
  row(plan: string): string {
    return t`${plan} on the web`;
  },
  rowLine(monthly: string): string {
    return t`${monthly} at sylo.im`;
  },
  get rowHint(): string {
    return t`Opens your browser to pay at sylo.im`;
  },
});

/** One row: the offer it opens Checkout for, and its words ("Plus on the web", "$19.99 a month at sylo.im"). */
export interface WebPlanRow {
  readonly offer: BillingOffer;
  readonly title: string;
  readonly line: string;
}

/** Plus's and Pro's rows, each with the web's own price; a plan whose price Stripe couldn't give has no row, as no price may be typed in its place. */
export function webPlanRows(offers: OpenBillingState["offers"]): readonly WebPlanRow[] {
  const rows: WebPlanRow[] = [];
  const plus = monthlyPrice(offers.plus_month);
  if (plus !== undefined) {
    rows.push({ offer: "plus_month", title: WEB_LINK_WORDS.row(t`Plus`), line: WEB_LINK_WORDS.rowLine(plus) });
  }
  const pro = monthlyPrice(offers.pro_month);
  if (pro !== undefined) {
    rows.push({ offer: "pro_month", title: WEB_LINK_WORDS.row(t`Pro`), line: WEB_LINK_WORDS.rowLine(pro) });
  }
  return rows;
}
