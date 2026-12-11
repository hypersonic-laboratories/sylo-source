// The connection to your Sylo as the developer screen says it: open or not and since when, how it last closed, and the minors each side
// named. Kept apart from the chat's own state, which says only what the conversation needs.

export interface LinkFacts {
  /** `never` until the first connection of this launch opens. Open means its `welcome` came: messages go straight out. */
  readonly state: "never" | "open" | "closed";
  readonly since: number | undefined;
  /** The last close's code, and whether the app closed it (the background, a dead connection) or your Sylo or the network did. */
  readonly closeCode: number | undefined;
  readonly closedByApp: boolean | undefined;
  /** The minor this app offered in its latest `hello`. */
  readonly helloMinor: number | undefined;
  /** The minor the latest `welcome` said the connection speaks. */
  readonly welcomeMinor: number | undefined;
  /** The highest minor your Sylo speaks, once a connection's `welcome` said it. */
  readonly syloMinor: number | undefined;
  /** Your Sylo speaks a newer major version than this app. */
  readonly isOutdated: boolean;
}

const START: LinkFacts = Object.freeze({
  state: "never",
  since: undefined,
  closeCode: undefined,
  closedByApp: undefined,
  helloMinor: undefined,
  welcomeMinor: undefined,
  syloMinor: undefined,
  isOutdated: false,
});

export class LinkWatch {
  #facts: LinkFacts = START;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): LinkFacts => this.#facts;

  update(patch: Partial<LinkFacts>): void {
    this.#facts = Object.freeze({ ...this.#facts, ...patch });
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** The app's one connection to your Sylo, as the screen reads it. */
export const linkWatch = new LinkWatch();
