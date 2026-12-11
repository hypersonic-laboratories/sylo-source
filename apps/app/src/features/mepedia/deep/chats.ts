/**
 * Which files of an archive are conversations, and how one is read: the shapes of the conversation exports (./formats), by the file's name alone to
 * pick it and by its shape to say whose it is.
 *
 *   isWanted("conversations-001.json")    // true: worth opening
 *   take(text, "conversations-001.json")  // { service, talks, memory, messages } | undefined
 */
import { type ReadOptions, type Taken, takeJson, takeJsonLines } from "./formats";

/** The files of an archive that hold what the person wrote, wherever they lie in it. */
const WANTED = [
  /(^|\/)conversations(-\d+)?\.json$/iu,
  /(^|\/)memories(-\d+)?\/[^/]+\.json$/iu,
  /(^|\/)memories(-\d+)?\.json$/iu,
  /(^|\/)design_chats\/[^/]+\.json$/iu,
  /(^|\/)gemini apps\/myactivity\.json$/iu,
  /(^|\/)[^/]+\.jsonl$/iu,
];

export const isWanted = (name: string): boolean => !name.startsWith("__MACOSX/") && WANTED.some((each) => each.test(name));

export function take(text: string, name: string, options: ReadOptions = {}): Taken | undefined {
  if (/\.jsonl$/iu.test(name)) return takeJsonLines(text, options);
  try {
    return takeJson(JSON.parse(text), options);
  } catch {
    // a Hermes file with a different ending, or not JSON at all
    return takeJsonLines(text, options);
  }
}
