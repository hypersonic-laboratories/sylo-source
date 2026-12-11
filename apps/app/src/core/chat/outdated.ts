// The chat's word that this app was refused as too old to speak to its Sylo (the client protocol's `unsupported_version`, or a home's
// `home_update_needed`, rule 957): the chat stops and asks for an update, and whoever listens hears it once per refusal. The desktop window
// listens (nav/desktop.web.ts): on the Mac that hosts your Sylo, its agent then updates the app itself (home spec, rule 49). Nothing here
// holds anything of the person's.

type Listener = () => void;

const listeners = new Set<Listener>();

/** Calls `listener` at each refusal; gives the way to stop. */
export function onOutdated(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The chat was refused as too old. */
export function tellOutdated(): void {
  for (const listener of listeners) {
    listener();
  }
}
