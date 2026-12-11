// The takeover's input, put together: the picture's place in its frame, the driver that turns gestures into the box's input, and the
// gesture recogniser the platform's touches (or a web page's pointers) feed.
import { useEffect, useMemo, useRef, useState } from "react";

import { Driver, type Surface } from "./driver";
import { Gestures, type Point } from "./gestures";
import { type Frame, fitted, type Size, scaleOf, settle, type Viewport } from "./viewport";

export interface Takeover {
  readonly view: Viewport;
  /** Pan and zoom, which a hand toggles. */
  readonly panning: boolean;
  setPanning(on: boolean): void;
  readonly gestures: Gestures;
  readonly driver: Driver;
  /** The box's pixel the pointer last was at: the cursor drawn over the picture; undefined before any. */
  readonly cursor: Point | undefined;
  /** The scale in points per box pixel, which turns a cursor's place into the frame's. */
  readonly scale: number;
}

export function useTakeover(parts: { readonly frame: Frame; readonly screen: Size; readonly send: (messages: readonly ArrayBuffer[]) => void }): Takeover {
  const [view, setView] = useState<Viewport>(() => fitted(parts.frame, parts.screen));
  const [panning, setPanning] = useState(true);
  const [cursor, setCursor] = useState<Point | undefined>(undefined);
  const live = useRef<Surface & { send: typeof parts.send }>({ frame: parts.frame, screen: parts.screen, view, send: parts.send });
  live.current = { frame: parts.frame, screen: parts.screen, view, send: parts.send };

  const driver = useMemo(
    () =>
      new Driver({
        surface: () => live.current,
        send: (m) => live.current.send(m),
        moved: (next) => {
          live.current = { ...live.current, view: next };
          setView(next);
        },
        pointer: (at) => setCursor(at),
        later: (ms, run) => clearable(setTimeout(run, ms)),
      }),
    [],
  );
  driver.panning = panning;
  const gestures = useMemo(
    () => new Gestures((g) => driver.handle(g), { now: () => Date.now(), later: (ms, run) => clearable(setTimeout(run, ms)) }),
    [driver],
  );
  useEffect(() => () => gestures.cancel(), [gestures]);

  // The frame or the box's screen changed (rotation, a keyboard, the box's own resize): the picture stays where it can, whole when fitted.
  const { width: fw, height: fh, fitHeight } = parts.frame;
  const { width: sw, height: sh } = parts.screen;
  useEffect(() => {
    const frame = { width: fw, height: fh, ...(fitHeight === undefined ? {} : { fitHeight }) };
    const screen = { width: sw, height: sh };
    setView((current) => settle(frame, screen, current));
  }, [fw, fh, fitHeight, sw, sh]);

  const scale = scaleOf(parts.frame, parts.screen, view.zoom);
  return { view, panning, setPanning, gestures, driver, cursor, scale };
}

const clearable = (timer: ReturnType<typeof setTimeout>) => () => clearTimeout(timer);
