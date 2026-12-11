/**
 * Where a struck title's lines are, so a 1 pt strike can be drawn through each (./StrikeTitle.tsx). The phones read the platform's own line
 * layout (`onTextLayout`); the web reads the drawn lines from the page (./strike-lines.web.ts). The maths both share is ./strike-math.ts.
 *
 *   const strike = useStrikeLines(on);
 *   <View {...strike.box}><Text {...strike.text}>…</Text></View>
 *   strike.lines   // [{ x, y, width }] from the box's top left, or null until measured
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { NativeSyntheticEvent, TextLayoutEventData } from "react-native";

import { type StrikeLine, sameLines, strikeable, strikeTop } from "./strike-math";

export { STRIKE, type StrikeLine } from "./strike-math";

type Measured = {
  lines: readonly StrikeLine[] | null;
  box: Record<string, unknown>;
  text: { onTextLayout?: (event: NativeSyntheticEvent<TextLayoutEventData>) => void };
};

/**
 * The phones: the platform's lines, read from every layout of the text and kept, and handed out only while `on` (a title not struck is never
 * re-rendered for its lines). The size the lines are set at is each line's own height read against the title's line height, so it follows the
 * system's text size.
 */
export function useStrikeLines(on: boolean, type: { fontSize: number; lineHeight: number }): Measured {
  const raw = useRef<readonly StrikeLine[] | null>(null);
  const live = useRef(on);
  const [lines, setLines] = useState<readonly StrikeLine[] | null>(null);
  const { fontSize, lineHeight } = type;
  const onTextLayout = useCallback(
    (event: NativeSyntheticEvent<TextLayoutEventData>) => {
      const next = event.nativeEvent.lines
        .map((l) => {
          const size = fontSize * (l.height / lineHeight);
          return { x: l.x, y: strikeTop(l.y, l.height, size), width: l.width };
        })
        .filter(strikeable);
      raw.current = next;
      if (live.current) setLines((was) => (sameLines(was, next) ? was : next));
    },
    [fontSize, lineHeight],
  );
  useEffect(() => {
    live.current = on;
    if (on && raw.current) {
      const next = raw.current;
      setLines((was) => (sameLines(was, next) ? was : next));
    }
  }, [on]);
  return { lines, box: {}, text: { onTextLayout } };
}
