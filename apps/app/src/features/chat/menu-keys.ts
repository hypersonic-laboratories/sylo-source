// The keys of a menu on the web (./MenuRow.tsx menuKeys): apart from the DOM so the stepping is tested without a page.

/** Which item a key moves a menu's focus to, from item `at` (-1: none) of `count`: arrows wrap, Home and End go to the ends; null for any other key. */
export function menuStep(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return at < 0 ? 0 : (at + 1) % count;
    case "ArrowUp":
    case "ArrowLeft":
      return at < 0 ? count - 1 : (at - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
