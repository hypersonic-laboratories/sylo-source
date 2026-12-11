/**
 * A page as an encyclopedia article (the founder's brief: "how Wikipedia handles it"): the type of
 * its headings and the way its lead turns names into links.
 *
 * Type: the title and section headings are set in the system serif (New York on Apple platforms,
 * Noto Serif on Android, Georgia on the web where New York isn't installed), Wikipedia's tell: you
 * are reading an encyclopedia now. Everything else stays in the system sans (body, labels
 * and chrome never change family), so the serif means "an article", nowhere else.
 *
 * Links (Wikipedia's rule): another page's name links on its FIRST mention in the lead, never again;
 * the page's own name is bold on its first mention, as an article opens. A sentence can also link a
 * phrase on purpose (`links`), to a page or to a thing in Things ("passport renewal").
 */
import { t } from "@lingui/core/macro";
import { Platform } from "react-native";
import { dayWords } from "../things/time";
import type { PageEntry } from "./pages/source";
import { isImport } from "./refs";
import { type Source, YOU } from "./types";
import { factWords } from "./words";

const SERIF = Platform.select({ ios: "ui-serif", android: "serif", default: 'ui-serif, "New York", Georgia, "Times New Roman", serif' });

/** The article's title: serif 32/38, regular (an encyclopedia's title is set, not shouted). */
export const ARTICLE_TITLE = { fontFamily: SERIF, fontSize: 32, lineHeight: 38, fontWeight: "400" as const };
/** A section heading: serif 22/28. */
export const SECTION_TITLE = { fontFamily: SERIF, fontSize: 22, lineHeight: 28, fontWeight: "400" as const };
/** The web article's title: serif 44/52 (a desktop page's title, set, not shouted). */
export const ARTICLE_TITLE_WIDE = { fontFamily: SERIF, fontSize: 44, lineHeight: 52, fontWeight: "400" as const };
/**
 * The encyclopedia's own small labels on the web article (MEPEDIA, the connections' kinds, ABOUT THIS
 * PAGE): the serif in small caps, as an encyclopedia sets them (the founder's reference). The one
 * place small caps are used; the design's ban on caps eyebrows is about shouted, tracked sans.
 */
export const SMALL_CAPS = {
  fontFamily: SERIF,
  fontSize: 14,
  lineHeight: 18,
  fontWeight: "600" as const,
  fontVariant: ["small-caps" as const],
  letterSpacing: 0.8,
};
export const WORDMARK = {
  fontFamily: SERIF,
  fontSize: 19,
  lineHeight: 22,
  fontWeight: "600" as const,
  fontVariant: ["small-caps" as const],
  letterSpacing: 1.6,
};

/** The infobox's title: serif 20/25, centred over its picture. */
export const BOX_TITLE = { fontFamily: SERIF, fontSize: 20, lineHeight: 25, fontWeight: "400" as const };
/** A page's name in the web's panel beside the map: serif 28/34, the article's voice a step smaller. */
export const PANEL_TITLE = { fontFamily: SERIF, fontSize: 28, lineHeight: 34, fontWeight: "400" as const };
/**
 * How far each serif title grows with Dynamic Type (pass as `maxFontSizeMultiplier`): to the size its
 * iOS text style reaches at AX5 (largeTitle 60, title2 56, title3 55), as the type tokens are capped.
 * Uncapped, React Native's one multiplier made the title 114 pt at AX5 and "Maya" filled the screen.
 */
export const TITLE_MAX = { article: 60 / 32, section: 56 / 22, box: 55 / 20, panel: 58 / 28 };

/** A run of the lead: plain, the page's own name (bold), or a link to a page or a thing. */
export type Run = { text: string; bold?: boolean; page?: string; thing?: string };

type Match = { at: number; end: number; run: Run };

const WORD = /[A-Za-z0-9]/;

/** Every whole-word place `phrase` occurs in `text` (no match inside a longer word). */
function find(text: string, phrase: string): number[] {
  const out: number[] = [];
  let from = 0;
  for (;;) {
    const i = text.indexOf(phrase, from);
    if (i < 0) return out;
    const before = text[i - 1];
    const after = text[i + phrase.length];
    if ((!before || !WORD.test(before)) && (!after || !WORD.test(after))) out.push(i);
    from = i + 1;
  }
}

/**
 * The lead as runs, one array per sentence. Other pages' names (and short names) link on their first
 * mention across the whole lead; a sentence's own `links` always link; the page's name is bold once.
 */
export function leadRuns(page: Pick<PageEntry, "id" | "name" | "lead">, pages: readonly Pick<PageEntry, "id" | "name" | "short">[]): Run[][] {
  const names = pages
    .filter((p) => p.id !== page.id && p.id !== YOU)
    .flatMap((p) => [p.name, ...(p.short ? [p.short] : [])].map((name) => ({ name, page: p.id })))
    // longest first, so "Maya’s birthday" wins over "Maya"
    .sort((a, b) => b.name.length - a.name.length);
  const linked = new Set<string>();
  let bolded = false;

  return (page.lead ?? []).map((sentence) => {
    const text = sentence.text;
    const found: Match[] = [];
    for (const l of sentence.links ?? []) {
      const at = find(text, l.phrase)[0];
      if (at !== undefined) found.push({ at, end: at + l.phrase.length, run: { text: l.phrase, page: l.page, thing: l.thing } });
    }
    if (!bolded) {
      const at = find(text, page.name)[0];
      if (at !== undefined) found.push({ at, end: at + page.name.length, run: { text: page.name, bold: true } });
    }
    for (const n of names) {
      if (linked.has(n.page)) continue;
      const at = find(text, n.name)[0];
      if (at !== undefined) found.push({ at, end: at + n.name.length, run: { text: n.name, page: n.page } });
    }
    // earliest first; on a tie the longer phrase; anything overlapping a kept match is dropped
    found.sort((a, b) => a.at - b.at || b.end - a.end);
    const kept: Match[] = [];
    for (const m of found) if (!kept.length || m.at >= kept[kept.length - 1].end) kept.push(m);

    const runs: Run[] = [];
    let i = 0;
    for (const m of kept) {
      if (m.at > i) runs.push({ text: text.slice(i, m.at) });
      runs.push(m.run);
      if (m.run.bold) bolded = true;
      if (m.run.page) linked.add(m.run.page);
      i = m.end;
    }
    if (i < text.length) runs.push({ text: text.slice(i) });
    return runs;
  });
}

/**
 * A reference, as the article's list sets it (the founder's reference: "Email · Sep 26, 2026 · A note
 * about …", the quoted line, Open): what kind of source, its date, its title, and its words.
 */
export function referenceParts(s: Source, now: number): { type: string; date: string; title: string; quote?: string; mark?: string; unquoted?: boolean } {
  const date = dayWords(s.at, now);
  const app = s.kind === "app" ? s.app : "";
  const was = s.kind === "you" && s.was ? factWords(s.was, now) : "";
  switch (s.kind) {
    case "chat":
      return { type: t`Chat`, date, title: t`What you told me`, quote: factWords(s.quote, now), mark: factWords(s.mark, now) };
    case "errand":
      return { type: s.site ?? t`Errand`, date, title: s.thing ? `${s.task} · ${s.thing}` : s.task };
    case "app":
      return isImport(s) ? { type: s.app, date, title: t`Imported memories` } : { type: t`Your ${app}`, date, title: s.item };
    case "you":
      return s.was
        ? { type: t`You`, date, title: t`Your correction`, quote: t`It said: “${was}”`, unquoted: true }
        : { type: t`You`, date, title: t`You added this` };
  }
}
