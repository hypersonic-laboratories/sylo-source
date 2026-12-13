// What the Plan screen knows of billing: the backend's answer, read when the screen opens and again after Stripe's page, or the one it gave an App Store
// transaction (a flow's, or the inbox's while the screen is open). Where billing is closed (a 404, `{ open: false }`), unreachable or not asked (no
// session reaches a backend), the answer is `closed` and the screen is as it was before billing.
import type { BillingState } from "@sylo/protocol/api/billing";
import { useCallback, useEffect, useRef, useState } from "react";
import { appleInbox } from "./apple/live.ts";
import type { BillingApi } from "./billing-api.ts";

export type OpenBilling = Extract<BillingState, { open: true }>;

export type Billing = { readonly kind: "closed" } | { readonly kind: "open"; readonly state: OpenBilling };

const CLOSED: Billing = { kind: "closed" };

/** The state as the screen draws it: open only for an open answer. */
export function billingOf(state: BillingState): Billing {
  return state.open ? { kind: "open", state } : CLOSED;
}

/**
 * `preview`: a state to draw instead of asking (the sample-data build's dev states, features/settings/PlanScreen). `show` draws a state the backend
 * answered elsewhere (a purchase's, a Restore's), as the inbox's answers to transactions that arrive on their own are drawn while the screen is open.
 * `unread`: the newest read got no answer, so a closed `billing` may only mean the backend wasn't reached.
 */
export function useBilling(
  api: BillingApi | undefined,
  preview?: Billing,
): { readonly billing: Billing; readonly unread: boolean; readonly reread: () => Promise<Billing>; readonly show: (state: BillingState) => void } {
  const [read, setBilling] = useState<Billing>(CLOSED);
  const [unread, setUnread] = useState(false);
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
      setUnread(false);
      setBilling(CLOSED);
      return CLOSED;
    }
    const answer = await api.state();
    // a read that failed keeps what was shown: a dropped connection never closes a screen that was open
    const next = answer.ok ? billingOf(answer.value) : undefined;
    if (latest.current === mine && alive.current) {
      setUnread(next === undefined);
      if (next !== undefined) {
        setBilling(next);
      }
    }
    return next ?? CLOSED;
  }, [api]);
  const show = useCallback((state: BillingState): void => {
    // newer than any read in flight, whose answer is then dropped
    latest.current += 1;
    setUnread(false);
    setBilling(billingOf(state));
  }, []);
  useEffect(() => {
    void reread();
  }, [reread]);
  // only while a session reaches a backend: the inbox tells only the attached account's answers, and this screen's account is that one
  useEffect(() => (api === undefined ? undefined : appleInbox.onAccepted(show)), [api, show]);
  return { billing, unread: preview === undefined && unread, reread, show };
}
