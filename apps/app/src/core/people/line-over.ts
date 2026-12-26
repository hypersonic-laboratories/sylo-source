// Starting an account's line over (crypto objects spec, rule 357, "Starting over"; the chats spec, rule 18): a new first statement takes the place of a
// line that can't state its chain any more, or that the backend lost. Never the normal path, and never without the person: everyone who linked with them
// links again after it, so a screen that offers it must say that first. None does yet.
//
// A chat's log takes the new line only together with a newer talk card than the one it has. So an account that has a card makes its next one here, though
// its identity stays the same: before the statement goes out, or right after it where the backend holds no line, since it takes no card under none. Then
// the number the next card must be past is noted first (./talk-owed.ts), and a start that finds the note makes the card, whatever happened between.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { type Published, type PublishInput, publishFirst, publishRecord, readOwnRecord } from "./own-line.ts";
import type { TalkDevice, TalkInput, TalkLook, TalkNumber } from "./talk-keys.ts";
import { lookAndNote, newerOf, newestNoted, notePast } from "./talk-owed.ts";

export interface LineOverInput {
  readonly line: Omit<PublishInput, "beforeFirst">;
  /** This device's part in talk keys; undefined where it has none: an account with a talk card then starts its line over on another device. */
  readonly talk: Omit<TalkInput, "past"> | undefined;
}

/**
 * `started`: the new line stands, and `left` is what a later look at the start finishes, if anything. Otherwise nothing was replaced: `waiting` with why,
 * or what the look at the talk keys came to (./talk-keys.ts).
 */
export type LineOver =
  | { readonly state: "started"; readonly left?: Published | TalkLook }
  | Exclude<Published, { readonly state: "published" }>
  | Exclude<TalkLook, { readonly state: "ready" }>;

/** The newest talk card of the account, as far as this device can tell: the one served, checked on its own chain, or the newest it ever checked. */
async function newestCard(store: DeviceStore, device: TalkDevice, talk: Uint8Array | undefined): Promise<TalkNumber | undefined> {
  const served = talk === undefined ? undefined : device.checkCard(talk);
  const noted = await newestNoted(store, encodeBase64url(device.account()));
  return newerOf(noted, served?.ok === true ? { rotations: served.rotations, n: served.n } : undefined);
}

/**
 * What the look at the start does before it publishes a first statement by itself (`PublishInput.beforeFirst`), as a new phone does on an account whose
 * line the backend lost: an account with a talk card has it noted that its next one must follow.
 */
export function noteBeforeFirst(store: DeviceStore, device: TalkDevice): NonNullable<PublishInput["beforeFirst"]> {
  return async (talk) => {
    try {
      const newest = await newestCard(store, device, talk);
      if (newest !== undefined) {
        await notePast(store, encodeBase64url(device.account()), newest);
      }
      return true;
    } catch {
      return { why: "unavailable" };
    }
  };
}

interface Standing {
  /** The statement 0 the backend holds now; undefined where it holds no line. */
  readonly replaces: Uint8Array | undefined;
  readonly talk: Uint8Array | undefined;
}

/** The chain and the record as they stand, read before anything is signed; or why nothing can be. */
async function standingNow({ device, target, routes }: LineOverInput["line"]): Promise<Standing | Exclude<Published, { readonly state: "published" }>> {
  if (await device.rotationPending().catch(() => true)) {
    return { state: "waiting", why: "rotation" };
  }
  const chain = await routes.chain();
  if (chain === undefined || !(await device.adoptChain(chain))) {
    return { state: "waiting", why: chain === undefined ? "network" : "chain" };
  }
  const read = await readOwnRecord(target, device.account());
  if (!read.ok) {
    return { state: "waiting", why: read.code, ...(read.retryAfter === undefined ? {} : { again: read.retryAfter * 1000 }) };
  }
  return { replaces: read.line[0], talk: read.talk };
}

/** Starts the account's line over. The person's check comes first, so one they dismiss costs nothing; run again, it starts from what stands then. */
export async function startLineOver({ line, talk }: LineOverInput): Promise<LineOver> {
  const stands = await standingNow(line);
  if ("state" in stands) {
    return stands;
  }
  if (talk === undefined) {
    // a new line beside the card its chats have already would leave them on the old one
    return stands.talk === undefined ? goOut(line, stands) : { state: "update" };
  }
  let stopped: Exclude<TalkLook, { readonly state: "ready" }> | undefined;
  const beforeFirst: PublishInput["beforeFirst"] = async (served) => {
    const noted = await noteBeforeFirst(line.store, talk.device)(served);
    if (noted !== true || stands.replaces === undefined) {
      return noted;
    }
    const look = await lookAndNote(line.store, talk);
    stopped = look.state === "ready" ? undefined : look;
    return stopped === undefined ? true : { why: stopped.state };
  };
  const over = await goOut({ ...line, beforeFirst }, stands);
  if (stopped !== undefined || over.state !== "started") {
    return stopped ?? over;
  }
  // with no line held before, the card follows the statement
  const look = await lookAndNote(line.store, talk);
  return look.state === "ready" ? over : { state: "started", left: look };
}

/** The new statement 0 signed and sent, and the peer card again, which went with the line it was published under. */
async function goOut(line: PublishInput, stands: Standing): Promise<LineOver> {
  const first = await publishFirst(line, stands);
  if (first !== "stored") {
    return first.state === "published" ? { state: "started" } : first;
  }
  const published = await publishRecord(line);
  return published.state === "published" ? { state: "started" } : { state: "started", left: published };
}
