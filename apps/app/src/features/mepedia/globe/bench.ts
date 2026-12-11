/**
 * Dev only: the UI thread's real frames while Mepedia's globe moves (measured, never
 * assumed). A frame callback runs on every vsync the UI thread actually reaches, so a frame the
 * globe (or anything else on that thread) made late shows as a long interval here.
 *
 *   useFrameBench(on, 'mepedia')   // `?bench=1`: one line per 2 s window in the Metro log
 *
 *   [bench mepedia] 4.0s n=120 mean=16.67 p95=16.90 max=17.40 >17.5=0 >25=0 >34=0
 *
 * On the web the same callback runs on requestAnimationFrame, so the numbers compare.
 */
import { useEffect } from "react";
import { useFrameCallback, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

/** One report per this much time (ms of frames). */
const WINDOW = 2000;

type Acc = { start: number; last: number; d: number[] };

export function useFrameBench(on: boolean, label: string) {
  const acc = useSharedValue<Acc>({ start: -1, last: -1, d: [] });
  const say = (line: string) => console.log(line);
  const frame = useFrameCallback((info) => {
    "worklet";
    const t = info.timestamp;
    acc.modify((a) => {
      "worklet";
      if (a.start < 0) {
        a.start = t;
        a.last = t;
        return a;
      }
      a.d.push(t - a.last);
      a.last = t;
      if (t - a.start >= WINDOW) {
        const d = a.d.slice().sort((x, y) => x - y);
        const n = d.length;
        let sum = 0;
        let o17 = 0;
        let o25 = 0;
        let o34 = 0;
        for (let i = 0; i < n; i++) {
          sum += d[i];
          if (d[i] > 17.5) o17++;
          if (d[i] > 25) o25++;
          if (d[i] > 34) o34++;
        }
        const p95 = d[Math.min(n - 1, Math.floor(n * 0.95))];
        scheduleOnRN(
          say,
          `[bench ${label}] ${((t - a.start) / 1000).toFixed(1)}s n=${n} mean=${(sum / n).toFixed(2)} p95=${p95.toFixed(2)} max=${d[n - 1].toFixed(2)} >17.5=${o17} >25=${o25} >34=${o34}`,
        );
        a.start = t;
        a.d = [];
      }
      return a;
    });
  }, false);
  useEffect(() => {
    frame.setActive(on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);
}
