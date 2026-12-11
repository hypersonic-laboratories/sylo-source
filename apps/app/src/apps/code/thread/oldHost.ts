/** A computer whose Sylo cannot take a send by session id sends nothing: the words go back to the field, and the "Update Sylo" note above it says why. */
export function sendOrKeep(oldHost: boolean, words: string, draft: { set: (text: string) => void }, send: () => void): boolean {
  if (oldHost) {
    draft.set(words);
    return false;
  }
  send();
  return true;
}
