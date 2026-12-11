/**
 * A deliberately busy JS thread, for the measuring rig only: the proof that a control answers on the UI thread whatever JS is doing.
 *
 *   EXPO_PUBLIC_SYLO_PERF_BUSY=400:450      # block the JS thread for 400 ms out of every 450 (set when the bundle is exported)
 *
 * Without that variable, babel inlines it as undefined and the call to this is dropped from the bundle (the module stays as code nothing reaches): no shipped build runs this loop.
 * The timer is a plain setTimeout, so it stands in for a reply being drawn (a long render and layout) and a document card building.
 */
export function startJsStress(spec: string | undefined = process.env.EXPO_PUBLIC_SYLO_PERF_BUSY): (() => void) | null {
  const [block, every] = (spec ?? "").split(":").map(Number);
  if (!(block > 0) || !(every > block)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    const end = Date.now() + block;
    // a long task, as a render is: nothing yields until it is over
    while (Date.now() < end) {
      /* busy */
    }
    timer = setTimeout(tick, every - block);
  };
  timer = setTimeout(tick, every - block);
  return () => clearTimeout(timer);
}
