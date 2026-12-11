/**
 * The press that chooses a picture as the background: opens the chooser, makes the picture into a background, keeps it (./keep.ts) and switches to
 * it. One at a time; a picture that could not be used changes nothing.
 *
 *   const { choose, busy, problem } = useChooseBackground();
 *   choose();       // the chooser
 *   choose(file);   // a picture dropped or pasted on a computer (./AddBackgroundSheet.tsx)
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useTheme } from "@/design";
import type { KeptAs } from "@/design/backdrop/kept";
import { MATTE } from "@/design/backdrop/plan";

import { type Chosen, chooseBackground, forgetPicture } from "./choose";
import { choosingSince, keepChosen } from "./keep";

export type ChooseProblem = Extract<Chosen, { ok: false }>["why"];

/**
 * `then`: called once a picture chosen is kept and on show (the page opens the editor on it), while the page that asked is still there. `as`: the
 * picture is chosen as the one in use, or as the one for the device's dark mode (./keep.ts `setDarkBackground`).
 */
export function useChooseBackground(
  then?: () => void,
  as: KeptAs = "current",
): { choose: (file?: File) => void; busy: boolean; problem: ChooseProblem | null } {
  const { scheme } = useTheme();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ChooseProblem | null>(null);
  // a picture is being made: one at a time
  const working = useRef(false);
  // each press of the chooser: only the latest one's picture is used
  const turn = useRef(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const after = useRef(then);
  after.current = then;
  const choose = useCallback(
    (file?: File) => {
      if (working.current) return;
      // Not "working" until a picture is picked: a browser with no word for a chooser closed without one (Safari before 16.4) never answers, and the
      // press would have gone dead until the page was left. A press while a chooser is open opens it again, and the earlier one's answer is let go.
      turn.current += 1;
      const mine = turn.current;
      // the account it is chosen under: a sign-out while it is made leaves it unkept and unshown
      const since = choosingSince();
      const latest = () => mine === turn.current;
      setProblem(null);
      // the chooser is opened in this very call (a browser needs the press); `busy` shows once a picture is being made
      chooseBackground(
        MATTE[scheme],
        () => {
          if (!latest()) return;
          working.current = true;
          setBusy(true);
        },
        file,
      )
        .then((made) => {
          if (made === null) return undefined;
          if (!latest()) {
            // an earlier chooser answered after a later one was opened: its picture is nobody's, and its files are the picture in the clear
            if (made.ok) for (const uri of new Set([made.photo.uri, made.original])) forgetPicture(uri);
            return undefined;
          }
          if (!made.ok) {
            setProblem(made.why);
            return undefined;
          }
          // sealed and kept (the last four), and put on show in place of the one that was
          return keepChosen(made, as, since).then((kept) => {
            // a picture for dark that could not be kept is nothing (there is no "for this run only" for it)
            if (kept === null && as === "dark" && latest()) setProblem("unreadable");
            // the person may have left the page while it was made: it is kept, and nothing opens over where they are now. And the editor works on
            // the picture on show: a picture for dark chosen by day is kept and waits for the night
            if (kept === "shown" && here.current) after.current?.();
          });
        })
        .catch(() => {
          if (latest()) setProblem("unreadable");
        })
        .finally(() => {
          if (!latest()) return;
          working.current = false;
          setBusy(false);
        });
    },
    [scheme, as],
  );
  return { choose, busy, problem };
}
