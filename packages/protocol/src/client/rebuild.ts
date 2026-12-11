// Writing the person's Mepedia pages again (client protocol, rules 969 to 971, minor 118): a device asks with `pages_rebuild`, and the server
// answers that connection alone with `pages_rebuild_result`. The pages are written by the same writer as any page, from the facts the Sylo already
// keeps, within an allowance of their own; the answer says whether that began and nothing of what any page says.

/** The minor that added the rebuild (rules 969 to 971): `pages_rebuild` and `pages_rebuild_result`. */
export const REBUILD_MINOR = 118;

/** The frames of the rebuild (rule 969), by who sends them. */
export const REBUILD_CLIENT_TYPES = ["pages_rebuild"] as const;
export const REBUILD_SERVER_TYPES = ["pages_rebuild_result"] as const;

/**
 * Why a rebuild did not begin (rule 970): one is already going (`running`), one finished lately (`recent`), there is no page to write (`nothing`), the
 * allowance for it is used up (`spent`), remembering is off (`off`), or this Sylo cannot now (`unavailable`: no model, no keys, the store cannot be read).
 * A client that does not know a reason treats it as `unavailable`. `idle` (minor 203) answers a `check` when no rebuild is under way or waiting for the nights.
 */
export const rebuildWhys = ["running", "recent", "nothing", "spent", "off", "unavailable", "idle"] as const;
export type RebuildWhy = (typeof rebuildWhys)[number];

/** The most pages a rebuild reports it will write (rule 970): the store's own ceiling on pages. */
export const MAX_REBUILD_PAGES = 100_000;
