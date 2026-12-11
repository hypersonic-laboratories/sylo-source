/** The most a thumbnail's address may be (a 384 px JPEG is tens of kilobytes): a larger one is not taken. */
export const THUMB_URI_MAX = 400_000;
const PREFIX = "data:image/jpeg;base64,";
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A picture address a page's markup could not have made up: a small JPEG as base64 and nothing else. */
export function isThumbUri(value: unknown): value is string {
  return typeof value === "string" && value.length <= THUMB_URI_MAX && value.startsWith(PREFIX) && BASE64.test(value.slice(PREFIX.length));
}

/**
 * What the thumbnailer's document answered, as the app takes it: `{ uri }` for the picture, `{ uri: undefined }` for a page it could not draw, and null for
 * anything that is not its answer to this job (another job's, another shape, a message that is not JSON): dropped.
 */
export function thumbAnswer(data: unknown, id: string): { uri: string | undefined } | null {
  let message: unknown = data;
  if (typeof data === "string") {
    try {
      message = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (typeof message !== "object" || message === null) return null;
  const answer = message as { id?: unknown; ok?: unknown; uri?: unknown };
  if (answer.id !== id) return null;
  return answer.ok === true && isThumbUri(answer.uri) ? { uri: answer.uri } : { uri: undefined };
}
