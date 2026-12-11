// Where the person is in the app, as the log says it: the route's pattern, never the address. Expo Router's segments are the route files' own
// names, so a screen that takes an id is `[id]` here whatever the id is; the pattern is still held to the rule, so an odd segment never carries
// one through.

/** A route file's name: a word, with the brackets, dots and dashes Expo Router gives its own. */
const NAME = /^\[?(?:\.{3})?[A-Za-z][A-Za-z0-9_.-]{0,30}\]?$/;
const LONG_DIGITS = /\d{3,}/;

/** `segments` (Expo Router's `useSegments()`) as one code for the log: `settings.devices`, `chat`, `p._id_`. A group, `(app)`, is not a place. */
export function routePattern(segments: readonly string[]): string {
  const places = segments
    .filter((segment) => !(segment.startsWith("(") && segment.endsWith(")")))
    .map((segment) => (NAME.test(segment) && !LONG_DIGITS.test(segment) ? segment.replace(/[[\]]/g, "_") : "_"));
  const route = places.join(".").slice(0, 64);
  return route === "" ? "root" : route;
}

let screen: string | undefined;

/** The screen the person is on now, for an entry that says where it happened. */
export function currentScreen(): string | undefined {
  return screen;
}

export function enterScreen(route: string): void {
  screen = route;
}
