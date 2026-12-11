// What a store tells of its pages as it changes them, for the devices to be told in turn (client protocol, rule 190): ids and numbers alone.

/**
 * Told of each page a store kept, changed or removed, from inside the step that did it: the page's id, and for a removal the version it
 * took. The step may still be undone after (its transaction rolled back), so whoever is told reads the page again before saying anything
 * of it. Never a word, a title or an address.
 */
export type PageWatch = (id: string, gone?: number) => void;
