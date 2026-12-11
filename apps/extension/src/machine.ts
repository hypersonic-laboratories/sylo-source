// Which computer this is (client protocol rule 825): the id the Sylo app on this Mac keeps for the account, asked for through Chrome's native
// messaging, so the Mac's card in the Computers tab lists this browser as running on it. The extension never makes one itself: with no app, no
// host manifest or any answer but an id, it says none, which is what it said before, and the link does not wait on it for long.

/** The native messaging host the Sylo app registers in Chrome (apps/desktop `browser_manifest`). */
export const MACHINE_HOST = "im.sylo.machine";
/** How long the answer is waited for; a host that is not answering must not hold the link's admission. */
export const MACHINE_WAIT_MS = 3000;
/** The shape of an id in the client protocol. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Chrome's `runtime.sendNativeMessage`, narrowed to what is called. */
export type AskHost = (host: string, message: object) => Promise<unknown>;

/** The id the app keeps for `account` (base64url, as the pairing kept it), or undefined when there is none to give. Never throws. */
export async function machineOf(account: string, ask: AskHost = chromeAsk, wait = MACHINE_WAIT_MS): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), wait);
  });
  try {
    const answer = await Promise.race([ask(MACHINE_HOST, { v: 1, type: "machine", account }), late]);
    return idIn(answer);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The id an answer holds: exactly `{ v: 1, machine: <id> }`; any other answer, an error among them, holds none. */
export function idIn(answer: unknown): string | undefined {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    return undefined;
  }
  const members = Object.keys(answer);
  const { v, machine } = answer as Record<string, unknown>;
  return members.length === 2 && v === 1 && typeof machine === "string" && ID.test(machine) ? machine : undefined;
}

/** The name of this computer as the app on it reads it from the system, or undefined when there is no app, none answers or the answer is not a name. Never throws. */
export async function computerOf(ask: AskHost = chromeAsk, wait = MACHINE_WAIT_MS): Promise<string | undefined> {
  const answer = await askWithin(ask, { v: 1, type: "computer" }, wait);
  return nameIn(answer);
}

/** The exact answer holding a name: `{ v: 1, name }`, and `name` one line of up to 64 code points with no control or direction character (the joiners an emoji name holds are kept, and `cleanName` takes the invisible ones out). */
export function nameIn(answer: unknown): string | undefined {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    return undefined;
  }
  const { v, name } = answer as Record<string, unknown>;
  const text = typeof name === "string" ? name.trim() : "";
  return Object.keys(answer).length === 2 &&
    v === 1 &&
    text !== "" &&
    [...text].length <= 64 &&
    !/[\p{Cc}\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(text)
    ? text
    : undefined;
}

/**
 * What the app said of a code handed to it: `running` (it holds the code and raises the approval on this computer), `closed` (it is not running, and
 * kept nothing), `elsewhere` (an app runs on this computer, but it connects to another Sylo than this extension does, so it kept nothing),
 * `unnamed` (Chrome found a host manifest of a Sylo app but it does not name this extension: the app is there but has not yet found it, or is older, or
 * not set up), `absent` (Chrome has no such host: no app, or one that has not yet made its host known to this Chrome), or `none` (a host that did not
 * answer in time, or answered anything else).
 */
export type JoinAnswer = "running" | "closed" | "elsewhere" | "unnamed" | "absent" | "none";

/** Chrome's errors for a host it will not start for this extension: not registered at all, or registered and not naming this extension. */
const NOT_FOUND = /not found/i;
const FORBIDDEN = /forbidden/i;

/**
 * The code of a pairing the extension is showing (ten symbols, no hyphen), handed to the app on this computer so it can ask the person to approve, with
 * the environment this extension pairs with (`env`: staging, local), so that an app on this computer that connects to another says so instead of taking a
 * code it can't use. A host that does not know the environment (an app older than the extension) says it can't answer, and is asked as it always was.
 * Never throws.
 */
export async function joinOf(code: string, ask: AskHost = chromeAsk, wait = MACHINE_WAIT_MS, env?: string): Promise<JoinAnswer> {
  const first = await joinAsk({ v: 1, type: "join", code, ...(env === undefined ? {} : { env }) }, ask, wait);
  if (first === "refused" && env !== undefined) {
    const again = await joinAsk({ v: 1, type: "join", code }, ask, wait);
    return again === "refused" ? "none" : again;
  }
  return first === "refused" ? "none" : first;
}

async function joinAsk(message: object, ask: AskHost, wait: number): Promise<JoinAnswer | "refused"> {
  try {
    return joinAnswerOf(await askWithin(ask, message, wait, true));
  } catch (error) {
    return noHostOf(error instanceof Error ? error.message : String(error));
  }
}

/** What Chrome's error for a host it did not start says of the app: one it found but will not start for this extension, one that is not there, or neither. */
function noHostOf(text: string): "unnamed" | "absent" | "none" {
  if (FORBIDDEN.test(text)) {
    return "unnamed";
  }
  return NOT_FOUND.test(text) ? "absent" : "none";
}

/** The answer to a join: exactly `{ v: 1, app }` with one of the words, or `{ v: 1, error: "unavailable" }` (`refused`); any other answer is none. */
function joinAnswerOf(answer: unknown): JoinAnswer | "refused" {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer) || Object.keys(answer).length !== 2) {
    return "none";
  }
  const { v, app, error } = answer as Record<string, unknown>;
  if (v !== 1) {
    return "none";
  }
  if (error === "unavailable") {
    return "refused";
  }
  return app === "running" || app === "closed" || app === "elsewhere" ? app : "none";
}

/**
 * Asks the app on this computer to wake (client protocol rule 825's fourth message), because a sign-in is waiting on the Vault and the app is the device
 * that answers it here: the host opens the app hidden when it is not running. Nothing but the type goes (no account, site, run or secret), and no answer
 * is taken: running, opened, `unavailable`, no host manifest, a host that hangs or throws all come to the same, nothing. Resolves, never rejects, and is
 * never waited on by what asks it.
 */
export async function wakeOf(ask: AskHost = chromeAsk, wait = MACHINE_WAIT_MS): Promise<void> {
  await askWithin(ask, { v: 1, type: "wake" }, wait);
}

async function askWithin(ask: AskHost, message: object, wait: number, rejects = false): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), wait);
  });
  try {
    return await Promise.race([ask(MACHINE_HOST, message), late]);
  } catch (error) {
    if (rejects) {
      throw error;
    }
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function chromeAsk(host: string, message: object): Promise<unknown> {
  return chrome.runtime.sendNativeMessage(host, message);
}
