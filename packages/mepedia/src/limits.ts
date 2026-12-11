// Every bound an article is held to, named, for the write gate and the reader alike. Sizes are UTF-8 bytes, because the budgets downstream
// (storage, the wire, a read handed to the model) are byte budgets.

/** Above this an article is long enough that the writer is told so: usually two subjects sharing one page. Not a refusal. */
export const ARTICLE_NOTICE_BYTES = 32 * 1024;

/** The ceiling: a write that would make an article longer than this is refused, never compacted, since compacting rewrites someone's words. */
export const ARTICLE_MAX_BYTES = 128 * 1024;

/** Infobox rows past this are noise in a rail. The article still holds every fact; only the rail is cut. */
export const INFOBOX_ROW_LIMIT = 24;

/** A slug's longest form, in characters (a slug is ASCII, so bytes too). */
export const SLUG_MAX_LENGTH = 80;

export interface ArticleSize {
  readonly bytes: number;
  /** At or over `ARTICLE_NOTICE_BYTES`: worth telling the writer. */
  readonly long: boolean;
  /** Over `ARTICLE_MAX_BYTES`: the write gate refuses it. */
  readonly tooLarge: boolean;
}

export function articleSize(article: string): ArticleSize {
  const bytes = utf8Length(article);
  return { bytes, long: bytes >= ARTICLE_NOTICE_BYTES, tooLarge: bytes > ARTICLE_MAX_BYTES };
}

/** UTF-8 length without an encoder, so the package needs no runtime global. A lone surrogate counts as the three bytes U+FFFD takes. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    if (point < 0x80) {
      bytes += 1;
    } else if (point < 0x800) {
      bytes += 2;
    } else if (point < 0x10000) {
      bytes += 3;
    } else {
      bytes += 4;
    }
  }
  return bytes;
}
