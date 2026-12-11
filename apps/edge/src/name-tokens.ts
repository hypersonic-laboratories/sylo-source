// The move of the pages the seed wrote with the names in them to the names as tokens (`@sylo/mepedia/names`): the person's own page and the primary Sylo's
// say the person and the Sylo by name, and keep `{user}` and `{sylo}` in their place when the operator has the tokens on (`NAME_TOKENS`), so a rename in
// Settings changes both at once. Pages the seed writes from now on are kept that way as it writes them; this moves the ones it wrote before.
//
// - Only the seed's own pages: the seed says which (`MepediaSeed.tokenForms`), each still exactly what it wrote, with the same article as a template of
//   tokens. A page the person or the article pass wrote since, and every note, is never read or touched: what they wrote is kept as they wrote it.
// - The words as read are the same before and after, so no page gets a new version, no device is told, and a page's own time stays. Only the sealed copy
//   changes.
// - Never started by the server's own work: it runs only when the operator sets `NAMES_MIGRATE` on the Worker, `dry` (counts only, nothing written) or
//   `apply`, and only while `NAME_TOKENS` is on, at a wake with the keys held. Unset it is off. `apply` is once per store: the pass keeps a marker under
//   the store's own marker. `dry` is counted once per store too, its marker kept the same way, so a wake does not count again. Without a name to read
//   there is nothing to move, and no marker is kept.
// - Counts, never a word, an id or a name, reach the log.

import type { OwnNames } from "@sylo/mepedia/names";

import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked, type SeededTemplate } from "./sealed-store.ts";
import type { KeptValues } from "./turn-names.ts";

/** The bindings the operator sets: `NAMES_MIGRATE` is `dry` to count or `apply` to move, anything else or none is off; `NAME_TOKENS` is `on` to write tokens. */
export interface NameTokensEnv {
  readonly NAMES_MIGRATE?: string;
  readonly NAME_TOKENS?: string;
}

/** Whether the operator has writing the names as tokens on: anything but `on` is off, which is the default. */
export function nameTokensOn(env: NameTokensEnv): boolean {
  return env.NAME_TOKENS === "on";
}

/** The markers that the pass is done for this store, and that the count was made: the store's marker, nothing else. */
const DONE_KEY = "names.tokenised";
const DRIED_KEY = "names.dried";

/** What a pass counted: counts alone. */
export interface Tokenised {
  readonly mode: "dry" | "apply";
  readonly pages: number;
  /** The seed's pages looked at. */
  readonly seen: number;
}

export interface NameTokensHost {
  /** The store's step (`SealedStore.names`); absent for a store that keeps no names as tokens. */
  readonly store: { readonly tokenisePages: (apply: boolean, wanted: readonly SeededTemplate[]) => number };
  /** The seed's own pages, each with its template of tokens (`MepediaSeed.tokenForms`). */
  readonly seeded: () => Promise<readonly SeededTemplate[]>;
  /** The names held now. */
  readonly names: () => OwnNames;
  readonly kept: KeptValues;
  /** The marker of the store the note ids belong to (rule 138). */
  readonly marker: () => string;
  /** Runs `task` in the order frames are handled: every read and write of the store goes through it. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly ready: () => boolean;
  readonly log?: Log;
  readonly failed: (error: unknown) => void;
}

export class NameTokens {
  readonly #host: NameTokensHost;
  readonly #log: Log;
  #running = false;

  constructor(host: NameTokensHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** At a wake with keys: does what the operator asked, once per store; nothing when `mode` is not one of the two or the tokens are not on. */
  async wake(mode: string | undefined, tokens: boolean): Promise<void> {
    if ((mode !== "dry" && mode !== "apply") || !tokens || this.#running || !this.#host.ready() || this.#done(mode)) {
      return;
    }
    const { person, sylo } = this.#host.names();
    if ((person ?? "").trim() === "" && (sylo ?? "").trim() === "") {
      // nothing to read as a name yet: neither counted nor marked
      this.#log("names.tokenise", { skipped: 1 });
      return;
    }
    this.#running = true;
    try {
      const done = await this.run(mode);
      this.#log("names.tokenise", { dry: done.mode === "dry" ? 1 : 0, pages: done.pages, seen: done.seen });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#log("names.tokenise", { outcome: "failed" });
        this.#host.failed(error);
      }
    } finally {
      this.#running = false;
    }
  }

  /** Whether the pass `mode` asks for was made already for this store: its marker is the store's own. */
  #done(mode: "dry" | "apply"): boolean {
    return this.#host.kept.get(mode === "apply" ? DONE_KEY : DRIED_KEY) === this.#host.marker();
  }

  /** One pass, in one step among the object's changes. `dry` reads and counts; `apply` moves what the seed wrote and marks the store done. */
  async run(mode: "dry" | "apply"): Promise<Tokenised> {
    const apply = mode === "apply";
    const { pages, seen } = await this.#host.serialize(async () => {
      const wanted = await this.#host.seeded();
      return { pages: this.#host.store.tokenisePages(apply, wanted), seen: wanted.length };
    });
    this.#host.kept.put(apply ? DONE_KEY : DRIED_KEY, this.#host.marker());
    return { mode, pages, seen };
  }
}
