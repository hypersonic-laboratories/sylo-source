/**
 * What the shell's chrome wait is made of, in a file of its own: `chrome-ready.web.ts` replaces `chrome-ready.ts` on the web, so a web file that imported
 * "./chrome-ready" would import itself.
 */

/** The longest the first screen waits for the chrome: a slow or failed file is drawn late rather than holding the app. */
export const CHROME_CAP_MS = 1500;

/** Resolves when every task has (or failed), or after `capMs`: whichever is first. Never rejects. */
export function settled(
  tasks: readonly Promise<unknown>[],
  capMs: number,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  const all = Promise.all(
    tasks.map((task) =>
      task.then(
        () => undefined,
        () => undefined,
      ),
    ),
  ).then(() => undefined);
  return Promise.race([all, wait(capMs)]);
}
