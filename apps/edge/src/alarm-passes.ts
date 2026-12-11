/** One background pass of the object's alarm: it never needs to know the others. */
export type AlarmPass = () => Promise<void>;

/**
 * Runs the alarm's passes in order: those `before` the feed, the feed's run, then those `after` it. A run the person is waiting on (a pull, a
 * saved brief, an open) goes before the next pass as soon as it is queued, and when it is asked while a pass goes it starts beside that pass
 * (`watch` hands back the call that starts it), so no pass, however long, holds it back; the passes after it wait for it, as they always did.
 * A pass that fails holds back none after it: each failure goes to `failed`, in the order they happened. One that `stops` says ends the run
 * there (keys gone, or the runtime reset the object): no pass after it starts, the feed's included, as each would only fail the same way.
 */
export async function runPasses(
  order: {
    readonly before: readonly AlarmPass[];
    readonly feed: AlarmPass;
    readonly after: readonly AlarmPass[];
    readonly waitedOn: () => boolean;
    readonly watch?: (feedNow: () => void) => void;
    readonly stops?: (error: unknown) => boolean;
  },
  failed: (error: unknown) => void,
): Promise<void> {
  let fed: Promise<void> | undefined;
  let stopped = false;
  const go = async (pass: AlarmPass): Promise<void> => {
    if (stopped) {
      return;
    }
    try {
      await pass();
    } catch (error) {
      stopped ||= order.stops?.(error) === true;
      failed(error);
    }
  };
  const feedNow = (): Promise<void> => (fed ??= go(order.feed));
  order.watch?.(() => void feedNow());
  for (const pass of order.before) {
    if (fed !== undefined || order.waitedOn()) {
      await feedNow();
    }
    await go(pass);
  }
  await feedNow();
  for (const pass of order.after) {
    await go(pass);
  }
}
