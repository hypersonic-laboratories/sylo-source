/**
 * Where this window stands to the Sylo's local model (./model-local.ts `localSeat`), and the computer's name for it: what the Model page and its detail say about a
 * model that runs on the computer the Sylo lives on. Two facts decide it, neither of them which system the computer runs: whether the Sylo offers a local model at
 * all (`offered`, which the Sylo itself reports), and whether the desktop app in this window says the Sylo lives on this computer (`home_status`, the one word every
 * kind of computer that holds a Sylo gives). In the sample-data build, the desktop window stands in for that computer.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
// without an extension, Metro takes home.ts on phones and home.web.ts on the web
import { windowHome } from "@/core/desktop/home";
import type { HomeWhere } from "@/core/desktop/home-commands";
import { THIS_MAC } from "@/features/chat/home-chat";
import { useComputerName } from "@/features/chat/use-home-chat";
import { DESKTOP } from "@/nav/desktop";
import { useSession } from "@/session/session";
import { type LocalSeat, localSeat, YOUR_COMPUTER } from "./model-local";

const home = windowHome(DESKTOP);
const NOTHING = () => () => {};

export interface LocalStanding {
  readonly seat: LocalSeat;
  /** This window is on the computer the model runs on: it can set it up and fix it. */
  readonly here: boolean;
  /** The computer the Sylo lives on, as the person knows it; "your computer" while it isn't known. */
  readonly name: string;
}

export function useLocalSeat(offered: boolean): LocalStanding {
  const chat = useSession((s) => s.chat);
  const subscribe = chat?.subscribe ?? NOTHING;
  const lives = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.where);
  const [where, setWhere] = useState<HomeWhere | undefined>(undefined);
  useEffect(() => {
    if (!DESKTOP || MOCK) return;
    let gone = false;
    void home.status().then((status) => {
      if (!gone) setWhere(status.ok ? status.where : undefined);
    });
    return () => {
      gone = true;
    };
  }, []);
  const named = useComputerName();
  // the sample-data build has no desktop app to ask: its desktop window is the computer, and what it offers is where the Sylo lives
  const hereHome = MOCK ? DESKTOP && offered : where?.place === "home";
  const viewHome = MOCK ? offered : lives === "home";
  const seat = localSeat({ offered, desktop: DESKTOP, hereHome, viewHome });
  const here = seat === "here";
  // the chat names its own window "this Mac"; a window that is not the computer the Sylo lives on never says that of the one that is
  return { seat, here, name: named === THIS_MAC() ? YOUR_COMPUTER() : named };
}
