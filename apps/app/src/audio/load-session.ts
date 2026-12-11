// A phone carries the whole bundle, so the session is read when first asked for (a chat that only shows cards never loads the player); the web build's twin fetches it as a chunk.
export const loadSession = (): Promise<typeof import("./session")> => Promise.resolve(require("./session.ts") as typeof import("./session"));
