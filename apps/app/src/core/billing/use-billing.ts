// What the Plan screen knows of billing: the backend's answer, read when the screen opens and again after Stripe's page. Where billing is closed (a 404,
// `{ open: false }`), unreachable or not asked (no session reaches a backend), the answer is `closed` and the screen is as it was before billing.
import type { BillingState } from "@sylo/protocol/api/billing";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BillingApi } from "./billing-api.ts";

export type OpenBilling = Extract<BillingState, { open: true }>;

export type Billing = { readonly kind: "closed" } | { readonly kind: "open"; readonly state: OpenBilling };

const CLOSED: Billing = { kind: "closed" };

/** The state as the screen draws it: open only for an open answer. */
export function billingOf(state: BillingState): Billing {
  return state.open ? { kind: "open", state } : CLOSED;
}

/** `preview`: a state to draw instead of asking (the sample-data build's dev states, features/settings/PlanScreen). */
export function useBilling(api: BillingApi | undefined, preview?: Billing): { readonly billing: Billing; readonly reread: () => Promise<Billing> } {
  const [read, setBilling] = useState<Billing>(CLOSED);
  const billing = preview ?? read;
  const alive = useRef(true);
  // the newest read that was asked for: an older answer that lands after it is dropped, so a slow first read never overwrites a newer one
  const latest = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const reread = useCallback(async (): Promise<Billing> => {
    latest.current += 1;
    const mine = latest.current;
    if (api === undefined) {
      setBilling(CLOSED);
      return CLOSED;
    }
    const answer = await api.state();
    // a read that failed keeps what was shown: a dropped connection never closes a screen that was open
    const next = answer.ok ? billingOf(answer.value) : undefined;
    if (next !== undefined && alive.current && latest.current === mine) {
      setBilling(next);
    }
    return next ?? CLOSED;
  }, [api]);
  useEffect(() => {
    void reread();
  }, [reread]);
  return { billing, reread };
}
