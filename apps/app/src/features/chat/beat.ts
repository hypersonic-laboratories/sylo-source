// A value that changes faster than what reads it needs: the first change is handed on at once, the ones after it at most every `ms` (the
// latest of them, when the beat ends). Chat hands the rows on screen to the screen this way while you scroll.

export type Beat<T> = { push: (value: T) => void; stop: () => void };

export function beat<T>(apply: (value: T) => void, ms: number): Beat<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waiting: { value: T } | null = null;
  const tick = () => {
    timer = null;
    if (waiting === null) return;
    const { value } = waiting;
    waiting = null;
    apply(value);
    timer = setTimeout(tick, ms);
  };
  return {
    push: (value) => {
      if (timer !== null) {
        waiting = { value };
        return;
      }
      apply(value);
      timer = setTimeout(tick, ms);
    },
    stop: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      waiting = null;
    },
  };
}
