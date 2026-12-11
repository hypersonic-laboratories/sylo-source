/**
 * ThingMark: a thing's state as one small shape, the Work Ledger's StepMark grammar carried over to
 * things that last days (so a glance down the left edge reads the whole list):
 *
 *   needs     a blue ring holding a blue dot: your turn (blue is you)
 *   on        the ledger's running arc, still (in progress by its shape; it never spins on a list,
 *             because nothing here is running in front of you: no fake progress)
 *   watching  a dial whose hand points at how far it is from the last look to the next one
 *             (computed from the clock, never animated)
 *   done      an ink disc with a check (the receipt's mark)
 *   stopped   a quiet disc with a dash (you called it off); in a list, the ticked box's square, quiet, with the same dash
 *   failed    the same quiet disc with the ledger's mark for a step that didn't go through (it ended without finishing)
 *   ended     the quiet disc with a dot (it is over, and this device can't say how)
 *
 * SVG so iOS, Android and web draw the same pixels. Decorative: the row speaks the state in words.
 */

import { View } from "react-native";
import Svg, { Circle, Line, Path, Rect } from "react-native-svg";

import { useTheme } from "@/design";
import { StepMark } from "@/fx";

import type { ThingState } from "./types";

export type ThingMarkProps = {
  state: ThingState;
  /** watching: 0..1 of the way from the last look to the next. */
  dial?: number;
  size?: number;
  /** In a list, a quieter set: a task under way is a thin ring with an arc of blue, a finished one a filled check; the scheduled and the one that needs you are as they are. */
  quiet?: boolean;
};

/** The ticked box's check (./CheckBurst.tsx: 28%/52%, 44%/68%, 74%/34% of an 18 pt box), in the 20 pt mark whose box sits 1 pt in. */
function doneCheck(k: number): string {
  const at = (x: number, y: number) => `${(1 + 18 * x) * k} ${(1 + 18 * y) * k}`;
  return `M${at(0.28, 0.52)} L${at(0.44, 0.68)} L${at(0.74, 0.34)}`;
}

export function ThingMark({ state, dial = 0, size = 20, quiet = false }: ThingMarkProps) {
  const { colors: c } = useTheme();
  const k = size / 20;
  const mid = size / 2;
  const stroke = 1.5;
  const r = (size - stroke) / 2;

  let glyph;
  if (quiet && (state === "on" || state === "done" || state === "stopped")) {
    // a three-quarter arc from 12 o'clock: under way, and not finished
    const arc = `M${mid} ${stroke / 2} A${r} ${r} 0 1 1 ${stroke / 2} ${mid}`;
    return (
      <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
        <Svg width={size} height={size}>
          {state === "stopped" ? (
            <>
              {/* a task you called off: the ticked box's square, quiet, with the dash a stopped step has (it is not done, and it did not fail) */}
              <Rect x={1 * k} y={1 * k} width={18 * k} height={18 * k} rx={5 * k} fill={c.bg.muted} stroke={c.border.strong} strokeWidth={1} />
              <Line x1={6 * k} y1={mid} x2={14 * k} y2={mid} stroke={c.text.secondary} strokeWidth={1.9 * k} strokeLinecap="round" />
            </>
          ) : state === "done" ? (
            <>
              {/* the to-do's ticked box (./CheckBurst.tsx), square, the accent and the same check: done looks the same whoever did it */}
              <Rect x={1 * k} y={1 * k} width={18 * k} height={18 * k} rx={5 * k} fill={c.accent.solid} />
              <Path d={doneCheck(k)} stroke={c.text.inverse} strokeWidth={1.9 * k} strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </>
          ) : (
            <>
              <Circle cx={mid} cy={mid} r={r} stroke={c.border.strong} strokeWidth={stroke} fill="none" />
              <Path d={arc} stroke={c.accent.solid} strokeWidth={stroke + 0.5} strokeLinecap="round" fill="none" />
            </>
          )}
        </Svg>
      </View>
    );
  }
  switch (state) {
    case "on":
      // the ledger's own mark, held still
      return (
        <View accessible={false} importantForAccessibility="no-hide-descendants">
          <StepMark state="running" moving={false} size={size} />
        </View>
      );
    case "needs":
      glyph = (
        <>
          <Circle cx={mid} cy={mid} r={r} stroke={c.accent.solid} strokeWidth={stroke} fill="none" />
          <Circle cx={mid} cy={mid} r={4.25 * k} fill={c.accent.solid} />
        </>
      );
      break;
    case "watching": {
      // the hand starts at 12 and sweeps clockwise; it never reaches 12 again (that is the look)
      const a = (Math.min(0.96, Math.max(0.04, dial)) * 360 - 90) * (Math.PI / 180);
      const len = r - 3.2 * k;
      glyph = (
        <>
          <Circle cx={mid} cy={mid} r={r} stroke={c.border.strong} strokeWidth={stroke} fill="none" />
          {/* the 12 o'clock tick: where the next look lands */}
          <Line x1={mid} y1={stroke + 0.6 * k} x2={mid} y2={stroke + 3 * k} stroke={c.text.tertiary} strokeWidth={1.4 * k} strokeLinecap="round" />
          <Line
            x1={mid}
            y1={mid}
            x2={mid + Math.cos(a) * len}
            y2={mid + Math.sin(a) * len}
            stroke={c.text.secondary}
            strokeWidth={1.6 * k}
            strokeLinecap="round"
          />
          <Circle cx={mid} cy={mid} r={1.6 * k} fill={c.text.secondary} />
        </>
      );
      break;
    }
    case "done":
      glyph = (
        <>
          <Circle cx={mid} cy={mid} r={size / 2} fill={c.bg.inverse} />
          <Path
            d={`M${6.2 * k} ${10.3 * k} L${8.8 * k} ${12.9 * k} L${13.9 * k} ${7.4 * k}`}
            stroke={c.text.inverse}
            strokeWidth={1.8 * k}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
      break;
    case "stopped":
      glyph = (
        <>
          <Circle cx={mid} cy={mid} r={size / 2} fill={c.bg.muted} />
          <Line x1={6.5 * k} y1={mid} x2={13.5 * k} y2={mid} stroke={c.text.secondary} strokeWidth={1.8 * k} strokeLinecap="round" />
        </>
      );
      break;
    case "failed":
      // an exclamation's stroke and dot, in ink that says "look", never the red of an error the person made
      glyph = (
        <>
          <Circle cx={mid} cy={mid} r={size / 2} fill={c.bg.muted} />
          <Line x1={mid} y1={5.6 * k} x2={mid} y2={10.8 * k} stroke={c.text.secondary} strokeWidth={1.8 * k} strokeLinecap="round" />
          <Circle cx={mid} cy={14 * k} r={1.1 * k} fill={c.text.secondary} />
        </>
      );
      break;
    case "ended":
      glyph = (
        <>
          <Circle cx={mid} cy={mid} r={size / 2} fill={c.bg.muted} />
          <Circle cx={mid} cy={mid} r={2 * k} fill={c.text.secondary} />
        </>
      );
      break;
  }
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <Svg width={size} height={size}>
        {glyph}
      </Svg>
    </View>
  );
}
