/**
 * "Update automatically" for Settings → About: read from this computer's home when the page mounts, turned through `home_updates`. The home
 * is the desktop window's (core/desktop/home.web.ts; none on a phone or in a browser tab, where the switch never shows).
 */
import { useCallback, useEffect, useState } from "react";

// without an extension, Metro takes home.ts on phones and home.web.ts on the web
import { windowHome } from "@/core/desktop/home";
import type { Home } from "@/core/desktop/home-commands";
import { DESKTOP } from "@/nav/desktop";

import { autoUpdateAfter, autoUpdateOf } from "./auto-update";

const home = windowHome(DESKTOP);

export interface AutoUpdate {
  /** The switch, or undefined where it isn't shown. */
  readonly on: boolean | undefined;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly turn: (on: boolean) => void;
}

export function useAutoUpdate(): AutoUpdate {
  const source: Home = home;
  const [on, setOn] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void source.status().then((status) => {
      if (live) setOn(autoUpdateOf(status));
    });
    return () => {
      live = false;
    };
  }, [source]);
  const turn = useCallback(
    (asked: boolean) => {
      if (on === undefined || busy) return;
      setBusy(true);
      setFailed(false);
      void source.setAutoUpdate(asked).then((answer) => {
        const after = autoUpdateAfter(on, asked, answer);
        setOn(after.on);
        setFailed(after.failed);
        setBusy(false);
      });
    },
    [on, busy, source],
  );
  return { on, busy, failed, turn };
}
