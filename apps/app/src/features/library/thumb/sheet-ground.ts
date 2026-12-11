import type { FileType } from "@/core/files/kind";

/**
 * Whether a text file's first lines are drawn on paper (the light scheme's sheet, as a document's page is) and not on the theme's own sheet: words and
 * tables are paper, code and JSON are the theme's. In dark the theme's sheet is near black, and a plain text file drawn on it reads as a dark square.
 */
export const textOnPaper = (type: FileType): boolean => type === "text" || type === "csv";
