// Where a Tasks row opens its task (./ThingsScreen.tsx), from wherever the route is now.

const LIST = /^(.*\/things)(?:\/[^/]+)?\/?$/;

/**
 * The Tasks list's own address, from wherever the route is now. A row opens its task under it (`/things/<id>`). With a task already open the route
 * is that task's (`/things/<id>`, or `/task/<id>` for a run, or a Settings page over it), and a row opened under that is no page at all: the app
 * said it could not find it and went to Chat, with the panel closed.
 */
export function listPath(path: string): string {
  const base = LIST.exec(path)?.[1];
  return base ?? "/things";
}

const DETAIL = /(?:^|\/)things\/[^/]+\/?$|^\/task\/[^/]+\/?$/;

/** The route is a task's own page (`/things/<id>`, or `/task/<id>` for a run): the one a row opened beside the list replaces. */
export function isDetailPath(path: string): boolean {
  return DETAIL.test(path);
}

/**
 * Whether a row's target is a page of the same navigator as the task page that is open (a to-do's `/things/<id>` sits in the app's tabs, a run's
 * `/task/<id>` is a page of the root stack). A replace is only safe within one navigator: across them it replaces the whole app shell (the list
 * beside the panel goes) or mounts a second one, so a row of the other kind is pushed over the open page instead.
 */
export function sameNavigator(open: string, target: string): boolean {
  return /^\/task\//.test(open) === /^\/task\//.test(target);
}
