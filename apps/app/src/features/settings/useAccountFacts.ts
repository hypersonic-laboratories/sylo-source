import { useEffect, useState } from "react";

import { MOCK } from "@/api/config";
import type { AccountRead } from "@/core/auth/account-facts";

import type { AccountState } from "./account-lines";

/** The sample-data build's account (dev only; no network): `?account=` picks another state to look at: loading, unavailable, unverified or no-email. */
function sampleState(which: string | undefined): AccountState {
  const verified = new Date(new Date().getFullYear(), 9, 3).getTime();
  switch (which) {
    case "loading":
      return { kind: "loading" };
    case "unavailable":
      return { kind: "unavailable" };
    case "unverified":
      return { kind: "known", facts: { email: "alex.morgan@example.com", phoneVerified: null } };
    case "no-email":
      return { kind: "known", facts: { email: null, phoneVerified: verified } };
    default:
      return { kind: "known", facts: { email: "alex.morgan@example.com", phoneVerified: verified } };
  }
}

/**
 * The account's facts, read when the page opens and again if the session changes. `read` is undefined where nobody is signed in to a backend.
 * `sample` is the dev state to show instead, in the sample-data build.
 */
export function useAccountFacts(read: AccountRead | undefined, sample?: string): AccountState {
  const [state, setState] = useState<AccountState>({ kind: "loading" });
  useEffect(() => {
    if (MOCK) {
      setState(sampleState(sample));
      return;
    }
    if (read === undefined) {
      setState({ kind: "unavailable" });
      return;
    }
    let live = true;
    setState({ kind: "loading" });
    read().then((facts) => {
      if (live) setState(facts === undefined ? { kind: "unavailable" } : { kind: "known", facts });
    });
    return () => {
      live = false;
    };
  }, [read, sample]);
  return state;
}
