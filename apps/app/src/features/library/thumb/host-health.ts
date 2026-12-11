/**
 * Whether the thumbnailer's hidden view is alive. One view serves a whole run of jobs (making a native web view is most of what a thumbnail costs on a
 * phone), so a view whose content process dies (a picture too big for the phone's memory, the system reclaiming it) would take every later job with it: each
 * would be loaded into a dead view and wait out the host's 15 s before it was given up on.
 *
 *   health.lost()    // the view died, or never answered: the host makes a new one, and this job is told the host was lost (not that its page can not be drawn)
 *   health.alive()   // the document answered a job (drawn or refused): the view works
 *   health.ready()   // whether a job may be handed to the host now
 *
 * The first loss makes a new view at once and the next job goes into it. A new view that is lost on its first job too says the device can not keep a view
 * alive right now: for `coolMs` jobs are answered as lost without being tried, so a queue of tiles is not made to wait 15 s each, and then one tries again.
 */
export type HostHealth = {
  ready(): boolean;
  alive(): void;
  lost(): void;
};

/** How long jobs are refused without being tried after a new view is lost too. */
export const HOST_COOL_MS = 45_000;

export function createHostHealth(now: () => number, coolMs: number = HOST_COOL_MS): HostHealth {
  let strikes = 0;
  let coolUntil = 0;
  return {
    ready: () => now() >= coolUntil,
    alive: () => {
      strikes = 0;
    },
    lost: () => {
      strikes += 1;
      if (strikes >= 2) {
        strikes = 0;
        coolUntil = now() + coolMs;
      }
    },
  };
}
