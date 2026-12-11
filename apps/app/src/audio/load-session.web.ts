// The web fetches the session (and the player under it) when something first plays, so a chat that only shows cards does not carry it.
export const loadSession = (): Promise<typeof import("./session")> => import("./session");
