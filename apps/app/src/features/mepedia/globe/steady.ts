/**
 * The pages the globe is made from, kept the same list while nothing the globe draws has changed.
 *
 * Why: the pages a build with a backend works out (../pages/noted) are a new list each time the notes or the articles move, and the
 * articles move often while Mepedia is open: they are listed fifty at a time and the first pages' articles are read ahead, a few at a
 * time, each read a change. Every new list made a new globe model (./model), and on the phones a new model is a new picture worklet and
 * new gesture callbacks: the whole model copied to the UI thread again and the hands' handlers swapped, mid-drag, each time an article
 * came in. The globe draws only a page's id, kind, name, ring, role, picture, importance and links, and finds its picture by the id your Sylo gave it, so a list that differs in nothing of
 * those (an article's lead read, a fact's source, a newer preview) is the list it had.
 *
 *   steadyPages(kept, next)   // `kept` back where the globe would draw `next` the same, else `next`
 *   sameForGlobe(a, b)        // whether two lists draw the same globe
 *
 * Pure: ./model holds the list it kept and asks this each time the pages change.
 */
import type { PageEntry } from "../pages/source";

/** Whether the globe draws these two pages alike (./model and ./nodes read nothing else of a page). */
function samePage(a: PageEntry, b: PageEntry): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.kind !== b.kind ||
    a.name !== b.name ||
    a.short !== b.short ||
    a.ring !== b.ring ||
    a.indexOnly !== b.indexOnly ||
    a.role !== b.role ||
    a.second !== b.second ||
    a.importance !== b.importance ||
    a.serverId !== b.serverId ||
    a.photo?.file !== b.photo?.file ||
    a.links.length !== b.links.length
  )
    return false;
  for (let i = 0; i < a.links.length; i++) if (a.links[i].to !== b.links[i].to) return false;
  return true;
}

/** Whether two lists of pages draw the same globe: the same pages, in the same order, alike in all the globe draws. */
export function sameForGlobe(a: readonly PageEntry[], b: readonly PageEntry[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!samePage(a[i], b[i])) return false;
  return true;
}

/** The list the globe keeps: `kept` where `next` would draw it the same, else `next`. */
export function steadyPages(kept: readonly PageEntry[], next: readonly PageEntry[]): readonly PageEntry[] {
  return sameForGlobe(kept, next) ? kept : next;
}
