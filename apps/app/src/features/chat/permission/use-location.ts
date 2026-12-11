import { useCallback, useEffect, useState } from "react";
import { AppState, Linking } from "react-native";
import { useSession } from "@/session/session";
import { type LocationAccess, lookupHere, readLocationAccess } from "../onboarding/place";
import { locationPress } from "./access";

/** Dev only: a permission standing in for a phone's, so the row and the card draw without one. */
let pretend: LocationAccess | undefined;

/** Dev only (/settings?location=undetermined|denied): the row as it reads on a phone with that permission. */
export function pretendLocation(state: "undetermined" | "denied"): void {
  pretend = { state, canAskAgain: state === "undetermined" };
}

/**
 * The phone's location permission and the one press that changes it. Turning it on reads one coarse position once and tells your Sylo the city as
 * words (`place_set`), as the guided start's Enable location does; the position is never kept or sent. Read again whenever the app comes back to the front,
 * so a change made in the phone's settings shows.
 */
export function useLocationAccess() {
  const chat = useSession((s) => s.chat);
  const [access, setAccess] = useState<LocationAccess | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => {
    void (pretend === undefined ? readLocationAccess() : Promise.resolve(pretend)).then(setAccess);
  }, []);
  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener("change", (state) => state === "active" && refresh());
    return () => sub.remove();
  }, [refresh]);
  const press = locationPress(access);
  const turnOn = useCallback(async () => {
    if (press === "settings") {
      await Linking.openSettings();
      return;
    }
    if (press !== "ask" || busy) return;
    setBusy(true);
    try {
      const found = await lookupHere();
      if ("text" in found) chat?.setPlace(found.text);
    } finally {
      setBusy(false);
      refresh();
    }
  }, [press, busy, chat, refresh]);
  return { access, press, busy, turnOn };
}
