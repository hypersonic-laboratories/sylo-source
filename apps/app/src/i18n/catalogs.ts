/**
 * Each language's compiled catalog (./catalog-<language>.ts), brought in when it is first shown. The phones (and the tests) have all three in the bundle; a
 * phone evaluates an import where it is first used (inline requires), so only the language a person sees is parsed. The web's file (./catalogs.web.ts) fetches
 * Korean and Spanish. A new area is added in each language's file.
 */
import type { Messages } from "@lingui/core";

import { messages as en } from "./catalog-en";
import { messages as es } from "./catalog-es";
import { messages as ko } from "./catalog-ko";
import type { Locale } from "./locales";

/** `locale`'s catalog: at once here; the web's file may answer with its download. */
export function catalogOf(locale: Locale): Messages | Promise<Messages> {
  return locale === "ko" ? ko : locale === "es" ? es : en;
}
