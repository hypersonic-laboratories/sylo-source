// What a frame lays out but does not show, read for its observation (change `eyes-and-hands`): its fully transparent elements, and its fields drawn as dots
// (`-webkit-text-security`), whose values stay hidden as a password's (rule 69). Fixed scripts of the broker's in a world of its own (rule 39), reading only.

/** The world the scans run in. */
export const SHOWN_WORLD = "sylo-shown";
/** The most transparent elements one scan names, so a page can't make the box describe without end; past it, their words are listed as before. */
export const MAX_TRANSPARENT_ELEMENTS = 64;

/**
 * The transparent scan: the elements with words or pictures that are laid out (they have a box) but drawn fully transparent, outermost first, through open
 * shadow roots; the subtree of one found is not walked, as all of it is unseen. At most `MAX_TRANSPARENT_ELEMENTS`.
 */
export const TRANSPARENT_SCRIPT = `(() => {
  const found = [];
  const roots = [document];
  for (let at = 0; at < roots.length && found.length < ${MAX_TRANSPARENT_ELEMENTS}; at += 1) {
    const walker = document.createTreeWalker(roots[at], NodeFilter.SHOW_ELEMENT, {
      acceptNode(element) {
        if (found.length >= ${MAX_TRANSPARENT_ELEMENTS}) { return NodeFilter.FILTER_REJECT; }
        if (element.shadowRoot) { roots.push(element.shadowRoot); }
        if (getComputedStyle(element).opacity === "0" && element.getClientRects().length > 0) {
          if ((element.textContent || "").trim() !== "" || element.querySelector("img, svg, [role]") !== null) { found.push(element); }
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode() !== null) {}
  }
  return found;
})()`;

/**
 * The dotted scan, apart from the transparent one and with no bound of its own, as a value it misses would be written: every input, text area and editable
 * region the page draws as dots, in the whole document and its open shadow roots, a transparent part of it included.
 */
export const DOTTED_SCRIPT = `(() => {
  const found = [];
  const roots = [document];
  for (let at = 0; at < roots.length; at += 1) {
    const walker = document.createTreeWalker(roots[at], NodeFilter.SHOW_ELEMENT);
    for (let element = walker.nextNode(); element !== null; element = walker.nextNode()) {
      if (element.shadowRoot) { roots.push(element.shadowRoot); }
      const field = element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable === true;
      if (field && (getComputedStyle(element).getPropertyValue("-webkit-text-security") || "none") !== "none") { found.push(element); }
    }
  }
  return found;
})()`;

/** The elements of a scan's answer as `Runtime.getProperties` lists them, by their objects, in order. */
export function scannedElements(listed: readonly { readonly name: string; readonly value?: { readonly objectId?: string } }[]): string[] {
  return listed
    .filter((each) => /^\d+$/u.test(each.name) && each.value?.objectId !== undefined)
    .toSorted((a, b) => Number(a.name) - Number(b.name))
    .map((each) => each.value?.objectId ?? "");
}

/** A DOM node as `DOM.describeNode` answers it, with its children when asked for their depth. */
export interface DescribedTree {
  readonly backendNodeId: number;
  readonly children?: readonly DescribedTree[];
  readonly shadowRoots?: readonly DescribedTree[];
  readonly contentDocument?: DescribedTree;
}

/** Every DOM node of a described subtree, the root included, by its backend id: what the observation does not show of a transparent element. */
export function subtreeIds(tree: DescribedTree, into: Set<number> = new Set()): Set<number> {
  const stack: DescribedTree[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as DescribedTree;
    into.add(node.backendNodeId);
    stack.push(...(node.children ?? []), ...(node.shadowRoots ?? []));
  }
  return into;
}
