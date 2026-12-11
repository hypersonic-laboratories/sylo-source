/**
 * Where Drive meets Locked: the card at the top of the folder list (closed, or the offer to set it up), the Add menu's "Set up Locked folder" while it does not
 * exist, and the one host of the set-up sheet. Nothing shows where this connection does not take Locked.
 */
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";

import type { TabMenu } from "@/nav/TabAction";
import { LockedCard, SetupSheet } from "./LockedParts";
import { lockWords, whyWords } from "./lock-rules";
import { showsCard } from "./locked-face";
import { askLockedSetup, closeLockedSetup, lockedSetupOpen, useLocked } from "./locked-store";

const openLocked = () => router.push("/drive/locked" as never);

/** First in the folder list at Drive's top. */
export function LockedDriveCard() {
  const { world, face, base } = useLocked();
  // a card that says "not set up" asks again when it is drawn: Locked made on another device since the last read shows as closed, not as an offer to set up
  const unknown = world.available() && !world.isSetUp();
  useEffect(() => {
    if (unknown) void world.refresh?.();
  }, [unknown, base.world]);
  // coming back to Drive (from the set-up, or from Locked) while the card still offers set-up reads the record again
  useFocusEffect(
    useCallback(() => {
      if (unknown) void world.refresh?.();
    }, [unknown, base.world]),
  );
  if (!showsCard(face)) return null;
  // until the lock's record is read nothing says "not set up": the card is the closed one
  const setUp = face === "closed" || face === "checking" || (face === "why" && world.isSetUp());
  // a browser can't set Locked up, and a phone with no check for Locked says why (spec 2.3.9): the card says it and opens the view that does, and offers no set-up
  const elsewhere = face === "elsewhere" || (face === "why" && !world.isSetUp());
  const why = face === "why" ? world.checkWhy?.() : undefined;
  const said = why === undefined ? undefined : whyWords(why, world.hasPassword());
  return <LockedCard setUp={setUp} elsewhere={elsewhere} check={world.checkName()} said={said} onPress={setUp || elsewhere ? openLocked : askLockedSetup} />;
}

/** The set-up sheet, wherever in Drive it was asked for; set up, it goes on into Locked. */
export function LockedSetupHost() {
  const { world, face } = useLocked();
  if (!lockedSetupOpen() || face !== "setup") return null;
  return (
    <SetupSheet
      world={world}
      onDone={() => {
        // Drive's card is behind the sheet: it reads the new record now, whatever the set-up's own read saw
        void world.refresh?.();
        closeLockedSetup();
        openLocked();
      }}
      onDismiss={closeLockedSetup}
    />
  );
}

/** The Add menu's own entry while Locked is not set up. */
export function useLockedMenuItem(): TabMenu["items"][number] | undefined {
  const { face } = useLocked();
  if (face !== "setup") return undefined;
  return { key: "locked", label: lockWords.setupTitle, icon: { ios: "lock", material: "lock" }, onPress: askLockedSetup };
}
