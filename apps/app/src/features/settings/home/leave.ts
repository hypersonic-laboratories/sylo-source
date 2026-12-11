/**
 * The move back to the cloud from the computer that hosts your Sylo, as its own window runs it (the home spec, rule 65). `home_leave` asks the
 * person with the computer's own sheet and presence check, waits for its agent to hold the runtime and store the move's package, and hands the
 * page the head without the home; the page posts it, then follows the move in `home_status`'s `leave` until the computer's keeper has verified
 * that head (`left`), for as long as that takes. It says the move didn't happen only when it didn't: the person said no, the computer refused
 * or stopped it (with its reason), the head couldn't be posted, or the computer stopped answering. Pure, so it runs against fakes
 * (leave.test.ts):
 *
 *   const end = await leaveFromHere({ home, source, gone });   // { ok: true } | { ok: false, code } | undefined once the page went
 */
import type { Home, HomeStatus, TakeInSource } from "../../../core/desktop/home-commands.ts";

/** How a leave ended: moved (the Sylo is the cloud's), or why not (`declined` is the person's own no, said nowhere; core/home/copy.ts says the rest). */
export type LeaveEnd = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** How often the page looks at the move once its head is posted. */
export const FOLLOW_EVERY_MS = 1_500;
/** How many looks in a row may get no answer from the computer (a minute's) before the page says it can't tell. */
export const FOLLOW_MISSES = 40;

export interface LeaveSides {
  readonly home: Pick<Home, "leave" | "status">;
  readonly source: TakeInSource | undefined;
  /** Whether the page that asked has gone: the follow ends with no word then, and the computer goes on. */
  readonly gone?: () => boolean;
  readonly wait?: (ms: number) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Where a move back stands in one `home_status`: over (moved, or stopped with its code), or still going (undefined). The record goes only with
 * the folder, so a look that finds neither is a move that ended in its wipe; a look that finds no record beside a home is a read beside the
 * agent's write, and the next one reads it.
 */
export function leaveEnded(status: HomeStatus): LeaveEnd | undefined {
  if (!status.ok) return undefined;
  const leave = status.leave;
  if (leave === undefined) return status.where?.place === "none" ? { ok: true } : undefined;
  if (leave.step === "left" || leave.step === "wipe") return { ok: true };
  return leave.step === "keys" && leave.code !== undefined ? { ok: false, code: leave.code } : undefined;
}

/** Runs the move back from this computer and follows it to its end; undefined once the page has gone. */
export async function leaveFromHere(sides: LeaveSides): Promise<LeaveEnd | undefined> {
  const { home, source } = sides;
  const who = await source?.who();
  if (source === undefined || who === undefined) return { ok: false, code: "unavailable" };
  const answer = await home.leave({ tag: who.tag, heads: who.heads });
  if (answer.ok) return { ok: true };
  if (answer.code !== "commit") return { ok: false, code: answer.code === "declined" ? "declined" : (answer.reason ?? answer.code) };
  // The page posts the head the computer signed, as any head; the computer moves on once its keeper verified it (the home spec, rule 65).
  const posted = await source.post(answer.head);
  // A conflict is another device's head stored first: this one isn't, so nothing moved.
  if (posted !== "stored") return { ok: false, code: posted };
  return follow(sides);
}

async function follow(sides: LeaveSides): Promise<LeaveEnd | undefined> {
  const wait = sides.wait ?? sleep;
  let misses = 0;
  for (;;) {
    if (sides.gone?.() === true) return undefined;
    const status = await sides.home.status();
    const ended = leaveEnded(status);
    if (ended !== undefined) return ended;
    misses = status.ok ? 0 : misses + 1;
    if (misses >= FOLLOW_MISSES) return { ok: false, code: "unavailable" };
    await wait(FOLLOW_EVERY_MS);
  }
}
