/** What an app's sealed folder shows (client protocol, the app's own folder): its files, viewable, and how many it keeps; its saved items and settings only by size. */

export type AppFolderFile = { id?: string; name: string; kind: "image" | "pdf" | "text" | "sheet" | "audio" | "html" | "other"; bytes: number; at: number };

/** The biggest of an app's files, largest first, and how many it keeps in all. */
export type AppFolder = { files: readonly AppFolderFile[]; count: number };
