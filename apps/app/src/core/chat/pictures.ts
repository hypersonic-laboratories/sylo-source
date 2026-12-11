// A picture your Sylo made, as the app holds it (client protocol, rules 910 to 914): the body `artifact_get` answers is the WebP in base64 text, which a
// card draws from a data address and a file export decodes. Pure, so it is tested without the app; the cache and the screens are in
// features/chat/cards/artifacts/picture-cache.ts.
//
//   pictureUri(text)          // "data:image/webp;base64,…" for a body that is base64, else undefined
//   pictureBytes(text)        // the WebP's bytes, else undefined
//   pictureSizeOf(excerpt)    // { width, height } from the ref's excerpt; a square when it says none
//   createPacer(...)          // spaces the reads of bodies under the connection's 30 a minute (rule 438)

import { decodeBase64url } from "@sylo/protocol/base64url";
import { readPictureSize } from "@sylo/protocol/client/artifacts";

/** Standard base64, padded or not: nothing else is ever put in a data address, so a body can't close the address and add to it. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function pictureUri(text: string): string | undefined {
  return BASE64.test(text) ? `data:image/webp;base64,${text}` : undefined;
}

export function pictureBytes(text: string): Uint8Array | undefined {
  if (!BASE64.test(text)) {
    return undefined;
  }
  return decodeBase64url(text.replace(/=+$/u, "").replaceAll("+", "-").replaceAll("/", "_"));
}

/** What a card draws a picture in before its body is there: the size its excerpt says, else a square. */
export function pictureSizeOf(excerpt: string): { readonly width: number; readonly height: number } {
  return readPictureSize(excerpt) ?? { width: 1, height: 1 };
}

/** The bytes of a picture's file, from the size of its base64 body (`bytes` counts the text, four characters to three bytes). */
export const pictureFileBytes = (bodyBytes: number): number => Math.floor((bodyBytes * 3) / 4);

export type Pacer = () => Promise<void>;

/**
 * Lets `limit` reads through in any `windowMs`, in the order asked: each caller waits its turn and then for room. The connection refuses a 31st read
 * of a minute, and a Library or a chat of pictures asks for many at once.
 */
export function createPacer(options: {
  readonly limit: number;
  readonly windowMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}): Pacer {
  const sent: number[] = [];
  let tail: Promise<void> = Promise.resolve();
  const turn = async (): Promise<void> => {
    for (;;) {
      const now = options.now();
      while (sent.length > 0 && now - (sent[0] ?? 0) >= options.windowMs) {
        sent.shift();
      }
      if (sent.length < options.limit) {
        sent.push(now);
        return;
      }
      await options.sleep(options.windowMs - (now - (sent[0] ?? 0)) + 1);
    }
  };
  return () => {
    const mine = tail.then(turn);
    tail = mine.catch(() => undefined);
    return mine;
  };
}
