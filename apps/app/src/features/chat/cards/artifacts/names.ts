/** File names for a document taken out of the app. */

/** A name a file system takes: the title without what it refuses, kept readable. */
export const fileName = (title: string, ext: string) =>
  `${
    title
      .replace(/[\\/:*?"<>|]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .replace(/[\uD800-\uDBFF]$/, "") || "Document"
  }.${ext}`;
