/**
 * Web: pictures and files pasted into the composer are staged as the "+" stages them (./paste.ts), and so are those dropped anywhere on the chat
 * page: the thread, the header, the composer, and the side panel beside them.
 */
import { type RefObject, useEffect, useRef } from "react";

import { useScreenOnShow } from "@/ui/side-panel/context";
import { stagesDrop } from "./drop-stage";
import { say } from "./notes";
import { fromFiles, listenForFiles } from "./paste";
import type { AttachRoute } from "./state";
import { take, useCanTake } from "./take";

/** What the composer does with files that arrive: stages them, or says why it cannot. Read as it is when they arrive, so a listener is set once. */
function useArrival(own?: AttachRoute) {
  const now = useCanTake(own);
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  });
  return (files: File[]) => {
    if (latest.current.can) take(fromFiles(files));
    else say(latest.current.why);
  };
}

/** `routes`: the pages a drop is staged under, where it is not the chat's (a Remote run's thread: ./drop-stage.ts). `own`: the composer's port route, when it has one. */
export function useDropIn(frame: RefObject<unknown>, routes?: RegExp, own?: AttachRoute): void {
  const arrive = useArrival(own);
  const arrival = useRef(arrive);
  arrival.current = arrive;
  // the composer's column takes the paste: one in its field bubbles up to it
  useEffect(() => {
    const node = frame.current;
    if (typeof EventTarget === "undefined" || !(node instanceof EventTarget)) return;
    return listenForFiles(node, (files) => arrival.current(files), "paste");
  }, [frame]);
  // the page takes the drop wherever it lands, for as long as Chat is mounted: a drop the page does not claim is one the browser opens in place of
  // the app, whichever tab or panel is over. What is staged is decided as it lands (`stagesDrop`): on the chat when its tab is on show.
  const onShow = useScreenOnShow();
  const shown = useRef(onShow);
  shown.current = onShow;
  useEffect(() => {
    if (typeof document === "undefined") return;
    return listenForFiles(
      document,
      (files, event) => {
        if (stagesDrop(shown.current, event.target instanceof Element ? event.target : null, window.location.pathname, routes)) arrival.current(files);
      },
      "drop",
    );
  }, [routes]);
}
