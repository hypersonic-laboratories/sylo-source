/** The one `secrets.ask` waiting on the Keys sheet: a new ask settles the one before it, and closing the sheet settles the last, so no call is left waiting. */
export function keysAsk(): { wait: () => Promise<null>; settle: () => void } {
  let waiting: (() => void) | undefined;
  const settle = (): void => {
    waiting?.();
    waiting = undefined;
  };
  return {
    settle,
    wait: () => {
      settle();
      return new Promise<null>((resolve) => {
        waiting = () => resolve(null);
      });
    },
  };
}
