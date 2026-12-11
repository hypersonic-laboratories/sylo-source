// The ids your Sylo draws for what the model names back in a command line (a document's, a page's): `@sylo/protocol/ids`' rule, which no id
// starting with `-` passes, with the runtime's random source.
import { drawId as drawWith, type RandomBytes } from "@sylo/protocol/ids";

const RUNTIME: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/** A new id: 22 characters of base64url from sixteen random bytes, never starting with `-`. */
export function drawId(): string {
  return drawWith(RUNTIME);
}
