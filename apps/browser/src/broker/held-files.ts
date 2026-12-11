// An upload of several files to one field (the browser-box spec, rule 142, change `hard-widgets`), as the box and the extension both take it: the files
// that came before the last, held until the last one comes and the field is given them all.
import { refused } from "./calls.ts";

export class HeldFiles<T> {
  #held: { readonly field: string; readonly items: T[] } | undefined;

  /** Part 1 of a file: a `first` begins again, and a `next` or `last` that doesn't follow its own field's files is `out_of_order`, dropping them. */
  started(several: unknown, field: string): void {
    if (several === "first") {
      this.#held = { field, items: [] };
    } else if ((several === "next" || several === "last") && this.#held?.field !== field) {
      this.#held = undefined;
      throw refused("out_of_order");
    }
  }

  /** A whole file: for a `first` or `next`, kept, with how many are held now; else the files that came before it, which the field gets with it. */
  async whole(several: unknown, field: string, item: () => Promise<T>): Promise<{ readonly held: number } | { readonly before: readonly T[] }> {
    if (several !== "first" && several !== "next") {
      const before = several === "last" ? (this.#held?.items ?? []) : [];
      this.#held = undefined;
      return { before };
    }
    const held = this.#held;
    if (held?.field !== field) {
      throw refused("out_of_order");
    }
    held.items.push(await item());
    return { held: held.items.length };
  }

  clear(): void {
    this.#held = undefined;
  }
}
