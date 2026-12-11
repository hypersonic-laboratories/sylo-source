/**
 * A page's one piece of work, run as it opens and again on each Try again, keeping only the latest run's stop: a retry stops the run before
 * it (its late answer never lands over the new one), and leaving the page stops the last one. A retry that started a run and threw its stop
 * away left that run free to answer after the page had gone, or two runs answering one page.
 *
 *   const again = useRun(useCallback(() => { let gone = false; void work().then((a) => !gone && setAnswer(a)); return () => (gone = true); }, []));
 *   <Button label="Try again" onPress={again} />
 */
import { useCallback, useEffect, useRef } from "react";

export function useRun(run: () => () => void): () => void {
  const stop = useRef<(() => void) | null>(null);
  const again = useCallback(() => {
    stop.current?.();
    stop.current = run();
  }, [run]);
  useEffect(() => {
    again();
    return () => {
      stop.current?.();
      stop.current = null;
    };
  }, [again]);
  return again;
}
