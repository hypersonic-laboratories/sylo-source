/**
 * Dev states (`/egg?state=…`): each is the real sim run forward from the start with scripted touches (the same
 * steps the UI thread runs), so a state looks exactly like that moment of a real hatch. Some stay live (the idle
 * egg keeps breathing), some hold still (mid-fall, mid-hatch).
 */
import { HOLD_MS, stagesOf, type Twin } from "./machine";
import { createSim, hatchNow, type PieceMeta, type Sim, stepSim, tap, touchDown } from "./sim";

export const DEV_STATES = ["falling", "idle", "hint", "crack1", "crack2", "crack3", "crack4", "holding", "hatch", "hatched"] as const;
export type DevState = (typeof DEV_STATES)[number];

export function isDevState(v: string | undefined): v is DevState {
  return !!v && (DEV_STATES as readonly string[]).includes(v);
}

/** Where the scripted taps land (egg frame, pt): spread over the shell, as a person's would be. */
export const TAP_SPOTS: readonly [number, number][] = [
  [18, -96],
  [-24, -70],
  [30, -52],
  [-12, -112],
  [6, -40],
];

const STEP = 1 / 120;

function run(s: Sim, seconds: number, meta: PieceMeta): void {
  for (let t = 0; t < seconds - 1e-9; t += STEP) stepSim(s, STEP, meta);
}

/** The settled egg's time: it has landed and stopped bouncing. */
const SETTLED = 1.6;

export type DevStart = { sim: Sim; frozen: boolean };

/**
 * The sim for a dev state. `at`: for `hatch`, how far into the hatch to hold (s, default 0.3: the cap in the air,
 * the creature mid-pop) and for `falling` how far into the fall (default 0.42).
 */
export function devStart(state: DevState, base: { twin: Twin; seed: number; drop: number }, meta: PieceMeta, at?: number): DevStart {
  const s = createSim(base);
  let frozen = false;
  switch (state) {
    case "falling":
      run(s, 0.25 + (at ?? 0.42), meta);
      frozen = base.twin === "full";
      break;
    case "idle":
      run(s, SETTLED, meta);
      break;
    case "hint":
      run(s, SETTLED + 5, meta);
      break;
    case "crack1":
    case "crack2":
    case "crack3":
    case "crack4": {
      run(s, SETTLED, meta);
      const n = Math.min(Number(state.slice(5)), stagesOf(base.twin));
      for (let i = 0; i < n; i++) {
        tap(s, TAP_SPOTS[i][0], TAP_SPOTS[i][1]);
        run(s, 0.4, meta);
      }
      break;
    }
    case "holding":
      run(s, SETTLED, meta);
      touchDown(s, TAP_SPOTS[0][0], TAP_SPOTS[0][1]);
      // half-way: then held there, trembling, the ring half full
      run(s, HOLD_MS / 2000, meta);
      s.pinned = true;
      run(s, 0.3, meta);
      break;
    case "hatch":
      run(s, SETTLED, meta);
      hatchNow(s);
      run(s, at ?? 0.3, meta);
      frozen = true;
      break;
    case "hatched":
      run(s, SETTLED, meta);
      hatchNow(s);
      run(s, 3.4, meta);
      break;
  }
  // what happened on the way here was not this screen's moment: no haptics or announcements for it
  s.ev.length = 0;
  return { sim: s, frozen };
}
