// The Plan screen's way to the web billing for the life of the screen: it opens the page in the system's browser (./open.ts) and reads the plan again on
// the return (./returns.ts). The web has its own returns (the screen's WindowReturn), so the app's state is heard on a phone alone.
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import type { StripeOpened } from "../open-stripe.ts";
import { openWebBilling } from "./open.ts";
import { handOff, PhoneReturns } from "./returns.ts";

export interface WebBilling {
  /** Hands the backend's page to the system's browser, and reads the plan again once the person is back; undefined when it didn't open. */
  open(url: string): Promise<StripeOpened | undefined>;
}

/** `checkout` is the screen's address; `read` reads the plan again. */
export function useWebBilling(checkout: string | undefined, read: () => void): WebBilling {
  const latest = useRef(read);
  latest.current = read;
  const [returns] = useState(() => new PhoneReturns(() => latest.current(), checkout));
  useEffect(() => (Platform.OS === "web" ? undefined : returns.listen(AppState)), [returns]);
  useEffect(() => returns.address(checkout), [returns, checkout]);
  const [way] = useState<WebBilling>(() => ({ open: (url) => handOff(returns, url, openWebBilling) }));
  return way;
}
